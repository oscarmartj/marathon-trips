// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md): paying inside the site, the common part, through HTTP,
// the real webhook ingestion and PostgreSQL, against the payment simulator's embedded mode.
import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_ENVS } from '@mt/shared';
import { SimulatorProvider } from '../../../src/modules/payments/adapters/simulator/simulator';
import type { PaymentProvider } from '../../../src/modules/payments/core/provider';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { PaymentCustomerController, NoStoreGuard } from '../../../src/modules/payments/controllers';
import { EmbeddedPaymentRateLimitGuard } from '../../../src/modules/payments/rate-limit.guard';
import { ReceiptsService } from '../../../src/modules/payments/core/receipts.service';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { EMBEDDED_FRAME_CSP } from '../../../src/modules/payments/simulator-checkout/checkout.page';
import { SimulatorEmbeddedController, simulatorCheckoutControllers, simulatorEmbeddedControllers } from '../../../src/modules/payments/simulator-checkout/checkout.controller';
import { runTransaction } from '../../../src/platform/database/transaction';
import { STATE_HEADERS, TestApp, WEB_ORIGIN, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { allRoutes } from '../../support/routes';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, expireNow, onlyAccount, payingCustomer, paymentsStaff, sendWebhook, sim, simulatorAccount, chargedLater } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let acc: SimAccount;
let c: PayingCustomer;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
});
afterAll(async () => {
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});
beforeEach(async () => {
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true, status: 'active' } });
});

