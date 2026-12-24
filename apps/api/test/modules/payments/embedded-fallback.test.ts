// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 2, 4 and 6.1): what happens when the payment form does not
// load, and on every way back: the fallback to the gateway's page or a transfer, two tabs, reloads, lost answers, a
// payment on its way, an account in pause and one that stopped answering. Simulator only, through HTTP and PostgreSQL.
// The rule under every test: at most one object at the gateway that can still be paid for a booking.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAYMENT_IN_PROGRESS_REASONS, paymentPlanViewSchema } from '@mt/shared';
import { MailService } from '../../../src/platform/mail/mail.service';
import { ProviderAccountsService } from '../../../src/modules/payments';
import { PaymentAttemptSyncService } from '../../../src/modules/payments/core/attempt-sync.service';
import { ProviderGateway } from '../../../src/modules/payments/core/gateway';
import { PaymentRouting } from '../../../src/modules/payments/core/routing';
import { STATE_HEADERS, TestApp, WEB_ORIGIN, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, expireNow, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let acc: SimAccount;
let other: SimAccount;
let manualId: string;
let c: PayingCustomer;

async function transferConfig(enabled: boolean): Promise<void> {
  const list = await admin.get('/admin/payments/methods');
  const version = (list.body.items as Array<{ method: string; version: number }>).find((m) => m.method === 'payid_transfer')!.version;
  const r = await admin.put('/admin/payments/methods/payid_transfer', {
    version, enabled, countries: ['AU'], displayOrder: 0, instructions: { 'en-AU': 'Pay with your banking app.' }, payeeName: 'Tabiso Run Pty Ltd', payId: { type: 'email', value: 'payments@example.com' }, bank: null,
    ...(enabled ? {} : { confirmCoverageLoss: true }),
  });
  if (r.status !== 200) throw new Error(`transfer config failed ${r.status} ${JSON.stringify(r.body)}`);
}

beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  await onlyAccount(t, null);
  acc = await simulatorAccount(t);
  other = await simulatorAccount(t);
  manualId = (await t.app.get(ProviderAccountsService).createManualAccount({ displayName: 'Fallback bank transfer' })).id;
  await transferConfig(true);
  c = await payingCustomer(t);
});
afterAll(async () => {
  await t.prisma.providerAccount.updateMany({ where: { id: { in: [acc.id, other.id, manualId] } }, data: { status: 'paused', embeddedCheckout: false } });
  await transferConfig(false);
  await resetGatewayHealth(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});
// `acc` serves, inside the site; `other` waits in pause with the same rules; transfers are on.
beforeEach(async () => {
  await resetGatewayHealth(t);
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true, status: 'active' } });
  await t.prisma.providerAccount.update({ where: { id: other.id }, data: { embeddedCheckout: true, status: 'paused' } });
  await t.prisma.providerAccount.update({ where: { id: manualId }, data: { status: 'active' } });
  await t.prisma.routingRule.updateMany({ where: { providerAccountId: { in: [acc.id, other.id] } }, data: { enabled: true } });
});

