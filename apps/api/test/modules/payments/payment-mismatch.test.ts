// Task 22.2, B (plan docs/plans/22.2-stuck-payment-states.md, section 3): the gateway holds another amount or currency
// than ours. The attempt ends; if it ended without money the booking can be charged again, and money really taken is
// recorded and held: the customer is told and not asked to pay again until staff decide.
// Against the simulator and the Stripe adapter with the contract's fake.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentMismatchView } from '@mt/shared';
import { PaymentAttemptSyncService } from '../../../src/modules/payments/core/attempt-sync.service';
import { ClientMoneyService } from '../../../src/modules/payments/core/client-money.service';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { TripResultService } from '../../../src/modules/payments/core/trip-result.service';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { connect, ledgerOf, txError } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { ALL_PAYMENT_PERMISSIONS, PayingCustomer, approvedBooking, cleanPayments, deliver, expireNow, onlyAccount, payingCustomer, paymentsStaff, sendWebhook, sim, eventFor, gatewayEnds } from '../../support/payments';
import { TestGateway, simulatorGateway, stripeGateway } from '../../support/payment-gateways';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof staffClient>>;
let c: PayingCustomer;
beforeAll(async () => {
  t = await makeApp();
  admin = (await paymentsStaff(t)) as typeof admin;
  c = await payingCustomer(t);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const paymentOf = (id: string) => t.prisma.payment.findUniqueOrThrow({ where: { id } });
const bookingStatus = async (id: string) => (await t.prisma.booking.findUniqueOrThrow({ where: { id } })).status;
const refresh = (reference: string) => t.http().post(`/booking-requests/${reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});
const rowOf = (paymentId: string) => t.prisma.paymentMismatch.findUnique({ where: { paymentId } });
const keysOf = async (bookingId: string) => (await ledgerOf(t, bookingId)).map((x) => x.idempotencyKey);
const checkLedger = (bookingId: string) => t.app.get(PaymentLedgerCheckService).check({ bookingIds: [bookingId] });
const syncOf = (id: string, action: 'cancel' | 'expire' | 'cancel_orphan') => t.app.get(PaymentAttemptSyncService).run(id, action);
/** Every task a payment or its booking has, whatever its kind: a mismatch opens one, not several. */
const openTasks = async (a: { bookingId: string; p: { id: string } }) => (await t.prisma.task.findMany({ where: { status: 'open', source: 'system', OR: [{ sourceRef: { contains: a.p.id } }, { entityId: a.bookingId }] } })).map((x) => x.sourceRef);
const jobsOf = async (paymentId: string) => (await t.prisma.$queryRaw<Array<{ action: string }>>`SELECT data->>'action' AS action FROM pgboss.job WHERE name = 'payments.attempts' AND data->>'paymentId' = ${paymentId}`).map((j) => j.action);
const moneyView = async (bookingId: string, who: Client = admin) => (await who.get(`/admin/payments/bookings/${bookingId}/refunds`)).body as { mismatches: PaymentMismatchView[]; refundable: Array<{ paymentId: string; refundableMinor: string; blockedReason: string | null; paymentVersion: number }>; refunds: Array<{ status: string }> };
const refundOf = async (bookingId: string, paymentId: string) => {
  const row = (await moneyView(bookingId)).refundable.find((r) => r.paymentId === paymentId)!;
  return admin.post(`/admin/payments/payments/${paymentId}/refunds`, { paymentVersion: row.paymentVersion, purpose: 'overpayment_return', reason: 'Charged another amount' }).set('Idempotency-Key', randomUUID());
};
const movementsIn = (paymentId: string) => t.prisma.paymentMismatchMovement.findMany({ where: { mismatch: { paymentId } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const movementsOf = async (paymentId: string) => (await movementsIn(paymentId)).map((v) => [v.kind, v.amountMinor]);
const movementKeys = async (paymentId: string) => (await movementsIn(paymentId)).map((v) => `mismatch_movement:${v.id}`);
const accept = (paymentId: string, version: number, who: Client = admin) => who.post(`/admin/payments/payments/${paymentId}/mismatch/accept`, { version });
const returned = (paymentId: string, version: number, ref: string, who: Client = admin) => who.post(`/admin/payments/payments/${paymentId}/mismatch/returned`, { version, providerRefundRef: ref });

for (const [name, make] of [['simulator', simulatorGateway], ['stripe', stripeGateway]] as const) {
  describe(`amount or currency mismatch: ${name} (22.2 B)`, () => {
    let g: TestGateway;
    beforeAll(async () => { g = await make(t); });
    beforeEach(() => onlyAccount(t, g.acc.id).then(() => t.prisma.providerAccount.update({ where: { id: g.acc.id }, data: { status: 'active' } })));
    afterAll(async () => {
      await t.prisma.providerAccount.update({ where: { id: g.acc.id }, data: { status: 'paused' } });
      g.close();
    });

    async function attempt() {
      const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
      expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
      const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
      expect([p.providerAccountId, p.status]).toEqual([g.acc.id, 'requires_action']);
      return { reference, bookingId, p };
    }
    type Attempt = Awaited<ReturnType<typeof attempt>>;

    const sources: Record<string, (a: Attempt) => Promise<void>> = {
      webhook: async (a) => void (await g.notify(a.p.id)),
      return_page: async (a) => void (await refresh(a.reference)),
      sweep: async (a) => {
        await expireNow(a.p.id);
        await syncOf(a.p.id, 'expire');
      },
    };
    /** A payment the gateway collected for another amount, as the gateway's webhook tells it. */
    async function collectedFor(change: (x: bigint) => { amountMinor?: bigint; currency?: string }) {
      const a = await attempt();
      g.reprice(a.p.providerPaymentRef!, change(a.p.amountMinor));
      g.collect(a.p.providerPaymentRef!);
      expect((await g.notify(a.p.id)).outcome).toBe('processed');
      return a;
    }
    const oneMore = (x: bigint) => ({ amountMinor: x + 1n });
    const inNzd = () => ({ currency: 'NZD' });

    for (const [source, run] of Object.entries(sources)) {
      it(`${source}_paid_with_another_amount: recorded for what it is, held outside the plan, one task, and the customer is not asked to pay again until staff decide`, async () => {
        const a = await attempt();
        const due = (await c.plan(a.reference)).body.nextPayable;
        g.reprice(a.p.providerPaymentRef!, oneMore(a.p.amountMinor));
        g.collect(a.p.providerPaymentRef!);
        await run(a);
        const taken = a.p.amountMinor + 1n;
        expect(await paymentOf(a.p.id)).toMatchObject({ status: 'succeeded', amountMinor: taken, liveBookingId: null });
        expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', expectedMinor: a.p.amountMinor, expectedCurrency: 'AUD', reportedMinor: taken, reportedCurrency: 'AUD' });
        expect(await ledgerOf(t, a.bookingId)).toEqual([{ idempotencyKey: `payment:${a.p.id}:succeeded`, kind: 'payment', entries: { clearing: taken, customer_overpayments: -taken } }]);
        expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
        // The plan is as it was, so nothing was applied without anyone knowing, and it is not offered again meanwhile.
        const plan = (await c.plan(a.reference)).body;
        expect([plan.payable, plan.notPayableReason, plan.collectedMinor, plan.nextPayable]).toEqual([false, 'payment_being_checked', '0', due]);
        expect((await refresh(a.reference)).body.moneyOnHold).toBe(true);
        expect(await bookingStatus(a.bookingId)).toBe('approved');
        expect(await checkLedger(a.bookingId)).toEqual([]);
        // Told again by everyone, in any order: nothing is posted twice.
        await g.notify(a.p.id);
        await syncOf(a.p.id, 'expire');
        expect(await keysOf(a.bookingId)).toHaveLength(1);
        expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
        // Given back: charged again, for what the plan says.
        expect((await refundOf(a.bookingId, a.p.id)).status).toBe(201);
        expect((await refresh(a.reference)).body.moneyOnHold).toBe(false);
        expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
        const again = await t.prisma.payment.findFirstOrThrow({ where: { liveBookingId: a.bookingId } });
        expect(again.amountMinor).toBe(a.p.amountMinor);
        g.collect(again.providerPaymentRef!);
        expect((await g.notify(again.id)).outcome).toBe('processed');
        expect(await bookingStatus(a.bookingId)).not.toBe('approved');
        expect(await checkLedger(a.bookingId)).toEqual([]);
      });

      it(`${source}_paid_with_another_currency: the attempt ends, the money is in the ledger in its own currency, one task`, async () => {
        const a = await attempt();
        g.reprice(a.p.providerPaymentRef!, inNzd());
        g.collect(a.p.providerPaymentRef!);
        await run(a);
        expect(await paymentOf(a.p.id)).toMatchObject({ status: 'failed', failureCode: 'currency_mismatch', amountMinor: a.p.amountMinor, currency: 'AUD', liveBookingId: null });
        expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', expectedMinor: a.p.amountMinor, expectedCurrency: 'AUD', reportedMinor: a.p.amountMinor, reportedCurrency: 'NZD' });
        const key = `payment:${a.p.id}:received_other_currency`;
        expect(await ledgerOf(t, a.bookingId)).toEqual([{ idempotencyKey: key, kind: 'payment', entries: { clearing: a.p.amountMinor, customer_overpayments: -a.p.amountMinor } }]);
        expect(new Set((await t.prisma.ledgerEntry.findMany({ where: { bookingId: a.bookingId } })).map((e) => e.currency))).toEqual(new Set(['NZD']));
        expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
        expect((await c.plan(a.reference)).body).toMatchObject({ collectedMinor: '0', payable: false, notPayableReason: 'payment_being_checked' });
        await g.notify(a.p.id);
        expect((await refresh(a.reference)).body.moneyOnHold).toBe(true);
        expect(await keysOf(a.bookingId)).toEqual([key]);
        expect(await checkLedger(a.bookingId)).toEqual([]);
        expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
        expect(await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!))).toBe('processed');
        expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
      });

      it(`${source}_ended_without_money: the attempt closes with nothing in the ledger, and both amounts on record`, async () => {
        const a = await attempt();
        g.reprice(a.p.providerPaymentRef!, oneMore(a.p.amountMinor));
        g.end(a.p.providerPaymentRef!);
        await run(a);
        expect(await paymentOf(a.p.id)).toMatchObject({ status: 'failed', failureCode: 'amount_mismatch', amountMinor: a.p.amountMinor, liveBookingId: null });
        expect(await rowOf(a.p.id)).toMatchObject({ state: 'no_money', expectedMinor: a.p.amountMinor, reportedMinor: a.p.amountMinor + 1n });
        expect(await keysOf(a.bookingId)).toEqual([]);
        expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
        expect((await refresh(a.reference)).body.moneyOnHold).toBe(false);
        expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
      });
    }

    it('still_payable_with_another_amount: cancelled at the gateway first, and only then the booking is free', async () => {
      const a = await attempt();
      g.reprice(a.p.providerPaymentRef!, oneMore(a.p.amountMinor));
      await refresh(a.reference);
      // Not closed yet: the customer could still pay the open one and a new one.
      expect((await paymentOf(a.p.id)).liveBookingId).toBe(a.bookingId);
      expect(await jobsOf(a.p.id)).toEqual(['cancel']);
      expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
      expect(await syncOf(a.p.id, 'cancel')).toBe('applied');
      expect(await paymentOf(a.p.id)).toMatchObject({ status: 'failed', failureCode: 'amount_mismatch', liveBookingId: null });
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'no_money' });
      expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
      expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
    });

    it('collected_while_it_was_being_cancelled: the money wins and is held', async () => {
      const a = await attempt();
      g.reprice(a.p.providerPaymentRef!, oneMore(a.p.amountMinor));
      await refresh(a.reference);
      g.collect(a.p.providerPaymentRef!);
      expect(await syncOf(a.p.id, 'cancel')).toBe('applied');
      expect(await paymentOf(a.p.id)).toMatchObject({ status: 'succeeded', amountMinor: a.p.amountMinor + 1n });
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'held' });
      expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
    });

    it('accepted_by_staff: applied to the plan once, the booking moves on, audited; again it answers the same', async () => {
      const a = await collectedFor(oneMore);
      const [m] = (await moneyView(a.bookingId)).mismatches;
      expect(m).toMatchObject({ paymentId: a.p.id, state: 'held', action: 'accept_or_refund', heldMinor: (a.p.amountMinor + 1n).toString() });
      expect((await accept(a.p.id, m!.version + 1)).body.code).toBe('version_conflict');
      const ok = await accept(a.p.id, m!.version);
      expect([ok.status, ok.body.mismatches[0]]).toEqual([200, expect.objectContaining({ state: 'accepted', action: null, heldMinor: '0' })]);
      expect(await bookingStatus(a.bookingId)).not.toBe('approved');
      expect((await c.plan(a.reference)).body.collectedMinor).toBe((a.p.amountMinor + 1n).toString());
      expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:succeeded`, `payment:${a.p.id}:mismatch_accepted`]);
      expect(await openTasks(a)).toEqual([]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
      const twice = await Promise.all([accept(a.p.id, m!.version), accept(a.p.id, m!.version)]);
      expect(twice.map((r) => r.status)).toEqual([200, 200]);
      expect(await keysOf(a.bookingId)).toHaveLength(2);
      expect(await t.prisma.auditLog.count({ where: { entityId: a.p.id, action: 'payments.mismatch.accepted', actorId: admin.staff.id } })).toBe(1);
    });

    it('refunded_by_staff: the whole of it goes back through the usual refund, once, and the task closes', async () => {
      const a = await collectedFor(oneMore);
      const row = (await moneyView(a.bookingId)).refundable.find((r) => r.paymentId === a.p.id)!;
      expect([row.refundableMinor, row.blockedReason]).toEqual([(a.p.amountMinor + 1n).toString(), null]);
      const res = await refundOf(a.bookingId, a.p.id);
      expect([res.status, res.body.status, res.body.amountMinor]).toEqual([201, 'succeeded', (a.p.amountMinor + 1n).toString()]);
      const refund = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
      expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:succeeded`, `refund:${refund.id}:succeeded`]);
      expect(await openTasks(a)).toEqual([]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
      const after = await moneyView(a.bookingId);
      expect(after.mismatches[0]).toMatchObject({ heldMinor: '0', action: null });
      expect((await accept(a.p.id, after.mismatches[0]!.version)).body.code).toBe('mismatch_being_refunded');
      expect(await bookingStatus(a.bookingId)).toBe('approved');
      expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
    });

    it('other_currency_refunded_at_the_gateway: its event gives the money back in the ledger, once, and closes the task', async () => {
      const a = await collectedFor(inNzd);
      expect((await moneyView(a.bookingId)).mismatches[0]).toMatchObject({ action: 'record_return', heldMinor: a.p.amountMinor.toString(), reportedCurrency: 'NZD' });
      // We hold it, so the reports say so, in its currency.
      expect((await t.app.get(ClientMoneyService).report()).totals.find((x) => x.currency === 'NZD')?.overpaymentsMinor).toBeGreaterThanOrEqual(a.p.amountMinor);
      expect((await t.app.get(TripResultService).report()).reconciliation.filter((r) => r.name === 'customer_money').every((r) => r.matches)).toBe(true);
      const ref = g.dashboardRefund(a.p.providerPaymentRef!);
      expect(await g.notifyRefund(ref)).toBe('processed');
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'returned', returnedRef: ref, resolvedById: null });
      expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:received_other_currency`, ...(await movementKeys(a.p.id))]);
      expect(await movementsOf(a.p.id)).toEqual([['refund', a.p.amountMinor]]);
      expect(await openTasks(a)).toEqual([]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
      expect(await g.notifyRefund(ref)).toBe('processed');
      expect(await keysOf(a.bookingId)).toHaveLength(2);
    });

    it('other_currency_returned_in_parts: each is posted once, the rest stays on hold, and the last one ends it', async () => {
      const a = await collectedFor(inNzd);
      const first = g.dashboardRefund(a.p.providerPaymentRef!, 500n);
      expect(await g.notifyRefund(first)).toBe('processed');
      expect(await g.notifyRefund(first)).toBe('processed');
      const rest = a.p.amountMinor - 500n;
      expect((await moneyView(a.bookingId)).mismatches[0]).toMatchObject({ state: 'held', action: 'record_return', heldMinor: rest.toString() });
      expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
      expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
      // The second one by hand, before its event.
      const second = g.dashboardRefund(a.p.providerPaymentRef!, rest);
      const { version } = (await moneyView(a.bookingId)).mismatches[0]!;
      const ok = await returned(a.p.id, version, second);
      expect([ok.status, ok.body.mismatches[0]]).toEqual([200, expect.objectContaining({ state: 'returned', heldMinor: '0', action: null, returnedRef: second })]);
      expect(await g.notifyRefund(second)).toBe('processed');
      expect(await movementsOf(a.p.id)).toEqual([['refund', 500n], ['refund', rest]]);
      expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:received_other_currency`, ...(await movementKeys(a.p.id))]);
      expect(await openTasks(a)).toEqual([]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
      expect((await t.app.get(TripResultService).report()).reconciliation.filter((x) => x.name === 'customer_money').every((x) => x.matches)).toBe(true);
      expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
    });

    it('other_currency_return_recorded_by_staff: only with a reference the gateway confirms; it can never be accepted', async () => {
      const a = await collectedFor(inNzd);
      const { version } = (await moneyView(a.bookingId)).mismatches[0]!;
      expect((await accept(a.p.id, version)).body.code).toBe('mismatch_other_currency');
      expect((await returned(a.p.id, version, 're_nobody_knows')).body.code).toBe('refund_not_at_gateway');
      // A real refund, of another payment.
      const other = await collectedFor(inNzd);
      expect((await returned(a.p.id, version, g.dashboardRefund(other.p.providerPaymentRef!))).body.code).toBe('refund_not_at_gateway');
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'held' });
      const ref = g.dashboardRefund(a.p.providerPaymentRef!);
      const ok = await returned(a.p.id, version, ref);
      expect([ok.status, ok.body.mismatches[0]]).toEqual([200, expect.objectContaining({ state: 'returned', returnedRef: ref, action: null })]);
      expect((await rowOf(a.p.id))!.resolvedById).toBe(admin.staff.id);
      expect((await returned(a.p.id, version, ref)).status).toBe(200);
      expect(await g.notifyRefund(ref)).toBe('processed');
      expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:received_other_currency`, ...(await movementKeys(a.p.id))]);
      expect(await movementsOf(a.p.id)).toEqual([['refund', a.p.amountMinor]]);
      expect(await checkLedger(a.bookingId)).toEqual([]);
    });
  });
}