const FRAME_PREFIX = `${WEB_ORIGIN}/api/payments/simulator/embedded/`;
const paymentsOf = (bookingId: string) => t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
const read = (reference: string, body: object = { component: 'simulator' }, who: PayingCustomer = c) =>
  t.http().post(`/booking-requests/${reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', who.cookie).send(body);
const frame = (url: string) => url.slice(`${WEB_ORIGIN}/api`.length);
const submitFrame = (url: string, outcome: string) => t.http().post(frame(url)).type('form').send(`outcome=${outcome}`);

/** An approved booking of customer c (no auto-confirmation), with the terms accepted. */
async function booking(): Promise<{ bookingId: string; reference: string }> {
  const w = await pricedWorld(admin);
  await t.prisma.$executeRawUnsafe(`UPDATE packages SET "autoConfirmOnDeposit" = false WHERE id = $1::uuid`, w.pkg.id);
  return approvedBooking(t, admin, w, c);
}

/** Starts an embedded payment and reads the page's mount. */
async function embedded(): Promise<{ bookingId: string; reference: string; start: { status: number; body: Record<string, unknown> }; frameUrl: string; paymentId: string; ref: string }> {
  const b = await booking();
  const start = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
  expect(start.status).toBe(201);
  const r = await read(b.reference);
  expect(r.status).toBe(200);
  const [p] = await paymentsOf(b.bookingId);
  return { ...b, start, frameUrl: r.body.mount.frameUrl as string, paymentId: p!.id, ref: p!.providerPaymentRef! };
}

async function processAll(): Promise<void> {
  const evs = await t.prisma.webhookEvent.findMany({ where: { providerAccountId: acc.id, status: { in: ['received', 'failed'] } }, orderBy: { receivedAt: 'asc' } });
  for (const ev of evs) await t.app.get(PaymentWebhooksService).process(ev.id);
}

describe('while money of the booking is being checked (task 22.2)', () => {
  it('an embedded payment already open is not shown to be paid', async () => {
    const b = await booking();
    const first = await chargedLater(t, c, b, acc.id);
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(201);
    expect((await read(b.reference)).status).toBe(200);
    await first.charged();
    const r = await read(b.reference);
    expect([r.status, r.body.code, r.body.mount]).toEqual([409, 'payment_being_checked', undefined]);
  });
});

describe('the start answer (C1, C2)', () => {
  it('embedded_action_names_our_page_and_carries_no_secret; the attempt stores what was asked', async () => {
    const s = await embedded();
    expect(s.start.body.nextAction).toEqual({ type: 'embedded', component: 'simulator', url: `${WEB_ORIGIN}/pay/embedded/simulator/${s.reference}` });
    const token = s.frameUrl.slice(FRAME_PREFIX.length);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(s.start.body)).not.toContain(token);
    const [p] = await paymentsOf(s.bookingId);
    expect(p!.presentation).toBe('embedded');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: p!.id, action: 'payments.payment.created' } });
    expect((audit.changes as Record<string, unknown>).presentation).toEqual({ before: null, after: 'embedded' });
    // Nothing the core writes holds the browser secret: audit rows, outbox events.
    const audits = await t.prisma.auditLog.findMany({ where: { entityId: p!.id } });
    expect(JSON.stringify(audits)).not.toContain(token);
    const outbox = await t.prisma.outboxEvent.findMany({ where: { aggregateId: p!.id } });
    expect(JSON.stringify(outbox, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(token);
  });

  it('switch_off: embedded asked, gateway page used, and the answer says so (redirect)', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const r = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
    expect(r.status).toBe(201);
    expect(r.body.nextAction.type).toBe('redirect');
    expect(r.body.nextAction.url).toMatch(new RegExp(`^${WEB_ORIGIN}/api/payments/simulator/checkout/`));
    expect((await paymentsOf(b.bookingId))[0]!.presentation).toBe('embedded');
    // The page's read says there is nothing to mount here, without a URL or a secret.
    const e = await read(b.reference);
    expect([e.status, e.body.code]).toEqual([409, 'payment_not_embedded']);
    expect(Object.keys(e.body).sort()).toEqual(['code', 'message']);
  });

  it('wallets_are_never_embedded (review change 3): apple_pay asks embedded and pays on the gateway page', async () => {
    const b = await booking();
    const r = await c.pay(b.reference, { method: 'apple_pay', presentation: 'embedded' });
    expect(r.status).toBe(201);
    expect(r.body.nextAction.type).toBe('redirect');
    expect((await read(b.reference)).status).toBe(404);
    const plan = await c.plan(b.reference);
    expect(plan.body.liveAttempt.embeddedComponent).toBeNull();
  });

  it('presentation_mismatch_on_the_simulator: 409 without replace, replaced with it, a pending one never', async () => {
    const s = await embedded();
    const again = await c.pay(s.reference, { method: 'card' });
    expect([again.status, again.body.code]).toEqual([409, 'payment_attempt_in_progress']);
    const replaced = await c.pay(s.reference, { method: 'card', replaceLiveAttempt: true });
    expect(replaced.status).toBe(201);
    expect(replaced.body.nextAction.type).toBe('redirect');
    const rows = await paymentsOf(s.bookingId);
    expect(rows.map((r) => [r.status, r.presentation])).toEqual([['cancelled', 'embedded'], ['requires_action', 'redirect']]);
    // A pending attempt is never replaced.
    const p = await embedded();
    sim.settle(acc.id, p.ref, 'pending');
    expect((await read(p.reference)).body.status).toBe('pending');
    const refused = await c.pay(p.reference, { method: 'card', replaceLiveAttempt: true });
    expect([refused.status, refused.body.code]).toEqual([409, 'payment_attempt_in_progress']);
  });

  it('idempotency_body_is_canonical: absent equals redirect; embedded with a redirect key is refused', async () => {
    const b = await booking();
    const key = randomUUID();
    expect((await c.pay(b.reference, { method: 'card' }, key)).status).toBe(201);
    expect((await c.pay(b.reference, { method: 'card', presentation: 'redirect' }, key)).status).toBe(201);
    const reused = await c.pay(b.reference, { method: 'card', presentation: 'embedded' }, key);
    expect([reused.status, reused.body.code]).toEqual([422, 'idempotency_key_reused']);
    expect(await paymentsOf(b.bookingId)).toHaveLength(1);
  });

});

describe('the read for the browser (C3)', () => {
  it('mount_only_for_the_owner, no_store_by_guard, and the plan view names the component', async () => {
    const s = await embedded();
    const r = await read(s.reference);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({ status: 'requires_action', component: 'simulator', currency: 'AUD', mount: { component: 'simulator' } });
    expect(r.body.mount.frameUrl.startsWith(FRAME_PREFIX)).toBe(true);
    // The API already says no-store on every answer, so the guard itself is checked (review change 7).
    const guards = new Reflector().get<unknown[]>('__guards__', PaymentCustomerController.prototype.embedded) ?? [];
    expect(guards).toContain(NoStoreGuard);
    expect((await c.plan(s.reference)).body.liveAttempt.embeddedComponent).toBe('simulator');
    // Another customer: the same 404 as a booking that does not exist.
    const other = await payingCustomer(t);
    expect((await read(s.reference, { component: 'simulator' }, other)).status).toBe(404);
    // Strict body: an unknown component or any other key is a 422.
    // Task 20.3: `stripe` is a known component now, so asking it for a simulator attempt is the other page's 404.
    expect((await read(s.reference, { component: 'stripe' })).status).toBe(404);
    expect((await read(s.reference, { component: 'paypal' })).status).toBe(422);
    expect((await read(s.reference, { component: 'simulator', amountMinor: '1' })).status).toBe(422);
  });

  it('no_credential_or_webhook_secret_in_any_answer, and the browser secret is never logged', async () => {
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => vi.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' '))));
    const out = process.stdout.write.bind(process.stdout);
    const spyOut = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array, ...rest: unknown[]) => (logged.push(String(chunk)), out(chunk as string, ...(rest as []))));
    try {
      const s = await embedded();
      const token = s.frameUrl.slice(FRAME_PREFIX.length);
      const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
      const { credentialsAad } = await import('../../../src/modules/payments/core/gateway');
      const creds = JSON.parse(t.box.decrypt(row.credentialsCiphertext, row.credentialsKeyVersion, credentialsAad(acc.id))) as Record<string, string>;
      const answers = JSON.stringify([s.start.body, (await read(s.reference)).body, (await c.plan(s.reference)).body]);
      for (const v of [...Object.values(creds), acc.secret]) expect(answers).not.toContain(v);
      expect(logged.join('\n')).not.toContain(token);
    } finally {
      spies.forEach((s) => s.mockRestore());
      spyOut.mockRestore();
    }
  });

  it('creates_the_gateway_object_on_first_read_if_missing, once (idempotent by the attempt key)', async () => {
    const b = await booking();
    sim.queue(acc.id, 'unavailable');
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    const [p] = await paymentsOf(b.bookingId);
    expect([p!.status, p!.providerPaymentRef]).toEqual(['created', null]);
    const before = sim.createCalls(acc.id);
    const first = await read(b.reference);
    expect(first.status).toBe(200);
    expect(first.body.mount.frameUrl.startsWith(FRAME_PREFIX)).toBe(true);
    const second = await read(b.reference);
    expect(second.body.mount).toEqual(first.body.mount);
    expect(sim.createCalls(acc.id)).toBe(before + 1);
    expect(sim.objectCount(acc.id)).toBeGreaterThan(0);
  });

  it('answers_without_a_secret: none open, ended, past expiry (expire queued), paused account, gateway down', async () => {
    const none = await booking();
    expect([(await read(none.reference)).status, (await read(none.reference)).body.code]).toEqual([409, 'payment_not_open']);

    const expired = await embedded();
    await expireNow(expired.paymentId);
    const r = await read(expired.reference);
    expect([r.status, r.body.code]).toEqual([409, 'payment_not_open']);
    const job = await t.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pgboss.job WHERE name = 'payments.attempts' AND singleton_key = $1`, `expire:${expired.paymentId}`);
    expect(Number(job[0]!.n)).toBeGreaterThan(0);

    const paused = await embedded();
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
    // A paused account still reads its object (to finish what is under way) but never hands out a mount.
    const p = await read(paused.reference);
    expect(p.status).toBe(200);
    expect(p.body.mount).toBeUndefined();
    expect(JSON.stringify(p.body)).not.toContain(paused.frameUrl.slice(FRAME_PREFIX.length));
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'active' } });

    const down = await embedded();
    sim.failNextRetrieve(acc.id);
    const d = await read(down.reference);
    expect([d.status, d.body.code]).toEqual([503, 'provider_unavailable']);
    expect((await paymentsOf(down.bookingId))[0]!.status).toBe('requires_action');

    // Paid: the attempt is no longer live, nothing to mount.
    const paid = await embedded();
    expect((await submitFrame(paid.frameUrl, 'pay')).status).toBe(200);
    await processAll();
    expect([(await read(paid.reference)).status, (await read(paid.reference)).body.code]).toEqual([409, 'payment_not_open']);
  });

  it('rate_limited_per_customer_and_booking: the 31st read in 10 minutes is a 429 with Retry-After (code review, point 1)', async () => {
    const guards = new Reflector().get<unknown[]>('__guards__', PaymentCustomerController.prototype.embedded) ?? [];
    expect(guards).toContain(EmbeddedPaymentRateLimitGuard);
    const b = await booking();
    for (let i = 0; i < 30; i++) expect((await read(b.reference)).status, `read ${i + 1}`).toBe(409);
    const limited = await read(b.reference);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Per booking: another booking of the same customer still reads.
    expect((await read((await booking()).reference)).status).toBe(409);
  });

  it('a_pending_attempt_reached_the_embedded_way (T8.1): 200 without a mount and no create; the return path says processing, never paid', async () => {
    const s = await embedded();
    sim.settle(acc.id, s.ref, 'pending');
    const before = sim.createCalls(acc.id);
    const r = await read(s.reference);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('pending');
    expect(r.body.mount).toBeUndefined();
    expect(sim.createCalls(acc.id)).toBe(before);
    const refresh = await t.http().post(`/booking-requests/${s.reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});
    expect(refresh.status).toBe(200);
    expect(refresh.body.attempt.status).toBe('pending');
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: s.bookingId } })).status).toBe('approved');
  });

  it('a_hosted_attempt_is_404_on_the_read and its plan hint is null', async () => {
    const b = await booking();
    expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
    expect((await read(b.reference)).status).toBe(404);
    expect((await c.plan(b.reference)).body.liveAttempt.embeddedComponent).toBeNull();
  });

  it('a_booking_that_cannot_pay_gets_no_mount and no gateway call', async () => {
    const s = await embedded();
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = now() - interval '1 minute' WHERE id = $1::uuid`, s.bookingId);
    const before = sim.createCalls(acc.id);
    const r = await read(s.reference);
    expect([r.status, r.body.code]).toEqual([409, 'approval_expired']);
    expect(sim.createCalls(acc.id)).toBe(before);
  });
});