const paymentsOf = (bookingId: string) => t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
const read = (reference: string) => t.http().post(`/booking-requests/${reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ component: 'simulator' });
const FALLBACK = { method: 'card', presentation: 'redirect', replaceLiveAttempt: true };
const INSIDE = { method: 'card', presentation: 'embedded' };
const why = (r: { status: number; body: { code?: string; reason?: string } }) => [r.status, r.body.code, r.body.reason];
/** The objects of a booking the simulated gateways would still take money for. */
async function payableObjects(bookingId: string): Promise<number> {
  const ids = (await paymentsOf(bookingId)).map((p) => p.id);
  return [acc, other].flatMap((a) => ids.map((paymentId) => sim.find(a.id, { paymentId }))).filter((o) => o?.status === 'requires_action').length;
}

async function booking(autoConfirm = false): Promise<{ bookingId: string; reference: string }> {
  const w = await pricedWorld(admin);
  if (!autoConfirm) await t.prisma.$executeRawUnsafe(`UPDATE packages SET "autoConfirmOnDeposit" = false WHERE id = $1::uuid`, w.pkg.id);
  return approvedBooking(t, admin, w, c);
}
/** A booking with a card payment open inside the site: P1 of the plan's table. */
async function inside() {
  const b = await booking();
  const start = await c.pay(b.reference, INSIDE);
  expect([start.status, start.body.nextAction?.type]).toEqual([201, 'embedded']);
  const [p] = await paymentsOf(b.bookingId);
  return { ...b, id: p!.id, ref: p!.providerPaymentRef! };
}
/** The same after the fallback: P2, on the gateway's page. */
async function fellBack() {
  const b = await inside();
  const r = await c.pay(b.reference, FALLBACK);
  expect([r.status, r.body.nextAction?.type]).toEqual([201, 'redirect']);
  const p = (await paymentsOf(b.bookingId)).at(-1)!;
  return { ...b, id: p.id, ref: p.providerPaymentRef!, url: r.body.nextAction.url as string };
}
/** A card payment opened through a payment link. */
async function openedByLink() {
  const b = await booking();
  const sent = await admin.post(`/admin/payments/bookings/${b.bookingId}/payment-links`, {});
  expect(sent.status).toBe(201);
  const mail = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${sent.body.id as string}` } });
  const before = t.mail.sent.length;
  await t.app.get(MailService).processSend(mail.id);
  const token = /\/pay#token=([A-Za-z0-9_-]{43})/.exec(t.mail.sent.slice(before).map((m) => m.text).join('\n'))![1]!;
  const pay = () => t.http().post('/payment-links/payments').set(STATE_HEADERS).set('Idempotency-Key', randomUUID()).send({ token, method: 'card' });
  expect((await pay()).status).toBe(201);
  const [p] = await paymentsOf(b.bookingId);
  return { ...b, id: p!.id, ref: p!.providerPaymentRef!, pay };
}
const openBreaker = () => t.prisma.$executeRawUnsafe(`INSERT INTO provider_account_health ("providerAccountId", "consecutiveFailures", "openedAt", "openUntil", "updatedAt") VALUES ($1::uuid, 3, now(), now() + interval '1 hour', now())
  ON CONFLICT ("providerAccountId") DO UPDATE SET "consecutiveFailures" = 3, "openedAt" = now(), "openUntil" = now() + interval '1 hour', "probeUntil" = NULL`, acc.id);

