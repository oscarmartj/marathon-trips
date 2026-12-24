// Task 20.fix-2 (plan docs/plans/20.fix-2-stuck-attempt.md): an attempt whose creation was lost ends once its object could no
// longer be paid and the gateway holds none; what appears later is recorded by the daily reconciliation. Against the
// simulator, and against the fake Stripe for the real times. No worker runs here: a queued job is read from the queue and
// run as the worker would.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { StripeBnplProvider } from '../../../src/modules/payments/adapters/stripe/bnpl';
import { StripeProvider } from '../../../src/modules/payments/adapters/stripe/stripe';
import type { StripeTransport } from '../../../src/modules/payments/adapters/stripe/stripe';
import { PaymentAttemptSyncService } from '../../../src/modules/payments/core/attempt-sync.service';
import type { SyncAction } from '../../../src/modules/payments/core/attempt-sync.service';
import { PaymentAttemptsService } from '../../../src/modules/payments/core/attempts.service';
import { ProviderGateway, credentialsAad, webhookSecretAad } from '../../../src/modules/payments/core/gateway';
import { ProviderError } from '../../../src/modules/payments/core/provider';
import type { PaymentProvider } from '../../../src/modules/payments/core/provider';
import { RECHECK_ENDED_MS, ReconciliationService } from '../../../src/modules/payments/core/reconciliation.service';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { PAYMENT_SETTINGS } from '../../../src/modules/payments/core/settings';
import { webhookPathTokenHash } from '../../../src/modules/payments/core/webhooks.service';
import { BookingExpiryService } from '../../../src/modules/bookings/expiry.service';
import { SettingsService } from '../../../src/platform/flags/flags.service';
import { ApiError } from '../../../src/platform/http/api-error';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, expireNow, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';
import { pricedWorld } from '../../support/pricing';
import { FakeStripe } from '../../contract/subjects/stripe-fake';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
let acc: SimAccount;
const fake = new FakeStripe();
/** What happens to the next session create: it never reaches Stripe, or it does and its answer is lost. */
let nextCreate: 'dropped' | 'answer lost' | null = null;
/** Stripe's list does not show the sessions (a late list, or an object nobody finds yet). */
let hidden = false;
const transport: StripeTransport = async (req) => {
  const create = req.method === 'POST' && req.path === '/v1/checkout/sessions';
  if (create && nextCreate === 'dropped') {
    nextCreate = null;
    throw new ProviderError('provider_timeout', true);
  }
  if (hidden && req.method === 'GET' && req.path === '/v1/checkout/sessions') return { status: 200, headers: {}, body: JSON.stringify({ object: 'list', data: [], has_more: false }) };
  const res = await fake.transport(req);
  if (create && nextCreate === 'answer lost') {
    nextCreate = null;
    throw new ProviderError('provider_timeout', true);
  }
  return res;
};
const registered = new Map<string, PaymentProvider | undefined>();
const byKey = () => (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;

beforeAll(async () => {
  t = await makeApp();
  for (const k of ['stripe', 'stripe_bnpl']) registered.set(k, byKey().get(k));
  byKey().set('stripe', new StripeProvider({ transport, now: () => fake.now() }));
  byKey().set('stripe_bnpl', new StripeBnplProvider({ transport, now: () => fake.now() }));
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  await resetGatewayHealth(t);
  // An account per test, so its health and its objects are its own.
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  nextCreate = null;
  hidden = false;
  fake.now = () => new Date();
});
afterAll(async () => {
  for (const [k, v] of registered) if (v) byKey().set(k, v);
  await t.prisma.providerAccount.updateMany({ where: { adapterKey: { in: ['stripe', 'stripe_bnpl'] }, status: 'active' }, data: { status: 'paused' } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const sync = () => t.app.get(PaymentAttemptSyncService);
const paymentsOf = (bookingId: string) => t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
const row = (id: string) => t.prisma.payment.findUniqueOrThrow({ where: { id } });
const after = (p: { createdAt: Date }, ms: number) => new Date(p.createdAt.getTime() + ms);
const openTasks = (ref: string) => t.prisma.task.count({ where: { sourceRef: ref, status: 'open', deletedAt: null } });
const booking = async () => approvedBooking(t, admin, await pricedWorld(admin), c);
const endAudits = (id: string) => t.prisma.auditLog.findMany({ where: { entityType: 'Payment', entityId: id, action: 'payments.payment.status_changed' } });
const contextOf = (a: { changes: unknown }) => (a.changes as { _context?: { reason?: string; credentialsChanged?: boolean } })._context;
const jobsOf = (id: string) => t.prisma.$queryRawUnsafe<Array<{ id: string; data: { paymentId: string; action: SyncAction } }>>(`SELECT id::text AS id, data FROM pgboss.job WHERE name = 'payments.attempts' AND data->>'paymentId' = $1`, id);
const dropJobs = (id: string) => t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'payments.attempts' AND data->>'paymentId' = $1`, id);
/** Takes the attempt's jobs off the queue and runs them, as the worker does. */
async function work(id: string): Promise<SyncAction[]> {
  const jobs = await jobsOf(id);
  await dropJobs(id);
  for (const j of jobs) await sync().run(j.data.paymentId, j.data.action);
  return jobs.map((j) => j.data.action);
}
/** The daily run for one account, two hours on, so nothing it needs is still in flight. */
const reconcile = async (accountId: string, now = new Date(Date.now() + 2 * HOUR)) => (await t.app.get(ReconciliationService).runAccount(accountId, { now }))!;

/** A start whose creation times out: with `timeout` nothing is made at the gateway, with `timeout_after_create` it is. */
async function lost(outcome: 'timeout' | 'timeout_after_create' = 'timeout') {
  const b = await booking();
  sim.queue(acc.id, outcome);
  const key = randomUUID();
  expect((await c.pay(b.reference, { method: 'card' }, key)).status).toBe(503);
  const [p] = await paymentsOf(b.bookingId);
  expect(p).toMatchObject({ status: 'created', providerPaymentRef: null, liveBookingId: b.bookingId });
  return { ...b, key, p: p! };
}
/** The same, ended by the rule while the gateway does not show the object it holds. */
async function endedWithObject(action: 'expire' | 'cancel' = 'expire') {
  const s = await lost('timeout_after_create');
  sim.failNextRetrieve(acc.id, 'not_found');
  expect(await sync().run(s.p.id, action, after(s.p, 3 * HOUR))).toBe('applied');
  expect((await row(s.p.id)).status).toBe(action === 'cancel' ? 'cancelled' : 'expired');
  return { ...s, ref: sim.find(acc.id, { paymentId: s.p.id })!.ref };
}

interface StripeAccount { id: string; key: string }
/** A Stripe account of either adapter, active, with the rule its method needs. */
async function stripeAccount(adapterKey: 'stripe' | 'stripe_bnpl'): Promise<StripeAccount> {
  const id = randomUUID();
  const key = fake.newAccount();
  const creds = t.box.encrypt(JSON.stringify({ secretKey: key }), credentialsAad(id));
  const secret = t.box.encrypt(`whsec_${randomBytes(24).toString('hex')}`, webhookSecretAad(id));
  await t.prisma.providerAccount.create({
    data: {
      id, adapterKey, displayName: `Lost ${id.slice(0, 8)}`, mode: 'test', status: 'active', lastConnectionTestResult: 'ok', lastConnectionTestAt: new Date(),
      credentialsCiphertext: creds.ciphertext, credentialsKeyVersion: creds.keyVersion, webhookSecretCiphertext: secret.ciphertext, webhookKeyVersion: secret.keyVersion,
      webhookPathTokenHash: webhookPathTokenHash(t.config.AUTH_HMAC_KEY, randomBytes(32).toString('base64url')),
    },
  });
  await t.prisma.routingRule.create({ data: { providerAccountId: id, method: adapterKey === 'stripe' ? 'card' : 'bnpl', countries: ['AU'], anyCountry: false, currency: 'AUD', priority: 100 } });
  await onlyAccount(t, id);
  return { id, key };
}
async function changeKey(accountId: string, secretKey: string): Promise<void> {
  const sealed = t.box.encrypt(JSON.stringify({ secretKey }), credentialsAad(accountId));
  await t.prisma.$executeRawUnsafe(`UPDATE provider_accounts SET "credentialsCiphertext" = $2, "credentialsKeyVersion" = $3, "credentialsChangedAt" = clock_timestamp(), version = version + 1 WHERE id = $1::uuid`, accountId, sealed.ciphertext, sealed.keyVersion);
}
async function lostAtStripe(method: 'card' | 'bnpl', how: 'dropped' | 'answer lost' = 'dropped') {
  const b = await booking();
  nextCreate = how;
  expect((await c.pay(b.reference, { method })).status).toBe(503);
  const [p] = await paymentsOf(b.bookingId);
  expect(p).toMatchObject({ status: 'created', providerPaymentRef: null });
  return { ...b, p: p! };
}

describe('an attempt the gateway never received ends on its own (section 4.1)', () => {
  it.each([['stripe', 'card', 60, 90], ['stripe_bnpl', 'bnpl', 60, 90], ['stripe', 'card', 15, 75]] as const)('%s, %s, an attempt of %i minutes: at minute %i and not before; then the customer pays', async (adapter, method, expiry, minute) => {
    await stripeAccount(adapter);
    const settings = t.app.get(SettingsService);
    await settings.set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, expiry);
    try {
      const s = await lostAtStripe(method);
      expect(s.p.pendingExpiresAt.getTime() - s.p.createdAt.getTime()).toBeGreaterThan((expiry - 1) * MINUTE);
      const deadline = Math.max(s.p.pendingExpiresAt.getTime(), s.p.createdAt.getTime() + 45 * MINUTE) + 30 * MINUTE;
      expect(Math.round((deadline - s.p.createdAt.getTime()) / MINUTE)).toBe(minute);
      expect(await sync().run(s.p.id, 'expire', new Date(deadline - 1))).toBe('unresolved');
      expect(await row(s.p.id)).toMatchObject({ status: 'created', liveBookingId: s.bookingId });
      expect(await sync().run(s.p.id, 'expire', new Date(deadline))).toBe('applied');
      expect(await row(s.p.id)).toMatchObject({ status: 'expired', liveBookingId: null, providerPaymentRef: null });
      expect((await endAudits(s.p.id)).map(contextOf)).toEqual([expect.objectContaining({ reason: 'not_found_at_gateway', credentialsChanged: false })]);
      const plan = await c.plan(s.reference);
      expect([plan.body.payable, plan.body.liveAttempt]).toEqual([true, null]);
      expect((await c.pay(s.reference, { method })).status).toBe(201);
    } finally {
      await settings.set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, PAYMENT_SETTINGS.attemptExpiryMinutes.fallback);
    }
  });

  it('a pay later session nobody was sent to has no PaymentIntent that could outlive it', async () => {
    const a = await stripeAccount('stripe_bnpl');
    const s = await lostAtStripe('bnpl', 'answer lost');
    const [session] = [...fake.account(a.key).sessions.values()];
    expect(session).toMatchObject({ payment_intent: null, metadata: { mt_payment_id: s.p.id } });
    fake.now = () => after(s.p, 46 * MINUTE);
    // Found, it ends the usual way: its session ran out and there is nothing behind it.
    expect(await sync().run(s.p.id, 'expire', after(s.p, 61 * MINUTE))).toBe('applied');
    expect(await row(s.p.id)).toMatchObject({ status: 'expired', providerPaymentRef: session!.id });
    expect((await endAudits(s.p.id)).map((x) => contextOf(x)?.reason)).toEqual([undefined]);
  });

  it('a gateway that fails, or a call our own wrapper refuses, is not a "none": nothing ends, and the task says what to do', async () => {
    const s = await lost();
    const late = after(s.p, 30 * HOUR);
    for (const fault of ['unavailable', 'auth_failed', 'not_found_error'] as const) {
      sim.failNextRetrieve(acc.id, fault);
      await expect(sync().run(s.p.id, 'expire', late)).rejects.toThrow();
    }
    const spy = vi.spyOn(t.app.get(ProviderGateway), 'call').mockRejectedValueOnce(new ApiError(409, 'test_adapter_blocked_in_environment', 'x'));
    await expect(sync().run(s.p.id, 'expire', late)).rejects.toMatchObject({ code: 'test_adapter_blocked_in_environment' });
    spy.mockRestore();
    expect(await row(s.p.id)).toMatchObject({ status: 'created', liveBookingId: s.bookingId });
    const task = await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:unresolved:${s.p.id}`, status: 'open' } });
    expect(task.description).toMatch(/ends on its own once the gateway answers/);
    // The gateway answers again: it ends, and the task closes.
    expect(await sync().run(s.p.id, 'expire', late)).toBe('applied');
    expect(await openTasks(`payments:unresolved:${s.p.id}`)).toBe(0);
  });

  it('never one with a reference, nor one whose payment is on its way', async () => {
    const b = await booking();
    expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
    const [p] = await paymentsOf(b.bookingId);
    sim.failNextRetrieve(acc.id, 'not_found');
    expect(await sync().run(p!.id, 'expire', after(p!, 48 * HOUR))).toBe('unresolved');
    expect(await row(p!.id)).toMatchObject({ status: 'requires_action', liveBookingId: b.bookingId });
    expect((await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:unresolved:${p!.id}` } })).description).toMatch(/First check at the gateway whether it was paid.*Only if the gateway shows that it was not paid and can no longer be paid/);
    const d = await booking();
    sim.queue(acc.id, 'pending');
    await c.pay(d.reference, { method: 'card' });
    const [q] = await paymentsOf(d.bookingId);
    sim.failNextRetrieve(acc.id, 'not_found');
    expect(await sync().run(q!.id, 'expire', after(q!, 48 * HOUR))).toBe('unresolved');
    expect((await row(q!.id)).status).toBe('pending');
  });

  it('a_webhook_brings_the_reference_between_the_lookup_and_the_end: it stays, whatever its status says', async () => {
    const s = await lost();
    const gateway = t.app.get(ProviderGateway);
    const call = gateway.call.bind(gateway);
    const spy = vi.spyOn(gateway, 'call').mockImplementationOnce(async (accountId, op, fn) => {
      const answer = await call(accountId, op, fn);
      // Only the reference: a status that has not moved must not be what protects it.
      await t.prisma.payment.update({ where: { id: s.p.id }, data: { providerPaymentRef: `sim_pay_${'a'.repeat(24)}` } });
      return answer;
    });
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('unresolved');
    spy.mockRestore();
    expect(await row(s.p.id)).toMatchObject({ status: 'created', liveBookingId: s.bookingId, providerPaymentRef: `sim_pay_${'a'.repeat(24)}` });
  });

  it('asked to cancel after that time (its booking was cancelled), it ends as cancelled, not as expired', async () => {
    const s = await lost();
    expect(await sync().run(s.p.id, 'cancel', after(s.p, HOUR))).toBe('unresolved');
    expect(await sync().run(s.p.id, 'cancel', after(s.p, 3 * HOUR))).toBe('applied');
    expect(await row(s.p.id)).toMatchObject({ status: 'cancelled', liveBookingId: null });
    expect((await endAudits(s.p.id)).map(contextOf)).toEqual([expect.objectContaining({ to: 'cancelled', reason: 'not_found_at_gateway' })]);
  });

  it('two sweeps at once: one end, one audit row', async () => {
    const s = await lost();
    expect(await Promise.all([1, 2, 3].map(() => sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))))).toEqual(['applied', 'applied', 'applied']);
    expect(await endAudits(s.p.id)).toHaveLength(1);
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('not_live');
  });

  it('a paused account is still asked, so it does not keep the booking', async () => {
    const s = await lost();
    await onlyAccount(t, null);
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('applied');
  });

  it('the deposit time ran out meanwhile: the booking expires, as after any attempt that ends without money', async () => {
    const s = await lost();
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = clock_timestamp() - interval '1 minute' WHERE id = $1::uuid`, s.bookingId);
    const expiry = t.app.get(BookingExpiryService);
    expect(await expiry.expireApproval(s.bookingId)).toBe('blocked');
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('applied');
    const jobs = await t.prisma.$queryRawUnsafe<Array<{ data: { bookingId: string } }>>(`SELECT data FROM pgboss.job WHERE name = 'bookings.maintenance' AND data->>'bookingId' = $1`, s.bookingId);
    expect(jobs).toHaveLength(1);
    expect(await expiry.expireApproval(jobs[0]!.data.bookingId)).toBe('changed');
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: s.bookingId } })).status).toBe('expired');
  });
});