describe('the simulator embedded frame (C5, C7)', () => {
  it('pay_in_the_frame_end_to_end: same-origin frame headers, the signed webhook, deposit paid, no cookie', async () => {
    const s = await embedded();
    const page = await t.http().get(frame(s.frameUrl));
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toBe(EMBEDDED_FRAME_CSP);
    expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(page.headers['set-cookie']).toBeUndefined();
    expect(page.text).toContain('Pay (test)');
    expect(page.text).not.toMatch(/<script|<input/i);
    const done = await submitFrame(s.frameUrl, 'pay');
    expect(done.status).toBe(200);
    expect(done.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(done.headers['content-security-policy']).toBe(EMBEDDED_FRAME_CSP);
    expect(done.headers['set-cookie']).toBeUndefined();
    expect(done.text).toContain(`href="${WEB_ORIGIN}/payments/return?ref=${s.reference}" target="_top"`);
    await processAll();
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: s.bookingId } })).status).toBe('deposit_paid');
    // A second submission changes nothing.
    expect((await submitFrame(s.frameUrl, 'decline')).text).toContain('already finished');
  });

  it('extra_check_pass_and_fail, and expiry, move our attempt through the normal webhook', async () => {
    const pass = await embedded();
    expect((await submitFrame(pass.frameUrl, 'challenge_pass')).text).toContain('Test card payment');
    expect((await submitFrame(pass.frameUrl, 'challenge')).text).toContain('Extra check');
    expect((await submitFrame(pass.frameUrl, 'pay')).text).toContain('Extra check');
    expect((await submitFrame(pass.frameUrl, 'challenge_pass')).text).toContain('Payment approved');
    const fail = await embedded();
    await submitFrame(fail.frameUrl, 'challenge');
    expect((await submitFrame(fail.frameUrl, 'challenge_fail')).text).toContain('extra check failed');
    const lapse = await embedded();
    expect((await submitFrame(lapse.frameUrl, 'expire')).text).toContain('expired');
    await processAll();
    const status = async (id: string) => (await t.prisma.payment.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(pass.paymentId)).toBe('succeeded');
    expect(await status(fail.paymentId)).toBe('failed');
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: fail.paymentId } })).failureCode).toBe('card_not_authenticated');
    expect(await status(lapse.paymentId)).toBe('cancelled');
  });

  it('tokens_never_cross_presentations, and a 404 keeps the API framing defaults', async () => {
    const s = await embedded();
    const token = s.frameUrl.slice(FRAME_PREFIX.length);
    const hosted = await t.http().get(`/payments/simulator/checkout/${token}`);
    expect(hosted.status).toBe(404);
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const r = await c.pay(b.reference, { method: 'card' });
    const hostedToken = (r.body.nextAction.url as string).split('/').pop()!;
    const wrong = await t.http().get(`/payments/simulator/embedded/${hostedToken}`);
    expect(wrong.status).toBe(404);
    expect(wrong.headers['x-frame-options']).toBe('DENY');
    expect(wrong.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    const wrongPost = await t.http().post(`/payments/simulator/embedded/${hostedToken}`).type('form').send('outcome=pay');
    expect([wrongPost.status, wrongPost.headers['x-frame-options']]).toEqual([404, 'DENY']);
  });

  it('frame_404_outside_test_envs: not registered, and the hosted controllers list is unchanged', () => {
    for (const env of APP_ENVS) expect(simulatorEmbeddedControllers(env), env).toEqual(['development', 'test', 'ci'].includes(env) ? [SimulatorEmbeddedController] : []);
    expect(simulatorEmbeddedControllers('production')).toEqual([]);
    expect(simulatorCheckoutControllers('production')).toEqual([]);
    expect(allRoutes(t.app).filter((r) => r.controller === 'SimulatorEmbeddedController').map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /payments/simulator/embedded/:token', 'POST /payments/simulator/embedded/:token']);
  });
});