describe('the fallback (C1, C9)', () => {
  it('fallback_replaces_an_embedded_session_with_one_hosted (case 2)', async () => {
    const s = await inside();
    const cancels = sim.effectiveCancels(acc.id);
    const r = await c.pay(s.reference, FALLBACK);
    expect(r.status).toBe(201);
    expect(r.body.nextAction.type).toBe('redirect');
    expect(r.body.nextAction.url).toMatch(new RegExp(`^${WEB_ORIGIN}/api/payments/simulator/checkout/`));
    const rows = await paymentsOf(s.bookingId);
    expect(rows.map((p) => [p.status, p.presentation])).toEqual([['cancelled', 'embedded'], ['requires_action', 'redirect']]);
    expect(rows[1]!.amountMinor).toBe(rows[0]!.amountMinor);
    expect(sim.find(acc.id, { ref: s.ref })!.status).toBe('cancelled');
    expect(sim.effectiveCancels(acc.id) - cancels).toBe(1);
    expect(await payableObjects(s.bookingId)).toBe(1);
  });

  it('without the flag, a_redirect_request_never_resumes_an_embedded_session: 409 waiting, nothing cancelled', async () => {
    const s = await inside();
    expect(why(await c.pay(s.reference, { method: 'card', presentation: 'redirect' }))).toEqual([409, 'payment_attempt_in_progress', 'waiting']);
    expect(why(await c.pay(s.reference, { method: 'card' }))).toEqual([409, 'payment_attempt_in_progress', 'waiting']);
    expect(sim.find(acc.id, { ref: s.ref })!.status).toBe('requires_action');
  });

  it('fallback_never_cancels_a_hosted_session (case 4): the same payment and address, no cancellation', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const start = await c.pay(b.reference, INSIDE);
    expect(start.body.nextAction.type).toBe('redirect');
    expect((await read(b.reference)).body.code).toBe('payment_not_embedded');
    const [cancels, objects] = [sim.effectiveCancels(acc.id), sim.objectCount(acc.id)];
    // As the page asks after payment_not_embedded, then as a stale page would, with the flag.
    for (const body of [INSIDE, FALLBACK]) {
      const r = await c.pay(b.reference, body);
      expect([r.status, r.body.nextAction]).toEqual([201, start.body.nextAction]);
    }
    expect([sim.effectiveCancels(acc.id), sim.objectCount(acc.id)]).toEqual([cancels, objects]);
    expect((await paymentsOf(b.bookingId)).map((p) => p.status)).toEqual(['requires_action']);
  });

  it('the hosted payment is given back even when its account takes no new payment (breaker open), before asking what could replace it', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const start = await c.pay(b.reference, INSIDE);
    await openBreaker();
    const r = await c.pay(b.reference, FALLBACK);
    expect([r.status, r.body.nextAction]).toEqual([201, start.body.nextAction]);
    expect(await paymentsOf(b.bookingId)).toHaveLength(1);
  });

  it('a hosted object whose creation answer was lost is found by its key and never cancelled', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    sim.queue(acc.id, 'timeout_after_create');
    expect((await c.pay(b.reference, INSIDE)).status).toBe(503);
    const [p] = await paymentsOf(b.bookingId);
    expect(p!.providerPaymentRef).toBeNull();
    const [cancels, objects] = [sim.effectiveCancels(acc.id), sim.objectCount(acc.id)];
    const r = await c.pay(b.reference, FALLBACK);
    expect([r.status, r.body.nextAction?.type]).toEqual([201, 'redirect']);
    expect([sim.effectiveCancels(acc.id), sim.objectCount(acc.id)]).toEqual([cancels, objects]);
    const rows = await paymentsOf(b.bookingId);
    expect(rows.map((x) => [x.id, x.status])).toEqual([[p!.id, 'requires_action']]);
  });

  it('transfer_as_a_fallback (case 3): the card payment is closed before any bank details are given', async () => {
    const s = await inside();
    const plan = await c.plan(s.reference);
    expect(plan.body.methods).toContain('payid_transfer');
    const r = await c.pay(s.reference, { method: 'payid_transfer', replaceLiveAttempt: true });
    expect(r.status).toBe(201);
    expect(r.body.manual).toBeDefined();
    expect(sim.find(acc.id, { ref: s.ref })!.status).toBe('cancelled');
    expect(await payableObjects(s.bookingId)).toBe(0);
    // With the gateway down, no bank details: the card payment could still be paid.
    const down = await inside();
    sim.failNextCancel(acc.id);
    const refused = await c.pay(down.reference, { method: 'payid_transfer', replaceLiveAttempt: true });
    expect([refused.status, refused.body.manual]).toEqual([503, undefined]);
    expect((await paymentsOf(down.bookingId)).map((p) => [p.origin, p.status])).toEqual([['collection', 'requires_action']]);
  });
});

