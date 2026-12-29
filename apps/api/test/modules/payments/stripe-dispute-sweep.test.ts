// The daily dispute sweep with Stripe (plan docs/plans/21.6-stripe-dispute-sweep.md): a Stripe dispute names the
// PaymentIntent and our payment holds the Checkout Session, so the sweep must find the payment as the webhook does. Real
// bookings and payments through the API and signed webhooks through the real route, against the fake Stripe of the
// contract. The registry's Stripe adapter is swapped for this file only; nothing reaches Stripe.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { StripeProvider, stripeManifest } from '../../../src/modules/payments/adapters/stripe/stripe';
import type { StripeResponse, StripeTransport } from '../../../src/modules/payments/adapters/stripe/stripe';
import { ProviderAccountsService } from '../../../src/modules/payments';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import type { PaymentProvider, ProviderActivity, ProviderContext } from '../../../src/modules/payments/core/provider';
import { ReconciliationService, reconciliationTaskRef } from '../../../src/modules/payments/core/reconciliation.service';
import type { RunView } from '../../../src/modules/payments/core/reconciliation.service';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { PayingCustomer, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sendWebhook } from '../../support/payments';
import type { SimAccount } from '../../support/payments';
import { pricedWorld } from '../../support/pricing';
import { FakeStripe } from '../../contract/subjects/stripe-fake';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const HOUR = 3_600_000;
let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
const fake = new FakeStripe();
interface StripeAccount extends SimAccount { key: string }
let acc: StripeAccount;

/** What happens the next time Stripe is asked which session a PaymentIntent belongs to: a delay, or another answer. */
let onPaymentLookup: (() => Promise<StripeResponse | void>) | null = null;
const transport: StripeTransport = async (req) => {
  if (onPaymentLookup && req.method === 'GET' && req.path === '/v1/checkout/sessions' && (req.query ?? []).some(([k]) => k === 'payment_intent')) {
    const hook = onPaymentLookup;
    onPaymentLookup = null;
    const answer = await hook();
    if (answer) return answer;
  }
  return fake.transport(req);
};
const refusal = (status: number): StripeResponse => ({ status, headers: {}, body: JSON.stringify({ error: { type: 'invalid_request_error' } }) });

/** A Stripe adapter that also lists the gateway's disputes, which the real one does not: the core's path for a missed opening. */
class ListingStripe extends StripeProvider {
  override readonly manifest = { ...stripeManifest(), capabilities: { ...stripeManifest().capabilities, reconciliation: { activity: true, settlements: false } } };
  async listActivity(ctx: ProviderContext): Promise<{ items: ProviderActivity[] }> {
    const items = [...fake.account(ctx.credentials.secretKey!).disputes.values()].map((d): ProviderActivity => ({
      kind: 'dispute', ref: d.id, paymentRef: d.payment_intent, amount: { amountMinor: BigInt(d.amount), currency: d.currency.toUpperCase() }, status: d.status, occurredAt: new Date(),
    }));
    return { items };
  }
}