describe('the account switch (C7)', () => {
  it('admin_route: audited, versioned, never touches credentials, refused for an adapter that cannot embed', async () => {
    const before = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
    const on = await admin.put(`/admin/payments/provider-accounts/${acc.id}/embedded-checkout`, { enabled: false, version: before.version });
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ version: before.version + 1, embeddedCheckout: false });
    expect(on.headers['cache-control']).toBe('no-store');
    const after = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
    expect([after.embeddedCheckout, after.credentialsChangedAt.getTime(), after.lastConnectionTestResult]).toEqual([false, before.credentialsChangedAt.getTime(), before.lastConnectionTestResult]);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: acc.id, action: 'payments.providerAccount.embeddedCheckoutChanged' }, orderBy: { occurredAt: 'desc' } });
    expect((audit.changes as Record<string, unknown>).embeddedCheckout).toEqual({ before: true, after: false });
    const stale = await admin.put(`/admin/payments/provider-accounts/${acc.id}/embedded-checkout`, { enabled: true, version: before.version });
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
    expect((await admin.put(`/admin/payments/provider-accounts/${acc.id}/embedded-checkout`, { enabled: true, version: after.version, extra: 1 })).status).toBe(422);
    // A customer has no such permission.
    expect([401, 403]).toContain((await t.http().put(`/admin/payments/provider-accounts/${acc.id}/embedded-checkout`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ enabled: true, version: after.version })).status);
    // Staff without the permission are refused too.
    const { staffClient } = await import('../../support/catalogue');
    const reader = await staffClient(t, ['payments.providerAccount.read']);
    expect((await reader.put(`/admin/payments/provider-accounts/${acc.id}/embedded-checkout`, { enabled: true, version: after.version })).status).toBe(403);
    // A retired or archived account is refused (code review, point 2).
    for (const status of ['retired', 'archived'] as const) {
      const other = await simulatorAccount(t);
      await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'retired' } });
      if (status === 'archived') await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'archived' } });
      const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: other.id } });
      const refused = await admin.put(`/admin/payments/provider-accounts/${other.id}/embedded-checkout`, { enabled: true, version: row.version });
      expect([status, refused.status, refused.body.code]).toEqual([status, 409, 'provider_account_retired']);
      expect((await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: other.id } })).embeddedCheckout).toBe(false);
    }
    // An adapter that cannot embed (the manual one) cannot have it on.
    const manual = await t.prisma.providerAccount.findFirst({ where: { adapterKey: 'manual' } });
    if (manual) {
      const r = await admin.put(`/admin/payments/provider-accounts/${manual.id}/embedded-checkout`, { enabled: true, version: manual.version });
      expect([r.status, r.body.code]).toEqual([422, 'embedded_checkout_unsupported']);
    }
  });
});