describe('no going back and forth (section 2.1)', () => {
  it('an_embedded_request_carries_on_a_hosted_payment (case 5), with and without the flag', async () => {
    const s = await fellBack();
    const [cancels, objects] = [sim.effectiveCancels(acc.id), sim.objectCount(acc.id)];
    for (const body of [INSIDE, { ...INSIDE, replaceLiveAttempt: true }]) {
      const r = await c.pay(s.reference, body);
      expect([r.status, r.body.nextAction]).toEqual([201, { type: 'redirect', url: s.url }]);
    }
    expect([sim.effectiveCancels(acc.id), sim.objectCount(acc.id)]).toEqual([cancels, objects]);
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['cancelled', 'requires_action']);
  });

  // Carried on only when everything else is the same payment too: one row per difference, with and without the flag.
  const differences: Array<{ name: string; make: () => Promise<{ bookingId: string; reference: string; id: string; ref: string }>; body: object; without: unknown[]; replaced: boolean }> = [
    { name: 'another method', make: fellBack, body: { method: 'apple_pay', presentation: 'embedded' }, without: [409, 'payment_attempt_in_progress', 'waiting'], replaced: true },
    { name: 'another amount', make: fellBack, body: { ...INSIDE, upToSequence: 2 }, without: [409, 'payment_attempt_in_progress', 'waiting'], replaced: true },
    {
      name: 'an account in pause', body: INSIDE, without: [409, 'payment_attempt_in_progress', 'waiting'], replaced: true,
      make: async () => {
        const s = await fellBack();
        await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
        await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'active' } });
        return s;
      },
    },
    { name: 'opened through a payment link', make: openedByLink, body: INSIDE, without: [409, 'payment_attempt_in_progress', 'waiting'], replaced: true },
    {
      name: 'already on its way', body: INSIDE, without: [409, 'payment_attempt_in_progress', 'processing'], replaced: false,
      make: async () => {
        const s = await fellBack();
        sim.settle(acc.id, s.ref, 'pending');
        await c.pay(s.reference, INSIDE);
        expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: s.id } })).status).toBe('pending');
        return s;
      },
    },
  ];
  it.each(differences)('a hosted payment is not carried on when it differs: $name', async ({ make, body, without, replaced }) => {
    const s = await make();
    const before = (await paymentsOf(s.bookingId)).length;
    expect(why(await c.pay(s.reference, body))).toEqual(without);
    expect(await paymentsOf(s.bookingId)).toHaveLength(before);
    const r = await c.pay(s.reference, { ...body, replaceLiveAttempt: true });
    const rows = await paymentsOf(s.bookingId);
    if (replaced) {
      expect(r.status).toBe(201);
      expect(rows).toHaveLength(before + 1);
      expect(rows.find((p) => p.id === s.id)!.status).toBe('cancelled');
      expect(await payableObjects(s.bookingId)).toBe(1);
    } else {
      expect(why(r)).toEqual(without);
      expect(rows).toHaveLength(before);
      expect(rows.find((p) => p.id === s.id)!.status).toBe('pending');
    }
  });

  it('plan_hint_hosted_component: after the fallback only; never for a wallet, a link or a payment inside the site', async () => {
    const live = async (reference: string) => {
      const r = await c.plan(reference);
      expect(paymentPlanViewSchema.safeParse(r.body).success).toBe(true);
      return [r.body.liveAttempt.embeddedComponent, r.body.liveAttempt.hostedComponent, r.body.liveAttempt.resumable];
    };
    expect(await live((await inside()).reference)).toEqual(['simulator', null, true]);
    expect(await live((await fellBack()).reference)).toEqual([null, 'simulator', true]);
    expect(await live((await openedByLink()).reference)).toEqual([null, null, false]);
    const w = await booking();
    expect((await c.pay(w.reference, { method: 'apple_pay' })).status).toBe(201);
    expect(await live(w.reference)).toEqual([null, null, true]);
  });
});