describe('amount mismatch: failure paths (22.2 B)', () => {
  let g: TestGateway;
  beforeAll(async () => {
    g = await simulatorGateway(t);
    await onlyAccount(t, g.acc.id);
  });

  async function attempt() {
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    return { reference, bookingId, p: await t.prisma.payment.findFirstOrThrow({ where: { bookingId } }) };
  }
  async function held(more = 1n) {
    const a = await attempt();
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + more });
    g.collect(a.p.providerPaymentRef!);
    expect((await g.notify(a.p.id)).outcome).toBe('processed');
    return a;
  }

  it('an_event_alone_never_closes_an_attempt: the gateway is asked, and no answer leaves the event to be retried', async () => {
    const a = await attempt();
    const w = await eventFor(t, g.acc, a.p.id, { amountMinor: a.p.amountMinor + 5n });
    expect((await sendWebhook(t, g.acc, w)).status).toBe(200);
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: g.acc.id, providerEventId: w.eventId } } });
    sim.failNextRetrieve(g.acc.id);
    await expect(t.app.get(PaymentWebhooksService).process(ev.id)).rejects.toMatchObject({ code: 'provider_unavailable' });
    sim.failNextRetrieve(g.acc.id, 'not_found');
    await expect(t.app.get(PaymentWebhooksService).process(ev.id)).rejects.toMatchObject({ code: 'payment_not_confirmed_by_gateway' });
    expect(await paymentOf(a.p.id)).toMatchObject({ status: 'requires_action', liveBookingId: a.bookingId });
    // The gateway holds the right amount after all: nothing is taken from that event, and the real payment is recorded as ever.
    g.collect(a.p.providerPaymentRef!);
    expect(await t.app.get(PaymentWebhooksService).process(ev.id)).toBe('ignored');
    expect((await paymentOf(a.p.id)).status).toBe('requires_action');
    await refresh(a.reference);
    expect(await paymentOf(a.p.id)).toMatchObject({ status: 'succeeded', amountMinor: a.p.amountMinor });
    expect(await rowOf(a.p.id)).toBeNull();
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('money_after_an_end_without_money: what was really collected is recorded and held, late events included', async () => {
    const a = await attempt();
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + 1n });
    g.end(a.p.providerPaymentRef!);
    const ended = await eventFor(t, g.acc, a.p.id, { status: 'cancelled', amountMinor: a.p.amountMinor + 1n });
    await g.notify(a.p.id);
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor - 3n });
    g.collect(a.p.providerPaymentRef!);
    expect((await g.notify(a.p.id)).outcome).toBe('processed');
    expect(await paymentOf(a.p.id)).toMatchObject({ status: 'succeeded', amountMinor: a.p.amountMinor - 3n });
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', reportedMinor: a.p.amountMinor - 3n });
    expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
    // The old event arrives last: the gateway is asked again, and nothing goes back.
    await sendWebhook(t, g.acc, ended);
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: g.acc.id, providerEventId: ended.eventId } } });
    await t.app.get(PaymentWebhooksService).process(ev.id);
    expect(await paymentOf(a.p.id)).toMatchObject({ status: 'succeeded', amountMinor: a.p.amountMinor - 3n });
    expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:succeeded`]);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('an_older_event_after_staff_decided: it opens no new task', async () => {
    const a = await attempt();
    const older = await eventFor(t, g.acc, a.p.id, { status: 'requires_action' });
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + 1n });
    g.collect(a.p.providerPaymentRef!);
    await g.notify(a.p.id);
    expect((await accept(a.p.id, (await moneyView(a.bookingId)).mismatches[0]!.version)).status).toBe(200);
    expect((await deliver(t, g.acc, older)).outcome).toBe('ignored');
    expect(await openTasks(a)).toEqual([]);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('refund_event_of_a_payment_never_seen_paid: the payment is caught up for its real amount, then its refund', async () => {
    const a = await attempt();
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + 2n });
    g.collect(a.p.providerPaymentRef!);
    expect(await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!))).toBe('processed');
    // Both in one transaction, so at the same time: compared without an order.
    const refund = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
    expect((await keysOf(a.bookingId)).sort()).toEqual([`payment:${a.p.id}:succeeded`, `refund:${refund.id}:succeeded`]);
    expect((await moneyView(a.bookingId)).mismatches[0]).toMatchObject({ state: 'returned', heldMinor: '0', action: null });
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('refund_in_progress_blocks_accepting, and one that fails puts the money on hold again', async () => {
    const a = await held();
    sim.queueRefund(g.acc.id, 'pending');
    expect((await refundOf(a.bookingId, a.p.id)).body.status).toBe('pending');
    const { version } = (await moneyView(a.bookingId)).mismatches[0]!;
    expect((await accept(a.p.id, version)).body.code).toBe('mismatch_being_refunded');
    expect(await checkLedger(a.bookingId)).toEqual([]);
    const refund = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
    sim.settleRefund(g.acc.id, refund.providerRefundRef!, 'failed');
    expect(await g.notifyRefund(refund.providerRefundRef!)).toBe('processed');
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect((await moneyView(a.bookingId)).mismatches[0]).toMatchObject({ action: 'accept_or_refund', heldMinor: (a.p.amountMinor + 1n).toString() });
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('0');
    expect((await accept(a.p.id, version)).status).toBe(200);
  });

  it('a_refund_reversed_by_the_gateway: the money is on hold again, never in the plan, and staff are told', async () => {
    const a = await held();
    expect((await refundOf(a.bookingId, a.p.id)).status).toBe(201);
    expect(await openTasks(a)).toEqual([]);
    const refund = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
    sim.settleRefund(g.acc.id, refund.providerRefundRef!, 'failed');
    expect(await g.notifyRefund(refund.providerRefundRef!)).toBe('processed');
    expect((await t.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('reversed');
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('0');
    expect(await openTasks(a)).toContain(`payments:mismatch:${a.p.id}`);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('booking_cancelled_with_money_on_hold: no penalty is kept from it, it is refunded whole, and it can no longer be accepted', async () => {
    const a = await held();
    const { version: v } = await t.prisma.booking.findUniqueOrThrow({ where: { id: a.bookingId } });
    expect((await staffCancel(admin, a.bookingId, { version: v, reason: 'Changed their mind' })).status).toBe(200);
    expect(await t.prisma.cancellation.findUniqueOrThrow({ where: { bookingId: a.bookingId } })).toMatchObject({ collectedMinor: 0n, refundableMinor: 0n });
    expect(await bookingStatus(a.bookingId)).toBe('cancelled');
    const { mismatches } = await moneyView(a.bookingId);
    expect((await accept(a.p.id, mismatches[0]!.version)).body.code).toBe('booking_not_payable');
    const res = await refundOf(a.bookingId, a.p.id);
    expect([res.status, res.body.amountMinor]).toEqual([201, (a.p.amountMinor + 1n).toString()]);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('ended_here_but_still_open_at_the_gateway_for_another_amount: cancelled there, and the task says how it ended', async () => {
    const a = await attempt();
    // Our attempt ended (the gateway said failed), and its object is open again, for something else.
    expect((await gatewayEnds(t, g.acc, a.p.id, 'failed')).outcome).toBe('processed');
    sim.settle(g.acc.id, a.p.providerPaymentRef!, 'requires_action');
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + 1n });
    expect((await g.notify(a.p.id)).outcome).toBe('ignored');
    expect(await jobsOf(a.p.id)).toContain('cancel_orphan');
    expect(await syncOf(a.p.id, 'cancel_orphan')).toBe('applied');
    expect(sim.find(g.acc.id, { ref: a.p.providerPaymentRef! })!.status).toBe('cancelled');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'no_money', reportedMinor: a.p.amountMinor + 1n });
    const task = await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:mismatch:${a.p.id}` } });
    expect(task.description).toMatch(/^We asked for .* It ended without money/);
    expect(await keysOf(a.bookingId)).toEqual([]);
  });

  it('told_by_two_at_once: the webhook and the customer coming back record it once', async () => {
    const a = await attempt();
    g.reprice(a.p.providerPaymentRef!, { amountMinor: a.p.amountMinor + 1n });
    g.collect(a.p.providerPaymentRef!);
    await Promise.all([g.notify(a.p.id), refresh(a.reference), g.notify(a.p.id), refresh(a.reference)]);
    expect(await keysOf(a.bookingId)).toEqual([`payment:${a.p.id}:succeeded`]);
    expect(await openTasks(a)).toEqual([`payments:mismatch:${a.p.id}`]);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('disputed_by_the_cardholder: the chargeback comes off the money on hold, and it cannot be accepted meanwhile', async () => {
    const a = await held();
    const d = sim.openDispute(g.acc.id, a.p.providerPaymentRef!, { withdrawn: true });
    expect((await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, d.ref))).outcome).toBe('processed');
    expect(await checkLedger(a.bookingId)).toEqual([]);
    const m = (await moneyView(a.bookingId)).mismatches[0]!;
    expect([m.state, m.heldMinor]).toEqual(['charged_back', '0']);
    expect((await accept(a.p.id, m.version)).body.code).toBe('mismatch_being_refunded');
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('0');
  });

  it('permission_and_step_up: both actions need theirs, and nothing changes without them', async () => {
    const a = await held();
    const { version } = (await moneyView(a.bookingId)).mismatches[0]!;
    const without = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_PAYMENT_PERMISSIONS.filter((k) => k !== 'payments.payment.resolveMismatch')]);
    const stale = await staffClient(t, ['payments.payment.resolveMismatch']);
    await t.prisma.session.updateMany({ where: { userId: stale.staff.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
    for (const call of [(who: Client) => accept(a.p.id, version, who), (who: Client) => returned(a.p.id, version, 'sim_ref_1', who)]) {
      expect((await call(without)).status).toBe(403);
      expect((await call(stale)).body.code).toBe('step_up_required');
    }
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held' });
    expect((await accept(randomUUID(), 0)).status).toBe(404);
    expect((await accept((await attempt()).p.id, 0)).body.code).toBe('payment_mismatch_not_found');
  });

  it('the_database_keeps_it_so: an amount changes only with its mismatch, once; a mismatch is not deleted, rewritten or undone', async () => {
    const plain = await attempt();
    const a = await held();
    const app = await connect('app');
    try {
      const collect = (id: string, amount: bigint): [string, unknown[]] => [`UPDATE payments SET status = 'succeeded', "succeededAt" = now(), "liveBookingId" = NULL, version = version + 1, "amountMinor" = $2 WHERE id = $1::uuid`, [id, amount.toString()]];
      expect(await txError(app, [collect(plain.p.id, plain.p.amountMinor + 1n)])).toBe('42501');
      expect(await txError(app, [[`UPDATE payments SET "amountMinor" = "amountMinor" + 1 WHERE id = $1::uuid`, [a.p.id]]])).toBe('42501');
      expect(await txError(app, [[`DELETE FROM payment_mismatches WHERE "paymentId" = $1::uuid`, [a.p.id]]])).toBe('42501');
      expect(await txError(app, [[`UPDATE payment_mismatches SET "reportedMinor" = 1 WHERE "paymentId" = $1::uuid`, [a.p.id]]])).toBe('42501');
      expect(await txError(app, [[`UPDATE payment_mismatches SET state = 'no_money', version = version + 1 WHERE "paymentId" = $1::uuid`, [a.p.id]]])).toBe('23514');
      // Money of the booking's own currency goes back as a refund, never as "returned".
      expect(await txError(app, [[`UPDATE payment_mismatches SET state = 'returned', "returnedRef" = 'x', "resolvedAt" = now(), version = version + 1 WHERE "paymentId" = $1::uuid`, [a.p.id]]])).toBe('23514');
    } finally {
      await app.end();
    }
  });
});