describe('the stored events and the ledger (C9)', () => {
  it('the_frame_event_is_stored_without_its_client_secret, with the hash of what arrived; processing is unchanged', async () => {
    const s = await embedded();
    const token = s.frameUrl.slice(FRAME_PREFIX.length);
    const before = new Set((await t.prisma.webhookEvent.findMany({ where: { providerAccountId: acc.id }, select: { id: true } })).map((e) => e.id));
    await submitFrame(s.frameUrl, 'pay');
    const ev = (await t.prisma.webhookEvent.findMany({ where: { providerAccountId: acc.id } })).find((e) => !before.has(e.id))!;
    const body = Buffer.from(ev.rawBody!).toString('utf8');
    expect(body).not.toContain(token);
    expect(body).toContain('"client_secret":null');
    expect(ev.rawBodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ev.rawBodySha256).not.toBe(createHash('sha256').update(Buffer.from(ev.rawBody!)).digest('hex'));
    expect(await t.app.get(PaymentWebhooksService).process(ev.id)).toBe('processed');
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } })).status).toBe('succeeded');
  });

  it('a_fake_event_with_a_client_secret: redacted for an adapter with the capability; byte for byte without it; duplicates stay duplicates', async () => {
    const s = await embedded();
    const secret = 'cs_test_fake_secret_ABCDEF0123456789';
    const w = sim.paymentEvent(acc.secret, { ref: s.ref, status: 'requires_action', amountMinor: 1n, currency: 'AUD', paymentId: s.paymentId, clientSecret: secret });
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const rows = await t.prisma.webhookEvent.findMany({ where: { providerAccountId: acc.id, providerEventId: w.eventId } });
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0]!.rawBody!).toString('utf8')).not.toContain(secret);
    expect(rows[0]!.rawBodySha256).toBe(createHash('sha256').update(w.body).digest('hex'));

    // The same adapter without the capability: the event is stored as received, with no hash.
    const byKey = (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
    const registered = byKey.get('simulator')!;
    const plain = new SimulatorProvider({ webOrigin: WEB_ORIGIN });
    const { embeddedCheckout: _none, ...capabilities } = plain.manifest.capabilities;
    Object.defineProperty(plain, 'manifest', { value: { ...plain.manifest, capabilities } });
    byKey.set('simulator', plain);
    try {
      const w2 = sim.paymentEvent(acc.secret, { ref: s.ref, status: 'requires_action', amountMinor: 1n, currency: 'AUD', paymentId: s.paymentId, clientSecret: secret });
      expect((await sendWebhook(t, acc, w2)).status).toBe(200);
      const row = await t.prisma.webhookEvent.findFirstOrThrow({ where: { providerAccountId: acc.id, providerEventId: w2.eventId } });
      expect(Buffer.from(row.rawBody!).equals(w2.body)).toBe(true);
      expect(row.rawBodySha256).toBeNull();
    } finally {
      byKey.set('simulator', registered);
    }
  });

  it('ledger_unchanged: embedded and hosted payments leave the same postings, allocation and receipt', async () => {
    const e = await embedded();
    await submitFrame(e.frameUrl, 'pay');
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const h = await booking();
    const hosted = await c.pay(h.reference, { method: 'card' });
    const hostedToken = (hosted.body.nextAction.url as string).split('/').pop()!;
    expect((await t.http().post(`/payments/simulator/checkout/${hostedToken}`).type('form').send('outcome=pay')).status).toBe(200);
    await processAll();
    const shape = async (bookingId: string) => {
      const txs = await t.prisma.ledgerTransaction.findMany({ where: { bookingId }, include: { entries: true }, orderBy: { occurredAt: 'asc' } });
      const postings = txs.map((x) => ({ kind: x.kind, mode: x.mode, entries: x.entries.map((l) => [l.accountCode, l.currency, l.amountMinor.toString()]).sort() }));
      const [p] = await t.prisma.payment.findMany({ where: { bookingId, status: 'succeeded' } });
      const number = await runTransaction(t.prisma, (tx) => t.app.get(ReceiptsService).issueIn(tx, `payment:${p!.id}:succeeded`));
      const receipt = await t.prisma.receipt.findUniqueOrThrow({ where: { number: number! } });
      const { number: _n, issuedOn: _d, bookingReference: _r, trip: _t, description: _x, ...content } = receipt.content as Record<string, unknown>;
      const plan = (await t.http().get(`/booking-requests/${(await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).reference}/payment-plan`).set('Cookie', c.cookie)).body;
      return { postings, receipt: { amountMinor: receipt.amountMinor.toString(), currency: receipt.currency, content }, allocation: plan.items.map((i: { kind: string; paidMinor: string }) => [i.kind, i.paidMinor]) };
    };
    const a = await shape(e.bookingId);
    const b = await shape(h.bookingId);
    expect(a.postings.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });
});