describe('a customer is never shut out of the payment that waits (review point 1)', () => {
  const ways: Array<[string, () => Promise<unknown>]> = [
    ['the breaker of its account is open', openBreaker],
    ['its routing rule was switched off', () => t.prisma.routingRule.updateMany({ where: { providerAccountId: acc.id }, data: { enabled: false } })],
  ];
  it.each(ways)('carries on when no method takes new payments: %s', async (_name, stop) => {
    const s = await inside();
    await t.prisma.providerAccount.update({ where: { id: manualId }, data: { status: 'paused' } });
    await stop();
    const plan = await c.plan(s.reference);
    expect(plan.body).toMatchObject({ payable: true, methods: [], liveAttempt: { method: 'card', resumable: true } });
    const r = await c.pay(s.reference, INSIDE);
    expect([r.status, r.body.nextAction?.type]).toEqual([201, 'embedded']);
    expect((await read(s.reference)).body.mount).toBeDefined();
  });

  it('is not promised when it cannot be carried on: its account in pause, on its way, out of time, another amount', async () => {
    await t.prisma.providerAccount.update({ where: { id: manualId }, data: { status: 'paused' } });
    const plan = async (reference: string) => (await c.plan(reference)).body;
    const paused = await inside();
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
    expect(await plan(paused.reference)).toMatchObject({ payable: false, notPayableReason: 'no_payment_method_available', liveAttempt: { resumable: false } });
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'active' } });
    const pending = await inside();
    sim.settle(acc.id, pending.ref, 'pending');
    await read(pending.reference);
    expect((await plan(pending.reference)).liveAttempt).toMatchObject({ status: 'pending', resumable: false });
    const late = await inside();
    await expireNow(late.id);
    expect((await plan(late.reference)).liveAttempt.resumable).toBe(false);
    const more = await booking();
    expect((await c.pay(more.reference, { ...INSIDE, upToSequence: 2 })).status).toBe(201);
    expect((await plan(more.reference)).liveAttempt.resumable).toBe(false);
  });

  it('nothing_is_cancelled_when_the_new_method_is_not_available (case 17)', async () => {
    const s = await inside();
    await t.prisma.routingRule.updateMany({ where: { providerAccountId: acc.id }, data: { enabled: false } });
    const cancels = sim.effectiveCancels(acc.id);
    for (const body of [FALLBACK, { method: 'apple_pay', replaceLiveAttempt: true }]) {
      expect(why(await c.pay(s.reference, body))).toEqual([409, 'no_payment_method_available', undefined]);
    }
    expect(sim.effectiveCancels(acc.id)).toBe(cancels);
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['requires_action']);
    expect((await read(s.reference)).body.mount).toBeDefined();
  });

  it('no account left once the old payment was closed: 409, nothing alive, and the next try works', async () => {
    const s = await inside();
    const choose = vi.spyOn(t.app.get(PaymentRouting), 'choose').mockResolvedValueOnce(null);
    try {
      expect(why(await c.pay(s.reference, FALLBACK))).toEqual([409, 'no_payment_method_available', undefined]);
    } finally {
      choose.mockRestore();
    }
    expect(await payableObjects(s.bookingId)).toBe(0);
    expect((await c.plan(s.reference)).body.liveAttempt).toBeNull();
    expect((await c.pay(s.reference, INSIDE)).status).toBe(201);
    expect(await payableObjects(s.bookingId)).toBe(1);
  });

  it('paused_account_moves_to_another (case 16)', async () => {
    const s = await inside();
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
    await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'active' } });
    const page = await read(s.reference);
    expect([page.status, page.body.status, page.body.mount]).toEqual([200, 'requires_action', undefined]);
    const r = await c.pay(s.reference, FALLBACK);
    expect(r.status).toBe(201);
    expect((await paymentsOf(s.bookingId)).map((p) => [p.providerAccountId, p.status])).toEqual([[acc.id, 'cancelled'], [other.id, 'requires_action']]);
    expect(await payableObjects(s.bookingId)).toBe(1);
  });
});