const adapters = () => (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
const plain = new StripeProvider({ transport, now: () => fake.now() });
const listing = new ListingStripe({ transport, now: () => fake.now() });
let registered: PaymentProvider | undefined;

async function stripeAccount(): Promise<StripeAccount> {
  const key = fake.newAccount();
  const secret = `whsec_${randomBytes(24).toString('hex')}`;
  const { id, webhookUrl } = await t.app.get(ProviderAccountsService).createStripeTestAccount({ secretKey: key, webhookSecret: secret, displayName: `Stripe ${randomUUID().slice(0, 8)}` });
  return { id, key, secret, pathToken: webhookUrl.split('/').pop()! };
}

beforeAll(async () => {
  t = await makeApp();
  registered = adapters().get('stripe');
  adapters().set('stripe', plain);
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  onPaymentLookup = null;
  adapters().set('stripe', plain);
  await resetGatewayHealth(t);
  // Each test has its own account, so a sweep only sees that test's disputes.
  acc = await stripeAccount();
  await onlyAccount(t, acc.id);
});
afterAll(async () => {
  if (registered) adapters().set('stripe', registered);
  await t.prisma.providerAccount.updateMany({ where: { adapterKey: 'stripe', status: 'active' }, data: { status: 'paused' } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

type Dispute = ReturnType<FakeStripe['openDispute']>;
interface Paid { reference: string; bookingId: string; paymentId: string; session: string; amountMinor: bigint }

/** A booking whose payment Stripe collected. */
async function paid(a: StripeAccount = acc): Promise<Paid> {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
  expect([p.providerAccountId, p.providerPaymentRef!.slice(0, 3)]).toEqual([a.id, 'cs_']);
  fake.pay(a.key, p.providerPaymentRef!);
  await t.http().post(`/booking-requests/${reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});
  expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('succeeded');
  return { reference, bookingId, paymentId: p.id, session: p.providerPaymentRef!, amountMinor: p.amountMinor };
}

async function deliver(d: Dispute, type: string): Promise<string> {
  const w = fake.event(acc.key, acc.secret, d.id, new Date(), { type });
  expect((await sendWebhook(t, acc, w)).status).toBe(200);
  const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
  return t.app.get(PaymentWebhooksService).process(ev.id);
}

/** A paid booking with a dispute whose opening webhook arrived. */
async function disputed(): Promise<Paid & { d: Dispute; disputeId: string }> {
  const b = await paid();
  const d = fake.openDispute(acc.key, b.session);
  expect(d.payment_intent).toMatch(/^pi_/);
  expect(await deliver(d, 'charge.dispute.created')).toBe('processed');
  return { ...b, d, disputeId: (await t.prisma.dispute.findFirstOrThrow({ where: { bookingId: b.bookingId } })).id };
}

/** The daily run, late enough for what just happened not to count as in flight. */
async function sweep(hours = 3): Promise<RunView> {
  const run = await t.app.get(ReconciliationService).runAccount(acc.id, { trigger: 'scheduled', now: new Date(Date.now() + hours * HOUR) });
  expect(run).not.toBeNull();
  return run!;
}
const disputeCodes = (r: RunView) => r.differences.filter((x) => x.code.includes('dispute')).map((x) => x.code);
const disputeOf = (id: string) => t.prisma.dispute.findUniqueOrThrow({ where: { id } });
const openTasks = (sourceRef: string) => t.prisma.task.count({ where: { sourceRef, status: 'open' } });
const chargebacks = (bookingId: string) => t.prisma.ledgerTransaction.count({ where: { bookingId, disputeId: { not: null } } });
const ledgerIsSound = async (bookingId: string) => expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [bookingId] })).toEqual([]);

/** Everything a dispute leaves on its booking, with the ids and the reference taken out so two bookings can be compared. */
async function footprint(b: Paid) {
  const disputes = await t.prisma.dispute.findMany({ where: { bookingId: b.bookingId } });
  const names: Array<[string, string]> = [[b.bookingId, '<booking>'], [b.paymentId, '<payment>'], [b.reference, '<reference>'], ...disputes.map((d): [string, string] => [d.id, '<dispute>'])];
  const clean = (v: string | null) => names.reduce((s, [id, name]) => s.split(id).join(name), v ?? '');
  const ids = [b.bookingId, b.paymentId, ...disputes.map((d) => d.id)];
  // Differences of the run about other things (a receipt job that did not run here) are not the dispute's.
  const tasks = await t.prisma.task.findMany({ where: { entityId: { in: ids }, NOT: { sourceRef: { startsWith: 'payments:recon:' } } } });
  const audit = await t.prisma.auditLog.findMany({ where: { entityId: { in: ids } }, select: { action: true } });
  const events = await t.prisma.outboxEvent.findMany({ where: { aggregateId: { in: ids } }, select: { type: true } });
  return {
    booking: (await t.prisma.booking.findUniqueOrThrow({ where: { id: b.bookingId } })).status,
    disputes: disputes.map((d) => ({ status: d.status, reason: d.reasonCode, amountMinor: d.amountMinor, withdrawn: d.fundsWithdrawnAt !== null, reinstated: d.fundsReinstatedAt !== null })),
    // By key: two postings of one transaction share their time, so they have no order of their own.
    ledger: (await ledgerOf(t, b.bookingId)).map((x) => ({ ...x, idempotencyKey: clean(x.idempotencyKey) })).sort((x, y) => (x.idempotencyKey < y.idempotencyKey ? -1 : 1)),
    tasks: tasks.map((x) => [clean(x.sourceRef), clean(x.title), x.description, x.entityType, x.status]).sort(),
    audit: audit.map((x) => x.action).sort(),
    events: events.map((x) => x.type).sort(),
  };
}

const OUTCOMES = [
  { name: 'lost, funds taken', to: { status: 'lost', withdraw: true }, status: 'lost', postings: ['chargeback:<dispute>:withdrawn'] },
  { name: 'won, funds taken and returned', to: { status: 'won', withdraw: true, reinstate: true }, status: 'won', postings: ['chargeback:<dispute>:reinstated', 'chargeback:<dispute>:withdrawn'] },
  { name: 'an inquiry closed without moving money', to: { status: 'warning_closed' }, status: 'closed', postings: [] },
] as const;

describe('a Stripe dispute whose last webhook never arrived', () => {
  it.each(OUTCOMES)('$name: the sweep leaves the booking as the webhook does, once', async ({ to, status, postings }) => {
    const byWebhook = await disputed();
    const bySweep = await disputed();
    fake.moveDispute(acc.key, byWebhook.d.id, to);
    expect(await deliver(byWebhook.d, 'charge.dispute.closed')).toBe('processed');
    fake.moveDispute(acc.key, bySweep.d.id, to);
    expect((await disputeOf(bySweep.disputeId)).status).toBe('open');

    const run = await sweep();
    expect(disputeCodes(run)).toEqual([]);
    const after = await footprint(bySweep);
    expect(after.disputes).toEqual([{ status, reason: 'fraudulent', amountMinor: bySweep.amountMinor, withdrawn: postings.length > 0, reinstated: postings.length > 1 }]);
    expect(after.ledger.map((x) => x.idempotencyKey).filter((k) => k.startsWith('chargeback:'))).toEqual(postings);
    expect(after).toEqual(await footprint(byWebhook));

    // The next day's sweep, and then the webhooks that were late, change nothing.
    expect(disputeCodes(await sweep(27))).toEqual([]);
    for (const type of ['charge.dispute.funds_withdrawn', 'charge.dispute.closed', 'charge.dispute.created']) expect(await deliver(bySweep.d, type)).toBe('processed');
    expect(await footprint(bySweep)).toEqual(after);
    // And a sweep after the webhook posts nothing on the other booking either.
    expect(await footprint(byWebhook)).toEqual(after);
    await ledgerIsSound(bySweep.bookingId);
  });

  it('funds taken while the dispute stays open are posted by the sweep, and the outcome later adds only the return', async () => {
    const b = await disputed();
    fake.moveDispute(acc.key, b.d.id, { withdraw: true });
    expect(disputeCodes(await sweep())).toEqual([]);
    expect(await disputeOf(b.disputeId)).toMatchObject({ status: 'open', fundsReinstatedAt: null });
    expect(await chargebacks(b.bookingId)).toBe(1);
    fake.moveDispute(acc.key, b.d.id, { status: 'won', reinstate: true });
    expect(disputeCodes(await sweep(27))).toEqual([]);
    expect((await disputeOf(b.disputeId)).status).toBe('won');
    expect(await chargebacks(b.bookingId)).toBe(2);
    await ledgerIsSound(b.bookingId);
  });

  it('the webhook gets in while the sweep is asking Stripe: only one of them applies it', async () => {
    const b = await disputed();
    fake.moveDispute(acc.key, b.d.id, { status: 'lost', withdraw: true });
    let webhook: string | undefined;
    onPaymentLookup = async () => void (webhook = await deliver(b.d, 'charge.dispute.closed'));
    expect(disputeCodes(await sweep())).toEqual([]);
    expect(webhook).toBe('processed');
    expect((await disputeOf(b.disputeId)).status).toBe('lost');
    expect(await chargebacks(b.bookingId)).toBe(1);
    expect(await t.prisma.task.count({ where: { entityId: b.disputeId, sourceRef: { startsWith: 'payments:dispute_review:' } } })).toBe(0);
    await ledgerIsSound(b.bookingId);
  });
});

describe('a Stripe dispute we never heard of, with an adapter that lists the gateway\'s disputes', () => {
  it.each(OUTCOMES)('$name: the sweep registers it once, and the late webhooks add nothing', async ({ to, status, postings }) => {
    adapters().set('stripe', listing);
    const byWebhook = await paid();
    const bySweep = await paid();
    const first = fake.openDispute(acc.key, byWebhook.session);
    fake.moveDispute(acc.key, first.id, to);
    expect(await deliver(first, 'charge.dispute.closed')).toBe('processed');
    const missed = fake.openDispute(acc.key, bySweep.session);
    fake.moveDispute(acc.key, missed.id, to);

    expect(disputeCodes(await sweep())).toEqual([]);
    const after = await footprint(bySweep);
    expect(after.disputes.map((d) => d.status)).toEqual([status]);
    expect(after.ledger.map((x) => x.idempotencyKey).filter((k) => k.startsWith('chargeback:'))).toEqual(postings);
    expect(after).toEqual(await footprint(byWebhook));
    expect(disputeCodes(await sweep(27))).toEqual([]);
    for (const type of ['charge.dispute.created', 'charge.dispute.closed']) expect(await deliver(missed, type)).toBe('processed');
    expect(await footprint(bySweep)).toEqual(after);
    await ledgerIsSound(bySweep.bookingId);
  });

  it.each([['by our payment\'s id', true], ['by the session\'s reference', false]])('a dispute of a payment another of our gateway accounts holds is not found %s: a task for staff', async (_name, withOurId) => {
    adapters().set('stripe', listing);
    const ours = await paid();
    const other = acc;
    acc = await stripeAccount();
    // Two of our gateway accounts over one Stripe account: the second one sees the very same session, paid and disputed.
    const session = { ...fake.account(other.key).sessions.get(ours.session)! };
    if (!withOurId) Object.assign(session, { metadata: {}, client_reference_id: null });
    fake.account(acc.key).sessions.set(session.id, session);
    fake.account(acc.key).intents.set(session.payment_intent!, fake.account(other.key).intents.get(session.payment_intent!)!);
    const d = fake.openDispute(acc.key, session.id);
    fake.moveDispute(acc.key, d.id, { status: 'lost', withdraw: true });

    for (const hours of [3, 27]) expect(disputeCodes(await sweep(hours))).toEqual(['unknown_gateway_dispute']);
    expect(await openTasks(reconciliationTaskRef('unknown_gateway_dispute', d.id))).toBe(1);
    expect(await t.prisma.dispute.count({ where: { OR: [{ bookingId: ours.bookingId }, { providerDisputeRef: d.id }] } })).toBe(0);
    expect(await chargebacks(ours.bookingId)).toBe(0);
  });
});

describe('a dispute the sweep cannot apply is never dropped in silence', () => {
  /** Nothing changed on the booking, and staff have one open task about it. */
  async function untouched(b: Paid & { disputeId: string }, before: Awaited<ReturnType<typeof footprint>>) {
    expect(await footprint(b)).toEqual(before);
    expect(await openTasks(reconciliationTaskRef('dispute_status_differs', b.disputeId))).toBe(1);
  }

  it.each([
    { name: 'Stripe knows no session of ours for it', arrange: (b: Paid & { d: Dispute }) => void (b.d.payment_intent = `pi_test_${randomBytes(12).toString('hex')}`) },
    {
      name: 'the session is not the one our payment holds, though it carries its id',
      arrange: (b: Paid & { d: Dispute }) => {
        const sessions = fake.account(acc.key).sessions;
        const copy = { ...sessions.get(b.session)!, id: `cs_test_${randomBytes(12).toString('hex')}`, payment_intent: `pi_test_${randomBytes(12).toString('hex')}` };
        sessions.set(copy.id, copy);
        b.d.payment_intent = copy.payment_intent;
      },
    },
  ])('$name', async ({ arrange }) => {
    const b = await disputed();
    fake.moveDispute(acc.key, b.d.id, { status: 'lost', withdraw: true });
    arrange(b);
    const before = await footprint(b);
    for (const hours of [3, 27]) expect(disputeCodes(await sweep(hours))).toEqual(['dispute_status_differs']);
    await untouched(b, before);
  });

  it('it now names another payment of ours: refused, and the other disputes of the run are still applied', async () => {
    const wrong = await disputed();
    const right = await disputed();
    const elsewhere = await paid();
    fake.moveDispute(acc.key, wrong.d.id, { status: 'lost', withdraw: true });
    fake.moveDispute(acc.key, right.d.id, { status: 'lost', withdraw: true });
    wrong.d.payment_intent = fake.account(acc.key).sessions.get(elsewhere.session)!.payment_intent!;
    const before = await footprint(wrong);
    const run = await sweep();
    expect(run.status).not.toBe('failed');
    expect(disputeCodes(run)).toEqual(['dispute_status_differs']);
    await untouched(wrong, before);
    expect(await chargebacks(elsewhere.bookingId)).toBe(0);
    expect((await disputeOf(right.disputeId)).status).toBe('lost');
    expect(await chargebacks(right.bookingId)).toBe(1);
  });

  it('Stripe does not answer for its payment: that one is skipped and tried again the next day', async () => {
    const first = await disputed();
    const second = await disputed();
    for (const b of [first, second]) fake.moveDispute(acc.key, b.d.id, { status: 'lost', withdraw: true });
    const before = await footprint(first);
    onPaymentLookup = async () => refusal(429);
    const run = await sweep();
    expect(['failed', 'matched']).not.toContain(run.status);
    expect(run.errorCode).toBe('gateway_errors');
    expect(await footprint(first)).toEqual(before);
    expect((await disputeOf(second.disputeId)).status).toBe('lost');
    expect(disputeCodes(await sweep(27))).toEqual([]);
    expect((await disputeOf(first.disputeId)).status).toBe('lost');
    expect([await chargebacks(first.bookingId), await chargebacks(second.bookingId)]).toEqual([1, 1]);
  });

  it('credentials Stripe refuses stop the run, with its task and nothing posted', async () => {
    const b = await disputed();
    fake.moveDispute(acc.key, b.d.id, { status: 'lost', withdraw: true });
    const before = await footprint(b);
    onPaymentLookup = async () => refusal(401);
    const run = await sweep();
    expect([run.status, run.errorCode]).toEqual(['failed', 'provider_auth_failed']);
    expect(await footprint(b)).toEqual(before);
    expect(await openTasks(`payments:reconciliation_failed:${acc.id}`)).toBe(1);
  });
});