describe('the database keeps the presentation honest (C2, review change 2)', () => {
  async function asOwner<T>(fn: (q: (sql: string, params?: unknown[]) => Promise<unknown>) => Promise<T>): Promise<T> {
    const pg = (await import('pg')).default;
    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      return await fn((sql, params) => owner.query(sql, params as unknown[]));
    } finally {
      await owner.end();
    }
  }

  it('presentation_and_the_event_hash_never_change; a_link_or_transfer_row_cannot_be_embedded', async () => {
    const s = await embedded();
    await expect(t.prisma.$executeRawUnsafe(`UPDATE payments SET presentation = 'redirect' WHERE id = $1::uuid`, s.paymentId)).rejects.toThrow(/identity of a payment never changes/);
    await asOwner(async (q) => {
      await expect(q(`UPDATE payments SET presentation = 'redirect' WHERE id = $1::uuid`, [s.paymentId])).rejects.toThrow(/identity of a payment never changes/);
    });
    await submitFrame(s.frameUrl, 'pay');
    const ev = await t.prisma.webhookEvent.findFirstOrThrow({ where: { providerAccountId: acc.id, rawBodySha256: { not: null } }, orderBy: { receivedAt: 'desc' } });
    await expect(t.prisma.$executeRawUnsafe(`UPDATE webhook_events SET "rawBodySha256" = $2 WHERE id = $1::uuid`, ev.id, 'a'.repeat(64))).rejects.toThrow(/never edited/);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE webhook_events SET "rawBodySha256" = NULL WHERE id = $1::uuid`, ev.id)).rejects.toThrow(/never edited/);
    // The body may still be emptied (erasure, 180 days), the hash stays.
    await t.prisma.$executeRawUnsafe(`UPDATE webhook_events SET "rawBody" = NULL WHERE id = $1::uuid`, ev.id);
    expect((await t.prisma.webhookEvent.findUniqueOrThrow({ where: { id: ev.id } })).rawBodySha256).toBe(ev.rawBodySha256);
    const cons = await t.prisma.$queryRawUnsafe<Array<{ def: string }>>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'payments_presentation_path'`);
    expect(cons[0]!.def).toMatch(/presentation.*redirect.*origin.*collection.*paymentLinkId.*IS NULL/);
    const b = await booking();
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(201);
    const [row] = await paymentsOf(b.bookingId);
    // A transfer intent with `embedded` is refused by the CHECK; the same row with `redirect` is accepted (rolled back).
    const insert = (presentation: string) => `INSERT INTO payments (id, "bookingId", currency, origin, "attemptNumber", "targetScheduleItemId", "payerCustomerId", "providerAccountId", mode, "adapterKey", method, "amountMinor", status, "idempotencyKey", "pendingExpiresAt", presentation, "updatedAt")
      SELECT gen_random_uuid(), "bookingId", currency, 'manual_intent', 99, "targetScheduleItemId", "payerCustomerId", "providerAccountId", mode, "adapterKey", 'payid_transfer', "amountMinor", 'created', 'booking:' || "bookingId"::text || ':attempt:99', now() + interval '1 day', '${presentation}', now() FROM payments WHERE id = $1::uuid`;
    await asOwner(async (q) => {
      await q('BEGIN');
      try {
        await q('SAVEPOINT a');
        await q(insert('redirect'), [row!.id]);
        await q('ROLLBACK TO SAVEPOINT a');
        await expect(q(insert('embedded'), [row!.id])).rejects.toThrow(/payments_presentation_path/);
      } finally {
        await q('ROLLBACK');
      }
    });
  });
});