describe('never twice (section 4)', () => {
  it('pending_is_never_replaced_and_says_processing (case 13)', async () => {
    const s = await inside();
    sim.settle(acc.id, s.ref, 'pending');
    // The first request finds it out at the gateway; the next ones read it from the row.
    for (const body of [FALLBACK, FALLBACK, { method: 'payid_transfer', replaceLiveAttempt: true }, INSIDE]) {
      expect(why(await c.pay(s.reference, body))).toEqual([409, 'payment_attempt_in_progress', 'processing']);
    }
    expect((await read(s.reference)).body).toMatchObject({ status: 'pending' });
    expect((await read(s.reference)).body.mount).toBeUndefined();
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['pending']);
    // Our record alone is enough: even if the gateway took it back to waiting, it is not cancelled from here.
    sim.settle(acc.id, s.ref, 'requires_action');
    const cancels = sim.effectiveCancels(acc.id);
    expect(why(await c.pay(s.reference, FALLBACK))).toEqual([409, 'payment_attempt_in_progress', 'processing']);
    expect(sim.effectiveCancels(acc.id)).toBe(cancels);
  });

  it('paid_meanwhile_is_recorded_not_charged_again (case 12)', async () => {
    const s = await inside();
    sim.settle(acc.id, s.ref, 'succeeded');
    const objects = sim.objectCount(acc.id);
    const r = await c.pay(s.reference, FALLBACK);
    expect(why(r)).toEqual([409, 'payment_already_recorded', undefined]);
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['succeeded']);
    expect(sim.objectCount(acc.id)).toBe(objects);
  });

  it('two_tabs_fall_back_at_once (case 9): one payment alive, one cancellation, both tabs end on it', async () => {
    const s = await inside();
    const [cancels, objects] = [sim.effectiveCancels(acc.id), sim.objectCount(acc.id)];
    const results = await Promise.all([1, 2, 3].map(() => c.pay(s.reference, FALLBACK)));
    for (const r of results) {
      expect(r.status === 201 || (r.status === 409 && ['payment_attempt_in_progress', 'busy_try_again'].includes(r.body.code))).toBe(true);
      if (r.body.reason) expect(PAYMENT_IN_PROGRESS_REASONS).toContain(r.body.reason);
    }
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['cancelled', 'requires_action']);
    expect(sim.effectiveCancels(acc.id) - cancels).toBe(1);
    expect(sim.objectCount(acc.id) - objects).toBe(1);
    const again = await c.pay(s.reference, FALLBACK);
    expect([again.status, again.body.nextAction?.type]).toEqual([201, 'redirect']);
    expect(await payableObjects(s.bookingId)).toBe(1);
  });

  it('another tab closed the old payment between the two steps: this one goes on, and meets what that tab opened', async () => {
    const sync = t.app.get(PaymentAttemptSyncService);
    const run = sync.run.bind(sync);
    // The other tab cancels P1 just before this request's own cancellation, which then finds it no longer alive.
    const first = async (then: (reference: string) => Promise<unknown>, reference: string) => {
      const spy = vi.spyOn(sync, 'run').mockImplementationOnce(async (id, action, now) => {
        spy.mockRestore();
        await run(id, 'replace');
        await then(reference);
        return run(id, action, now);
      });
    };
    const alone = await inside();
    await first(async () => undefined, alone.reference);
    expect((await c.pay(alone.reference, FALLBACK)).status).toBe(201);
    expect((await paymentsOf(alone.bookingId)).map((p) => p.status)).toEqual(['cancelled', 'requires_action']);
    // It also opened another method: that payment waits, and is not touched.
    const met = await inside();
    await first((reference) => c.pay(reference, { method: 'apple_pay' }), met.reference);
    expect(why(await c.pay(met.reference, FALLBACK))).toEqual([409, 'payment_attempt_in_progress', 'waiting']);
    expect((await paymentsOf(met.bookingId)).map((p) => [p.method, p.status])).toEqual([['card', 'cancelled'], ['apple_pay', 'requires_action']]);
    expect(await payableObjects(met.bookingId)).toBe(1);
  });

  it('gateway_down_keeps_the_live_payment (case 18): when looking, when reading to cancel and when cancelling', async () => {
    const gateway = t.app.get(ProviderGateway);
    const call = gateway.call.bind(gateway);
    const asked: string[][] = [];
    const steps: Array<[string[], () => void]> = [
      // Looking whether it is already hosted.
      [['retrieve'], () => sim.failNextRetrieve(acc.id, 'unavailable')],
      // Reading it again just before cancelling: the first read goes through, the second fails.
      [['retrieve', 'retrieve'], () => {
        let reads = 0;
        vi.mocked(gateway.call).mockImplementation(async (account, op, fn) => {
          asked.at(-1)!.push(op);
          if (op === 'retrieve' && (reads += 1) === 2) sim.failNextRetrieve(acc.id, 'unavailable');
          return call(account, op, fn);
        });
      }],
      [['retrieve', 'retrieve', 'cancel'], () => sim.failNextCancel(acc.id)],
    ];
    for (const [calls, fail] of steps) {
      const s = await inside();
      const spy = vi.spyOn(gateway, 'call').mockImplementation(async (account, op, fn) => {
        asked.at(-1)!.push(op);
        return call(account, op, fn);
      });
      asked.push([]);
      fail();
      const r = await c.pay(s.reference, FALLBACK);
      spy.mockRestore();
      // It failed where this step says, and nothing was asked of the gateway after that.
      expect(asked.at(-1)).toEqual(calls);
      expect([r.status, r.body.code]).toEqual([503, 'provider_unavailable']);
      expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['requires_action']);
      expect((await c.pay(s.reference, FALLBACK)).status).toBe(201);
      expect(await payableObjects(s.bookingId)).toBe(1);
    }
  });

  it('lost_answer_same_key_one_payment (cases 10 and 20), and a failed creation is finished by the same key (case 19)', async () => {
    const s = await inside();
    const key = randomUUID();
    const first = await c.pay(s.reference, FALLBACK, key);
    const again = await c.pay(s.reference, FALLBACK, key);
    expect([again.status, again.body.nextAction]).toEqual([201, first.body.nextAction]);
    expect(await paymentsOf(s.bookingId)).toHaveLength(2);
    const f = await inside();
    const key2 = randomUUID();
    sim.queue(acc.id, 'unavailable');
    expect((await c.pay(f.reference, FALLBACK, key2)).status).toBe(503);
    expect(await payableObjects(f.bookingId)).toBe(0);
    const done = await c.pay(f.reference, FALLBACK, key2);
    expect([done.status, done.body.nextAction?.type]).toEqual([201, 'redirect']);
    expect(await paymentsOf(f.bookingId)).toHaveLength(2);
    expect(await payableObjects(f.bookingId)).toBe(1);
  });

  it('a late collection of the closed payment while the new one is open: recorded, and staff are told (case 27)', async () => {
    const s = await inside();
    expect((await c.pay(s.reference, FALLBACK)).status).toBe(201);
    sim.settle(acc.id, s.ref, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, s.id))).outcome).toBe('processed');
    expect((await paymentsOf(s.bookingId))[0]!.status).toBe('succeeded');
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:late_success:${s.id}`, status: 'open' } })).toBe(1);
  });
});

describe('why not, in a closed list (section 2.4)', () => {
  it('reasons_are_a_closed_list: out of time is closing; what the gateway never confirmed is unconfirmed, never "in a moment"', async () => {
    const late = await inside();
    await expireNow(late.id);
    expect((await read(late.reference)).body.code).toBe('payment_not_open');
    expect(why(await c.pay(late.reference, INSIDE))).toEqual([409, 'payment_attempt_in_progress', 'closing']);
    // No object at the gateway (its creation never answered): not replaced (case 22), and past its time still not closed.
    const b = await booking();
    sim.queue(acc.id, 'timeout');
    expect((await c.pay(b.reference, INSIDE)).status).toBe(503);
    expect(why(await c.pay(b.reference, { method: 'apple_pay', replaceLiveAttempt: true }))).toEqual([409, 'payment_attempt_in_progress', 'unconfirmed']);
    const [p] = await paymentsOf(b.bookingId);
    await expireNow(p!.id);
    expect(why(await c.pay(b.reference, INSIDE))).toEqual([409, 'payment_attempt_in_progress', 'unconfirmed_expired']);
  });

  it('no object and its account in pause (review point 7): neither carried on nor replaced, and it says so', async () => {
    const b = await booking();
    sim.queue(acc.id, 'timeout');
    expect((await c.pay(b.reference, INSIDE)).status).toBe(503);
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
    await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'active' } });
    const page = await read(b.reference);
    expect([page.status, page.body.code, page.body.mount]).toEqual([409, 'payment_attempt_in_progress', undefined]);
    expect(why(await c.pay(b.reference, INSIDE))).toEqual([409, 'payment_attempt_in_progress', 'waiting']);
    expect(why(await c.pay(b.reference, FALLBACK))).toEqual([409, 'payment_attempt_in_progress', 'unconfirmed']);
    expect(await payableObjects(b.bookingId)).toBe(0);
    expect((await paymentsOf(b.bookingId)).map((p) => p.status)).toEqual(['created']);
  });

  it('a payment link is told no reason, and a reload finishes a payment whose creation answer was lost (case 21)', async () => {
    const l = await openedByLink();
    sim.settle(acc.id, l.ref, 'pending');
    await l.pay();
    const r = await l.pay();
    expect(why(r)).toEqual([409, 'payment_attempt_in_progress', undefined]);
    const b = await booking();
    sim.queue(acc.id, 'timeout_after_create');
    expect((await c.pay(b.reference, INSIDE)).status).toBe(503);
    const objects = sim.objectCount(acc.id);
    expect((await read(b.reference)).body.mount).toBeDefined();
    expect((await read(b.reference)).body.mount).toBeDefined();
    expect(sim.objectCount(acc.id)).toBe(objects);
  });
});

describe('the start limit (review point 8)', () => {
  it('ten_starts_an_hour: the eleventh is a 429 that touches nothing, and the open payment can still be shown', async () => {
    const limited = await makeApp({ PAYMENT_ATTEMPTS_PER_HOUR_PER_USER: '10' });
    try {
      const s = await inside();
      const start = (body: object) => limited.http().post(`/booking-requests/${s.reference}/payments`).set(STATE_HEADERS).set('Cookie', c.cookie).set('Idempotency-Key', randomUUID()).send(body);
      for (let i = 0; i < 10; i++) expect((await start(INSIDE)).status).toBe(201);
      const r = await start(FALLBACK);
      expect([r.status, r.body.code]).toEqual([429, 'rate_limited']);
      expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['requires_action']);
      const page = await limited.http().post(`/booking-requests/${s.reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ component: 'simulator' });
      expect(page.body.mount).toBeDefined();
    } finally {
      await limited.app.close();
    }
  });
});