describe('credentials changed since (section 4.1)', () => {
  it.each([['of the same gateway account', false], ['of another gateway account', true]])('%s: it ends all the same, and the audit says they had changed', async (_name, another) => {
    const a = await stripeAccount('stripe');
    const s = await lostAtStripe('card');
    await changeKey(a.id, another ? fake.newAccount() : a.key);
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('applied');
    expect(await row(s.p.id)).toMatchObject({ status: 'expired', liveBookingId: null });
    expect((await endAudits(s.p.id)).map(contextOf)).toEqual([expect.objectContaining({ reason: 'not_found_at_gateway', credentialsChanged: true })]);
  });

  it('a revoked key gives errors, so nothing ends; a working one, of any account, frees the booking', async () => {
    const a = await stripeAccount('stripe');
    const s = await lostAtStripe('card');
    await changeKey(a.id, `sk_test_${randomBytes(12).toString('hex')}`);
    await expect(sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).rejects.toMatchObject({ code: 'provider_auth_failed' });
    expect((await row(s.p.id)).status).toBe('created');
    await changeKey(a.id, a.key);
    expect(await sync().run(s.p.id, 'expire', after(s.p, 3 * HOUR))).toBe('applied');
  });
});

describe('a start repeated after the attempt ran out of time (section 4.2)', () => {
  const secretsIn = (body: unknown) => JSON.stringify(body).match(/https?:\/\/|sim_pay_|checkout\//g);

  it('makes_nothing_at_the_gateway, and says that asking again does not help', async () => {
    const s = await lost();
    await expireNow(s.p.id);
    const before = sim.createCalls(acc.id);
    for (const key of [s.key, randomUUID()]) {
      const res = await c.pay(s.reference, { method: 'card' }, key);
      expect([res.status, res.body.code, res.body.reason]).toEqual([409, 'payment_attempt_in_progress', 'unconfirmed_expired']);
    }
    expect(sim.createCalls(acc.id)).toBe(before);
    expect(sim.objectCount(acc.id)).toBe(0);
    expect((await jobsOf(s.p.id)).map((j) => j.data.action)).toEqual(['expire']);
  });

  it('in time it still says to repeat it, and repeating it works', async () => {
    const s = await lost();
    // Another method asks to close it first: the gateway cannot confirm there is nothing to close.
    const other = await c.pay(s.reference, { method: 'apple_pay', replaceLiveAttempt: true });
    expect([other.status, other.body.code, other.body.reason]).toEqual([409, 'payment_attempt_in_progress', 'unconfirmed']);
    expect((await c.pay(s.reference, { method: 'card' }, s.key)).status).toBe(201);
  });

  it('an object found then is recorded and closed, and its address is given to nobody', async () => {
    const s = await lost('timeout_after_create');
    await expireNow(s.p.id);
    const res = await c.pay(s.reference, { method: 'card' }, s.key);
    expect([res.status, res.body.reason]).toEqual([409, 'closing']);
    expect(secretsIn(res.body)).toBeNull();
    const { ref } = sim.find(acc.id, { paymentId: s.p.id })!;
    expect(await row(s.p.id)).toMatchObject({ status: 'requires_action', providerPaymentRef: ref });
    expect(await work(s.p.id)).toEqual(['expire']);
    expect((await row(s.p.id)).status).toBe('expired');
    expect(sim.find(acc.id, { ref })!.status).toBe('cancelled');
  });

  it('money found then is recorded, and the answer says it is settled', async () => {
    const s = await lost('timeout_after_create');
    await expireNow(s.p.id);
    sim.settle(acc.id, sim.find(acc.id, { paymentId: s.p.id })!.ref, 'succeeded');
    const res = await c.pay(s.reference, { method: 'card' }, s.key);
    expect([res.status, res.body.status, res.body.nextAction]).toEqual([201, 'succeeded', undefined]);
  });

  it('no_address_without_a_stored_reference: if recording the object fails, the customer gets nothing to pay on', async () => {
    const b = await booking();
    const spy = vi.spyOn(t.app.get(PaymentAttemptsService), 'record').mockRejectedValueOnce(new ApiError(409, 'payment_state_changed', 'x'));
    const res = await c.pay(b.reference, { method: 'card' });
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect(secretsIn(res.body)).toBeNull();
    expect((await paymentsOf(b.bookingId))[0]).toMatchObject({ status: 'created', providerPaymentRef: null });
  });
});

describe('what appears after the end (section 4.3)', () => {
  it('a webhook of money for it, with another attempt already paid: posted once, and flagged', async () => {
    const s = await endedWithObject();
    expect((await c.pay(s.reference, { method: 'card' })).status).toBe(201);
    const second = (await paymentsOf(s.bookingId))[1]!;
    sim.settle(acc.id, second.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, second.id));
    sim.settle(acc.id, s.ref, 'succeeded');
    expect((await deliver(t, acc, sim.paymentEvent(acc.secret, { ref: s.ref, status: 'succeeded', amountMinor: s.p.amountMinor, currency: 'AUD', paymentId: s.p.id }))).outcome).toBe('processed');
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['succeeded', 'succeeded']);
    expect(await openTasks(`payments:late_success:${s.p.id}`)).toBe(1);
    expect((await ledgerOf(t, s.bookingId)).filter((l) => l.idempotencyKey === `payment:${s.p.id}:succeeded`)).toHaveLength(1);
  });

  it.each(['expire', 'cancel'] as const)('the webhook is lost (ended by %s): the daily reconciliation finds the money, posts it and flags it, once', async (action) => {
    const s = await endedWithObject(action);
    sim.settle(acc.id, s.ref, 'succeeded');
    await reconcile(acc.id);
    expect(await row(s.p.id)).toMatchObject({ status: 'succeeded', providerPaymentRef: s.ref });
    expect(await openTasks(`payments:late_success:${s.p.id}`)).toBe(1);
    await reconcile(acc.id);
    expect((await ledgerOf(t, s.bookingId)).filter((l) => l.idempotencyKey === `payment:${s.p.id}:succeeded`)).toHaveLength(1);
  });

  it('an object still open: it is cancelled, and its task closes', async () => {
    const s = await endedWithObject();
    await dropJobs(s.p.id);
    await reconcile(acc.id);
    expect(await openTasks(`payments:orphan:${s.p.id}`)).toBe(1);
    expect(await work(s.p.id)).toEqual(['cancel_orphan']);
    expect(sim.find(acc.id, { ref: s.ref })!.status).toBe('cancelled');
    expect(await openTasks(`payments:orphan:${s.p.id}`)).toBe(0);
    expect((await row(s.p.id)).status).toBe('expired');
  });

  it('a_payment_on_its_way_is_followed_until_it_ends, also when a job is lost', async () => {
    const s = await endedWithObject();
    await dropJobs(s.p.id);
    sim.settle(acc.id, s.ref, 'pending');
    await reconcile(acc.id);
    expect(await openTasks(`payments:orphan:${s.p.id}`)).toBe(1);
    // The job gave up and is gone; the payment is still on its way the next day, and the day after it is collected.
    await dropJobs(s.p.id);
    await reconcile(acc.id);
    expect(await work(s.p.id)).toEqual(['cancel_orphan']);
    expect([(await row(s.p.id)).status, await openTasks(`payments:orphan:${s.p.id}`)]).toEqual(['expired', 1]);
    sim.settle(acc.id, s.ref, 'succeeded');
    await reconcile(acc.id);
    expect(await work(s.p.id)).toEqual(['cancel_orphan']);
    expect((await row(s.p.id)).status).toBe('succeeded');
    expect(await openTasks(`payments:late_success:${s.p.id}`)).toBe(1);
  });

  it('the_end_that_was_already_there (Stripe, a creation refused after 14 minutes and not found): looked for again too', async () => {
    const a = await stripeAccount('stripe');
    const b = await booking();
    nextCreate = 'answer lost';
    const key = randomUUID();
    expect((await c.pay(b.reference, { method: 'card' }, key)).status).toBe(503);
    hidden = true;
    fake.now = () => new Date(Date.now() + 15 * MINUTE);
    expect((await c.pay(b.reference, { method: 'card' }, key)).body.status).toBe('failed');
    const [p] = await paymentsOf(b.bookingId);
    expect(p).toMatchObject({ status: 'failed', failureCode: 'provider_rejected', providerPaymentRef: null });
    hidden = false;
    fake.now = () => new Date();
    const [session] = [...fake.account(a.key).sessions.values()];
    fake.pay(a.key, session!.id);
    await reconcile(a.id);
    expect(await row(p!.id)).toMatchObject({ status: 'succeeded', providerPaymentRef: session!.id });
    expect(await openTasks(`payments:late_success:${p!.id}`)).toBe(1);
  });

  it('one the gateway cannot read does not stop the others, and the run does not call itself complete', async () => {
    const [older, newer] = [await endedWithObject(), await endedWithObject()];
    for (const x of [older, newer]) sim.settle(acc.id, x.ref, 'succeeded');
    // The newest is read first.
    sim.failNextRetrieve(acc.id, 'unavailable');
    const run = await reconcile(acc.id);
    expect([(await row(older.p.id)).status, (await row(newer.p.id)).status]).toEqual(['succeeded', 'expired']);
    expect(run.errorCode).toBe('gateway_errors');
    await reconcile(acc.id);
    expect((await row(newer.p.id)).status).toBe('succeeded');
  });

  it('more than a run may read: it says it was cut short', async () => {
    const [older, newer] = [await endedWithObject(), await endedWithObject()];
    const run = async (maxObjects: number) => (await t.app.get(ReconciliationService).runAccount(acc.id, { now: new Date(Date.now() + 2 * HOUR), maxObjects }))!;
    expect((await run(1)).errorCode).toBe('object_cap');
    expect([(await row(older.p.id)).providerPaymentRef, (await row(newer.p.id)).providerPaymentRef]).toEqual([null, newer.ref]);
    expect((await run(1)).errorCode).toBeNull();
    expect((await row(older.p.id)).providerPaymentRef).toBe(older.ref);
  });

  it('for seven days, and one that cannot be recorded does not stop the others', async () => {
    const s = await endedWithObject();
    const other = await endedWithObject();
    for (const x of [s, other]) sim.settle(acc.id, x.ref, 'succeeded');
    const ended = (await row(s.p.id)).updatedAt.getTime();
    await reconcile(acc.id, new Date(ended + RECHECK_ENDED_MS + MINUTE));
    expect([(await row(s.p.id)).status, (await row(other.p.id)).status]).toEqual(['expired', 'expired']);
    // The newest is read first: its recording fails, the other goes on, and the run does not call itself complete.
    const spy = vi.spyOn(t.app.get(PaymentAttemptsService), 'record').mockRejectedValueOnce(new ApiError(503, 'payment_processing_delayed', 'x'));
    const partial = await reconcile(acc.id, new Date(ended + RECHECK_ENDED_MS - HOUR));
    spy.mockRestore();
    expect([(await row(s.p.id)).status, (await row(other.p.id)).status]).toEqual(['succeeded', 'expired']);
    expect(partial.errorCode).toBe('gateway_errors');
  });
});