describe('the balance (C4)', () => {
  it('balance_is_paid_on_the_same_page: the amount is the API\'s next item, the fallback too, and no body can carry one', async () => {
    const b = await booking(true);
    expect((await c.pay(b.reference, INSIDE)).status).toBe(201);
    const [deposit] = await paymentsOf(b.bookingId);
    sim.settle(acc.id, deposit!.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, deposit!.id));
    const plan = (await c.plan(b.reference)).body;
    expect(plan.nextPayable.sequence).toBe(2);
    expect((await c.pay(b.reference, { ...INSIDE, amountMinor: '1' })).status).toBe(422);
    const r = await c.pay(b.reference, INSIDE);
    expect([r.status, r.body.amountMinor, r.body.nextAction]).toEqual([201, plan.nextPayable.amountMinor, { type: 'embedded', component: 'simulator', url: `${WEB_ORIGIN}/pay/embedded/simulator/${b.reference}` }]);
    const page = await read(b.reference);
    expect(page.body).toMatchObject({ amountMinor: plan.nextPayable.amountMinor, mount: { component: 'simulator' } });
    const f = await c.pay(b.reference, FALLBACK);
    expect([f.status, f.body.amountMinor, f.body.nextAction.type]).toEqual([201, plan.nextPayable.amountMinor, 'redirect']);
    expect(await payableObjects(b.bookingId)).toBe(1);
  });
});
