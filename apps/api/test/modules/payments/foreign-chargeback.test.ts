// Task 25.1 (plan docs/plans/25.1-foreign-currency-chargeback.md): the bank takes money that a gateway collected in another
// currency than the booking's, whatever had happened to it before. Every flow goes through the real API and the simulator;
// the balances are added up from the rows of the ledger, never read from a service.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentMismatchView } from '@mt/shared';
import { DisputeSyncService } from '../../../src/modules/payments/core/dispute-sync.service';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { ReceiptsService } from '../../../src/modules/payments/core/receipts.service';
import { ReconciliationService } from '../../../src/modules/payments/core/reconciliation.service';
import { SettlementsService } from '../../../src/modules/payments/core/settlements.service';
import { TripResultService } from '../../../src/modules/payments/core/trip-result.service';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { oldChargeback } from '../../support/foreign-money';
import { connect } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { TestGateway, simulatorGateway } from '../../support/payment-gateways';
import { PayingCustomer, approvedBooking, cleanPayments, deliver, ensureTerms, onlyAccount, payingCustomer, paymentsStaff, sim } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let g: TestGateway;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
  await ensureTerms(t);
});
beforeEach(async () => {
  g = await simulatorGateway(t);
  await onlyAccount(t, g.acc.id);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const ALL = 100000n;
const PART = 40000n;

interface Paid {
  reference: string;
  bookingId: string;
  p: { id: string; providerPaymentRef: string | null; amountMinor: bigint };
}
type DisputeOptions = Parameters<typeof sim.openDispute>[2];

/** Pays the next item of an approved booking; `to` is what the gateway really collects. Its event is told unless `quiet`. */
async function pay(b: { reference: string; bookingId: string }, to: { amountMinor?: bigint; currency?: string } = {}, quiet = false): Promise<Paid> {
  expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
  const p = await t.prisma.payment.findFirstOrThrow({ where: { liveBookingId: b.bookingId } });
  g.reprice(p.providerPaymentRef!, to);
  g.collect(p.providerPaymentRef!);
  if (!quiet) expect((await g.notify(p.id)).outcome).toBe('processed');
  return { ...b, p };
}
const approved = async () => approvedBooking(t, admin, await pricedWorld(admin), c);
/** NZD 1,000.00 collected where AUD 1,000.00 was asked. */
async function collected(quiet = false): Promise<Paid> {
  const a = await pay(await approved(), { currency: 'NZD' }, quiet);
  expect(a.p.amountMinor).toBe(ALL);
  return a;
}
async function returned(amountMinor = ALL): Promise<Paid & { refundRef: string }> {
  const a = await collected();
  const refundRef = g.dashboardRefund(a.p.providerPaymentRef!, amountMinor);
  expect(await g.notifyRefund(refundRef)).toBe('processed');
  return { ...a, refundRef };
}
const open = (a: Paid, opts: DisputeOptions = {}) => sim.openDispute(g.acc.id, a.p.providerPaymentRef!, { withdrawn: true, ...opts });
const tell = async (d: { ref: string }) => (await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, d.ref))).outcome;
async function charged(a: Paid, opts: DisputeOptions = {}) {
  const d = open(a, opts);
  expect(await tell(d)).toBe('processed');
  return d;
}
async function ends(d: { ref: string }, to: Parameters<typeof sim.moveDispute>[2]) {
  sim.moveDispute(g.acc.id, d.ref, to);
  expect(await tell(d)).toBe('processed');
}
const WON = { status: 'won', fundsReinstated: true } as const;

const rowOf = (a: Paid) => t.prisma.paymentMismatch.findUniqueOrThrow({ where: { paymentId: a.p.id } });
const disputeOf = (d: { ref: string }) => t.prisma.dispute.findFirstOrThrow({ where: { providerDisputeRef: d.ref } });
const movements = async (a: Paid) => (await t.prisma.paymentMismatchMovement.findMany({ where: { mismatch: { paymentId: a.p.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((v) => [v.kind, v.amountMinor]);
const entriesOf = (bookingId: string) => t.prisma.ledgerEntry.findMany({ where: { bookingId }, include: { transaction: true } });

/** What the ledger holds of a booking in one currency, by account, from its rows. Each posting must add up to 0. */
async function books(a: { bookingId: string }, currency = 'NZD') {
  const out = { clearing: 0n, overpayments: 0n, receivable: 0n, funds: 0n };
  const perPosting = new Map<string, bigint>();
  for (const e of await entriesOf(a.bookingId)) {
    const key = `${e.transactionId}:${e.currency}`;
    perPosting.set(key, (perPosting.get(key) ?? 0n) + e.amountMinor);
    if (e.currency !== currency) continue;
    const account = e.accountCode.startsWith('provider_clearing:') ? 'clearing' : (e.accountCode.replace('customer_', '') as keyof typeof out);
    out[account] += e.amountMinor;
  }
  expect([...perPosting.values()].every((v) => v === 0n)).toBe(true);
  return out;
}
const owes = (amountMinor: bigint) => ({ clearing: -amountMinor, overpayments: 0n, receivable: amountMinor, funds: 0n });
const holds = (amountMinor: bigint) => ({ clearing: amountMinor, overpayments: -amountMinor, receivable: 0n, funds: 0n });

const openTasks = async (a: Paid) => {
  const disputes = await t.prisma.dispute.findMany({ where: { bookingId: a.bookingId }, select: { id: true } });
  const rows = await t.prisma.task.findMany({ where: { entityId: { in: [a.p.id, a.bookingId, ...disputes.map((d) => d.id)] }, status: 'open' } });
  return rows.map((x) => x.sourceRef!.split(':')[1]!).sort();
};
const taskText = async (sourceRef: string) => (await t.prisma.task.findFirst({ where: { sourceRef, status: 'open' } }))?.description ?? null;
const closeReview = (bookingId: string) => t.prisma.task.updateMany({ where: { sourceRef: `payments:coverage_lost:${bookingId}`, status: 'open' }, data: { status: 'done' } });
const checkLedger = (bookingId: string) => t.app.get(PaymentLedgerCheckService).check({ bookingIds: [bookingId] });
const clearingDiffers = async () => (await t.app.get(PaymentLedgerCheckService).check()).filter((f) => f.kind === 'clearing' && f.entityId === g.acc.id);
const sumsUp = async () => (await t.app.get(TripResultService).report()).reconciliation.filter((r) => r.name === 'customer_money').every((r) => r.matches);
async function sound(a: Paid) {
  expect(await checkLedger(a.bookingId)).toEqual([]);
  expect(await clearingDiffers()).toEqual([]);
  expect(await sumsUp()).toBe(true);
}
const panel = async (a: Paid) => (await admin.get(`/admin/payments/bookings/${a.bookingId}/refunds`)).body as { mismatches: PaymentMismatchView[]; disputes: Array<{ id: string; currency: string; amountMinor: string; evidenceDueBy: string | null; version: number }> };
const reconcile = async () => (await t.app.get(ReconciliationService).runAccount(g.acc.id, { now: new Date(Date.now() + 2 * 3_600_000) }))!;
const blocked = async (a: Paid) => {
  expect((await c.plan(a.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_payment_under_review' });
  expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('booking_payment_under_review');
};
/** Everything the gateway said is said again, by both ways in: no posting, no task, no change. */
async function againChangesNothing(a: Paid, ...ds: Array<ReturnType<typeof open>>) {
  const picture = async () => [(await entriesOf(a.bookingId)).length, await rowOf(a), await t.prisma.dispute.findMany({ where: { bookingId: a.bookingId }, orderBy: { id: 'asc' } }), await openTasks(a), await t.prisma.task.count({ where: { entityId: { in: [a.p.id, a.bookingId] } } })];
  const before = await picture();
  for (const d of ds) {
    expect(await tell(d)).toBe('processed');
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('skipped');
  }
  expect(await picture()).toEqual(before);
}

describe('the bank takes money collected in another currency (25.1)', () => {
  const cases = [
    { name: 'all of it, after it was returned in full', back: ALL, taken: ALL, after: owes(ALL), owed: '100000' },
    { name: '400.00 of it, after it was returned in full', back: ALL, taken: PART, after: owes(PART), owed: '40000' },
    { name: '400.00 with 300.00 still on hold', back: 70000n, taken: PART, after: owes(10000n), owed: '10000' },
    { name: 'all of it, still on hold', back: 0n, taken: ALL, after: owes(0n), owed: '0' },
  ];
  for (const { name, back, taken, after, owed } of cases) {
    it(`charged_back: ${name}: a dispute to answer, one balanced posting, and the booking waits for staff`, async () => {
      const a = back > 0n ? await returned(back) : await collected();
      const before = await books(a);
      const d = await charged(a, { amountMinor: taken });

      const row = await disputeOf(d);
      expect(row).toMatchObject({ paymentId: a.p.id, bookingId: a.bookingId, providerAccountId: g.acc.id, status: 'open', amountMinor: taken, currency: 'NZD', reasonCode: 'fraudulent', evidenceDueBy: d.evidenceDueBy });
      expect([row.fundsWithdrawnAt !== null, row.fundsReinstatedAt]).toEqual([true, null]);
      expect(await rowOf(a)).toMatchObject({ state: 'charged_back', returnedRef: null });
      expect(await movements(a)).toEqual([...(back > 0n ? [['refund', back]] : []), ['chargeback', taken]]);

      const now = await books(a);
      expect(now).toEqual(after);
      expect(now.clearing - before.clearing).toBe(-taken);
      // One posting, which names both the payment and the dispute.
      const posted = await t.prisma.ledgerTransaction.findMany({ where: { bookingId: a.bookingId, disputeId: { not: null } } });
      expect(posted.map((x) => [x.kind, x.paymentId, x.disputeId])).toEqual([['chargeback', a.p.id, row.id]]);
      // Nothing of it reaches the booking's own currency.
      expect(await books(a, 'AUD')).toEqual({ clearing: 0n, overpayments: 0n, receivable: 0n, funds: 0n });

      await blocked(a);
      expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute']);
      const text = (await taskText(`payments:dispute:${row.id}`))!;
      for (const words of ['A$1,000.00', 'NZD 1,000.00', taken === ALL ? 'NZD 1,000.00' : 'NZD 400.00', 'evidence']) expect(text).toContain(words);
      if (owed !== '0') expect(text).toContain('our own money');
      expect((await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:dispute:${row.id}` } })).dueAt!.getTime()).toBe(d.evidenceDueBy!.getTime() - 2 * 86_400_000);
      const view = await panel(a);
      expect(view.disputes).toEqual([expect.objectContaining({ id: row.id, currency: 'NZD', amountMinor: taken.toString(), evidenceDueBy: d.evidenceDueBy!.toISOString() })]);
      expect(view.mismatches[0]).toMatchObject({ state: 'charged_back', heldMinor: '0', owedMinor: owed, action: null });
      await sound(a);
      await againChangesNothing(a, d);
    });
  }

  it('part_of_it_with_the_rest_on_hold: the rest stays on hold with its task, which says to wait for the dispute', async () => {
    const a = await collected();
    await charged(a, { amountMinor: PART });
    expect((await rowOf(a)).state).toBe('held');
    expect(await books(a)).toEqual(holds(60000n));
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute', 'mismatch']);
    expect(await taskText(`payments:mismatch:${a.p.id}`)).toContain('while the dispute is open');
    expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
    await sound(a);
  });

  it('nothing_taken_yet_and_then_taken: the deadline is known from the first notice, and the money is posted once when it goes', async () => {
    const a = await returned();
    const d = await charged(a, { withdrawn: false });
    expect(await disputeOf(d)).toMatchObject({ status: 'open', fundsWithdrawnAt: null, evidenceDueBy: d.evidenceDueBy });
    expect(await rowOf(a)).toMatchObject({ state: 'returned', returnedRef: a.refundRef });
    expect(await books(a)).toEqual(owes(0n));
    expect(await openTasks(a)).toEqual(['dispute']);
    await blocked(a);
    await ends(d, { fundsWithdrawn: true });
    expect(await books(a)).toEqual(owes(ALL));
    expect((await rowOf(a)).state).toBe('charged_back');
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute']);
    await sound(a);
    await againChangesNothing(a, d);
  });
});

describe('how the dispute ends (25.1)', () => {
  for (const taken of [ALL, PART]) {
    it(`won: ${taken} comes back once, as a reversal of what was posted, and the row is returned again with its refund`, async () => {
      const a = await returned();
      const d = await charged(a, { amountMinor: taken });
      await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = clock_timestamp() + interval '1 hour' WHERE id = $1::uuid`, a.bookingId);
      const until = (await t.prisma.booking.findUniqueOrThrow({ where: { id: a.bookingId } })).approvalExpiresAt;
      await ends(d, WON);
      expect(await rowOf(a)).toMatchObject({ state: 'returned', returnedRef: a.refundRef });
      expect(await books(a)).toEqual(owes(0n));
      const [out, back] = await t.prisma.ledgerTransaction.findMany({ where: { disputeId: { not: null }, bookingId: a.bookingId }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
      expect([back!.kind, back!.reversesTransactionId]).toEqual(['reversal', out!.id]);
      expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_outcome']);
      // As in the booking's currency: winning it does not start the time to pay again.
      expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: a.bookingId } })).approvalExpiresAt).toEqual(until);
      await sound(a);
      await againChangesNothing(a, d);
    });
  }

  it('lost: nothing more is posted; the task says what is owed, and nothing can be charged until a person closes the review', async () => {
    const a = await returned();
    const d = await charged(a, { amountMinor: PART });
    await ends(d, { status: 'lost' });
    expect(await books(a)).toEqual(owes(PART));
    expect((await rowOf(a)).state).toBe('charged_back');
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_outcome']);
    const text = (await taskText(`payments:dispute_outcome:${(await disputeOf(d)).id}`))!;
    expect(text).toContain('owes NZD 400.00');
    expect(text).toContain('in AUD');
    await blocked(a);
    await againChangesNothing(a, d);
    // The owner decides it case by case: closing the review is that decision, and the debt stays on record.
    await closeReview(a.bookingId);
    expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
    expect(await books(a)).toEqual(owes(PART));
  });

  it('lost_after_the_review_was_closed: a debt never lets the booking be charged by itself; a person has to close the review again', async () => {
    const a = await returned();
    const d = await charged(a);
    // Closed while the bank was still deciding: the open dispute was what stopped payments.
    await closeReview(a.bookingId);
    await blocked(a);
    await ends(d, { status: 'lost' });
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_outcome']);
    await blocked(a);
    // That person's decision stands: hearing it all again does not undo it.
    await closeReview(a.bookingId);
    await againChangesNothing(a, d);
    expect((await c.plan(a.reference)).body.payable).toBe(true);
  });

  it('lost_before_the_money_is_reported: nothing reopens by itself, the task does not say that nothing is owed, and the money is posted when it is told', async () => {
    const a = await returned();
    const d = await charged(a, { withdrawn: false });
    await blocked(a);
    await ends(d, { status: 'lost' });
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_outcome']);
    await blocked(a);
    const ref = `payments:dispute_outcome:${(await disputeOf(d)).id}`;
    expect(await taskText(ref)).toContain('The withdrawal of NZD 1,000.00 is not recorded yet');
    for (const words of ['Nothing is owed', 'The money it took is recorded']) expect(await taskText(ref)).not.toContain(words);
    await againChangesNothing(a, d);
    await ends(d, { fundsWithdrawn: true });
    expect(await books(a)).toEqual(owes(ALL));
    expect(await taskText(ref)).toContain('owes NZD 1,000.00');
    expect(await taskText(ref)).not.toContain('not recorded yet');
    await blocked(a);
    await sound(a);
  });

  it('money_that_moves_after_the_end: the reconciliation leaves the same as the notice, for what is taken and for what comes back', async () => {
    const picture = async (a: Paid) => [await books(a), (await rowOf(a)).state, await movements(a), await openTasks(a)];
    const finalDiffers = async (d: { ref: string }) => {
      const id = (await disputeOf(d)).id;
      return (await reconcile()).differences.filter((x) => x.entityId === id).map((x) => x.code);
    };
    for (const [first, last] of [[{ status: 'won' }, { fundsReinstated: true }], [{ status: 'lost' }, { fundsWithdrawn: true }]] as const) {
      const ended = async () => {
        const a = await returned();
        const d = await charged(a, { withdrawn: first.status === 'won' });
        await ends(d, first);
        sim.moveDispute(g.acc.id, d.ref, last);
        return { a, d };
      };
      const told = await ended();
      expect(await tell(told.d)).toBe('processed');
      const swept = await ended();
      expect(await finalDiffers(swept.d)).toEqual([]);
      expect(await picture(swept.a)).toEqual(await picture(told.a));
      expect(await books(swept.a)).toEqual(owes(first.status === 'won' ? 0n : ALL));
      expect(await finalDiffers(swept.d)).toEqual([]);
      await sound(swept.a);
      await againChangesNothing(swept.a, swept.d);
    }
  });

  it('room_made_after_the_end: a lost dispute that was over the cap is posted once the other gives its part back', async () => {
    const a = await returned();
    const one = await charged(a, { amountMinor: 70000n });
    const two = await charged(a, { amountMinor: PART });
    await ends(two, { status: 'lost' });
    expect(await books(a)).toEqual(owes(70000n));
    const id = (await disputeOf(two)).id;
    const differs = async () => (await reconcile()).differences.filter((x) => x.entityId === id).map((x) => x.code);
    expect(await differs()).toEqual(['dispute_funds_differ']);
    await ends(one, WON);
    expect(await differs()).toEqual([]);
    expect(await books(a)).toEqual(owes(PART));
    await blocked(a);
    await sound(a);
  });

  it('closed, and heard of once it was won: the row and the ledger say the same as the gateway', async () => {
    const a = await returned();
    const d = await charged(a, { status: 'won', amountMinor: PART });
    expect(await books(a)).toEqual(owes(PART));
    await ends(d, { fundsReinstated: true });
    expect(await books(a)).toEqual(owes(0n));
    expect((await rowOf(a)).state).toBe('returned');
    const b = await returned();
    const e = open(b, { status: 'won' });
    sim.moveDispute(g.acc.id, e.ref, { fundsReinstated: true });
    expect(await tell(e)).toBe('processed');
    expect(await movements(b)).toEqual(expect.arrayContaining([['refund', ALL], ['chargeback', ALL], ['chargeback_reversed', ALL]]));
    expect(await books(b)).toEqual(owes(0n));
    expect(await rowOf(b)).toMatchObject({ state: 'returned', returnedRef: b.refundRef });
    const closed = await returned();
    await ends(await charged(closed, { withdrawn: false }), { status: 'closed' });
    expect(await books(closed)).toEqual(owes(0n));
    expect(await openTasks(closed)).toEqual(['dispute_outcome']);
    for (const x of [a, b, closed]) await sound(x);
  });

  it('two_disputes_with_two_ends: one won and one lost, each posted once', async () => {
    const a = await returned();
    const [one, two] = [await charged(a, { amountMinor: PART }), await charged(a, { amountMinor: ALL - PART })];
    expect(await books(a)).toEqual(owes(ALL));
    await ends(one, WON);
    expect((await rowOf(a)).state).toBe('charged_back');
    await ends(two, { status: 'lost' });
    expect(await books(a)).toEqual(owes(ALL - PART));
    await sound(a);
    await againChangesNothing(a, one, two);
  });

  it('evidence: the package has the payment the gateway collected and its refund, and staff mark it as submitted', async () => {
    const a = await returned();
    const d = await charged(a);
    const row = await disputeOf(d);
    const pack = JSON.parse((await admin.get(`/admin/payments/disputes/${row.id}/evidence`)).text) as { collectedInOtherCurrency: unknown[]; summary: string[]; dispute: unknown };
    expect(pack.dispute).toMatchObject({ gatewayReference: d.ref, amountMinor: '100000', currency: 'NZD' });
    expect(pack.collectedInOtherCurrency).toEqual([expect.objectContaining({
      providerPaymentRef: a.p.providerPaymentRef, askedMinor: '100000', askedCurrency: 'AUD', collectedMinor: '100000', collectedCurrency: 'NZD', disputed: true,
      movements: [expect.objectContaining({ kind: 'refund', amountMinor: '100000', reference: a.refundRef }), expect.objectContaining({ kind: 'chargeback', reference: d.ref })],
    })]);
    expect(pack.summary.join(' ')).toContain(a.refundRef);
    const marked = await admin.post(`/admin/payments/disputes/${row.id}/evidence-submitted`, { version: row.version });
    expect([marked.status, marked.body.status]).toEqual([200, 'evidence_submitted']);
    await blocked(a);
    await ends(d, WON);
    expect(await books(a)).toEqual(owes(0n));
  });
});

describe('in any order, and more than once (25.1)', () => {
  it('chargeback_before_the_refund_is_told: the refund is recorded all the same, and the dispute\'s task says so', async () => {
    const a = await collected();
    const ref = g.dashboardRefund(a.p.providerPaymentRef!);
    const d = await charged(a);
    expect(await books(a)).toEqual(owes(0n));
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await movements(a)).toEqual([['chargeback', ALL], ['refund', ALL]]);
    expect(await books(a)).toEqual(owes(ALL));
    expect((await rowOf(a)).state).toBe('charged_back');
    expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute']);
    expect(await taskText(`payments:dispute:${(await disputeOf(d)).id}`)).toContain('owes NZD 1,000.00');
    await ends(d, WON);
    expect(await rowOf(a)).toMatchObject({ state: 'returned', returnedRef: ref });
    expect(await books(a)).toEqual(owes(0n));
    await sound(a);
  });

  it('refund_told_after_the_dispute_ended: the booking is under review again and staff have a task about the debt', async () => {
    const a = await collected();
    const ref = g.dashboardRefund(a.p.providerPaymentRef!);
    const d = await charged(a);
    await ends(d, { status: 'lost' });
    await closeReview(a.bookingId);
    await t.prisma.task.updateMany({ where: { sourceRef: { startsWith: 'payments:dispute_outcome:' }, status: 'open' }, data: { status: 'done' } });
    expect(await openTasks(a)).toEqual([]);
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await books(a)).toEqual(owes(ALL));
    expect(await openTasks(a)).toEqual(['coverage_lost', 'refund_over_cap']);
    await blocked(a);
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await openTasks(a)).toEqual(['coverage_lost', 'refund_over_cap']);
    await sound(a);
  });

  it('refund_that_fails_after_the_chargeback: what is owed goes down and the row does not move', async () => {
    const a = await returned();
    await charged(a, { amountMinor: ALL });
    const before = await rowOf(a);
    sim.settleRefund(g.acc.id, a.refundRef, 'failed');
    expect(await g.notifyRefund(a.refundRef)).toBe('processed');
    expect(await books(a)).toEqual(owes(0n));
    expect(await rowOf(a)).toEqual(before);
    await sound(a);
    const b = await returned();
    await charged(b, { amountMinor: PART });
    sim.settleRefund(g.acc.id, b.refundRef, 'failed');
    expect(await g.notifyRefund(b.refundRef)).toBe('processed');
    expect(await books(b)).toEqual(holds(ALL - PART));
    expect((await rowOf(b)).state).toBe('held');
    await sound(b);
  });

  it('a_refund_that_failed_is_no_evidence: no task goes on saying that it was made, or that the customer owes it', async () => {
    const fails = async (a: Paid & { refundRef: string }) => {
      sim.settleRefund(g.acc.id, a.refundRef, 'failed');
      for (let i = 0; i < 2; i++) expect(await g.notifyRefund(a.refundRef)).toBe('processed');
      expect(await books(a)).toEqual(owes(0n));
    };
    const noDebt = (text: string | null) => {
      expect(text).toContain('did not go through');
      expect(text).toContain('Nothing is owed in NZD');
      for (const words of ['best answer', 'our own money', 'owes NZD', 'already been given back']) expect(text).not.toContain(words);
    };
    // While the bank is still deciding.
    const open = await returned();
    const d = await charged(open);
    expect(await taskText(`payments:dispute:${(await disputeOf(d)).id}`)).toContain('best answer');
    await fails(open);
    noDebt(await taskText(`payments:dispute:${(await disputeOf(d)).id}`));
    expect(await taskText(`payments:dispute:${(await disputeOf(d)).id}`)).toContain('Download the evidence package');
    expect(await openTasks(open)).toEqual(['coverage_lost', 'dispute']);
    // Once it was lost.
    const lost = await returned();
    const e = await charged(lost);
    await ends(e, { status: 'lost' });
    await fails(lost);
    noDebt(await taskText(`payments:dispute_outcome:${(await disputeOf(e)).id}`));
    // With a task of its own, and with none left open.
    const late = await collected();
    const refundRef = g.dashboardRefund(late.p.providerPaymentRef!);
    const f = await charged(late);
    await ends(f, { status: 'lost' });
    await t.prisma.task.updateMany({ where: { sourceRef: { startsWith: 'payments:dispute_outcome:' }, status: 'open' }, data: { status: 'done' } });
    expect(await g.notifyRefund(refundRef)).toBe('processed');
    const own = await t.prisma.task.findFirstOrThrow({ where: { entityId: late.p.id, sourceRef: { startsWith: 'payments:refund_over_cap:' }, status: 'open' } });
    expect(own.description).toContain('owes NZD 1,000.00');
    await fails({ ...late, refundRef });
    noDebt(await taskText(own.sourceRef!));
    const quiet = await returned();
    await ends(await charged(quiet), { status: 'lost' });
    await t.prisma.task.updateMany({ where: { sourceRef: { startsWith: 'payments:dispute_outcome:' }, status: 'open' }, data: { status: 'done' } });
    await fails(quiet);
    expect(await openTasks(quiet)).toEqual(['coverage_lost', 'refund_undone']);
    noDebt((await t.prisma.task.findFirstOrThrow({ where: { entityId: quiet.p.id, sourceRef: { startsWith: 'payments:refund_undone:' } } })).description);
  });

  it('chargeback_before_the_payment_is_told: the payment is caught up first, then its dispute', async () => {
    const a = await collected(true);
    const d = await charged(a);
    expect(await movements(a)).toEqual([['chargeback', ALL]]);
    expect(await books(a)).toEqual(owes(0n));
    expect((await g.notify(a.p.id)).outcome).toBe('processed');
    expect(await books(a)).toEqual(owes(0n));
    await sound(a);
    await againChangesNothing(a, d);
  });

  it('told_by_everyone_at_once: two webhooks and the reconciliation post it once', async () => {
    const a = await returned();
    const d = open(a);
    const out = await Promise.all([tell(d), tell(d), t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')]);
    expect(out.slice(0, 2)).toEqual(['processed', 'processed']);
    expect(['applied', 'skipped']).toContain(out[2]);
    expect(await movements(a)).toEqual([['refund', ALL], ['chargeback', ALL]]);
    expect(await t.prisma.dispute.count({ where: { bookingId: a.bookingId } })).toBe(1);
    expect(await books(a)).toEqual(owes(ALL));
    await sound(a);
  });

  it('found_by_the_daily_reconciliation: no webhook ever came, for the chargeback or for its end', async () => {
    const a = await returned();
    const d = open(a);
    const mine = async () => (await reconcile()).differences.filter((x) => [d.ref, a.p.id, a.refundRef].includes(x.entityId) || x.entityType === 'Dispute');
    expect(await mine()).toEqual([]);
    expect(await disputeOf(d)).toMatchObject({ status: 'open', currency: 'NZD', evidenceDueBy: d.evidenceDueBy });
    expect(await books(a)).toEqual(owes(ALL));
    sim.moveDispute(g.acc.id, d.ref, WON);
    expect(await mine()).toEqual([]);
    expect(await disputeOf(d)).toMatchObject({ status: 'won' });
    expect(await books(a)).toEqual(owes(0n));
    expect(await mine()).toEqual([]);
    expect(await movements(a)).toHaveLength(3);
    await sound(a);
  });
});

describe('what cannot be recorded is still refused (25.1)', () => {
  const refused = (a: Paid) => t.prisma.task.count({ where: { entityId: a.p.id, sourceRef: { startsWith: 'payments:dispute_refused:' }, status: 'open' } });

  it('more_than_was_collected: one dispute for more is refused with its task; two that add up to more post the first only', async () => {
    const a = await returned();
    const d = open(a, { amountMinor: ALL + 1n });
    expect(await tell(d)).toBe('ignored');
    expect([await refused(a), await t.prisma.dispute.count({ where: { bookingId: a.bookingId } }), await books(a)]).toEqual([1, 0, owes(0n)]);

    const b = await returned();
    await charged(b, { amountMinor: 70000n });
    const over = await charged(b, { amountMinor: PART });
    expect(await disputeOf(over)).toMatchObject({ amountMinor: PART, fundsWithdrawnAt: null });
    expect(await books(b)).toEqual(owes(70000n));
    expect(await openTasks(b)).toEqual(['chargeback_over_payment', 'coverage_lost', 'dispute', 'dispute']);
    await sound(b);
  });

  for (const [name, amount] of [['for more than was collected', { amountMinor: ALL + 1n, currency: 'NZD' }], ['told in the booking\'s currency', { amountMinor: 92000n, currency: 'AUD' }]] as const) {
    for (const way of ['notice', 'reconciliation'] as const) {
      it(`refused_and_still_not_payable: ${name}, by the ${way}: the bank may have the money, so a person decides first`, async () => {
        const a = await returned();
        const d = open(a, { amountMinor: amount.amountMinor });
        sim.moveDispute(g.acc.id, d.ref, { currency: amount.currency });
        const hear = async () => (way === 'notice' ? void expect(await tell(d)).toBe('ignored') : void expect((await reconcile()).differences.filter((x) => x.entityId === d.ref).map((x) => x.code)).toEqual(['unknown_gateway_dispute']));
        await hear();
        expect([await books(a), await t.prisma.dispute.count({ where: { bookingId: a.bookingId } })]).toEqual([owes(0n), 0]);
        expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_refused']);
        await blocked(a);
        await hear();
        expect(await openTasks(a)).toEqual(['coverage_lost', 'dispute_refused']);
        // Closing the review is that person's decision, and hearing the same again does not undo it. Something new does.
        await closeReview(a.bookingId);
        await hear();
        expect((await c.plan(a.reference)).body.payable).toBe(true);
        sim.moveDispute(g.acc.id, d.ref, { status: 'lost' });
        await hear();
        await blocked(a);
      });
    }
  }

  it('another_currency_or_another_amount: a dispute in neither what was collected, or one whose amount changed, posts nothing', async () => {
    const a = await returned();
    const d = open(a);
    (d as { amount: { currency: string } }).amount.currency = 'AUD';
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('dispute_currency_mismatch');
    expect(await t.prisma.dispute.count({ where: { bookingId: a.bookingId } })).toBe(0);
    const known = await charged(a, { amountMinor: PART });
    const changed = { ...known, status: 'lost' as const, amount: { amountMinor: PART + 1n, currency: 'NZD' } };
    const { id, version } = await disputeOf(known);
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, changed, 'sweep:test', { id, version })).toBe('dispute_amount_changed');
    expect(await books(a)).toEqual(owes(PART));
  });
});

describe('a chargeback posted before disputes were recorded for it (25.1)', () => {
  it('its_next_notice: the dispute is registered and nothing is posted twice; won, it comes back once', async () => {
    const a = await collected();
    const d = open(a);
    await oldChargeback(a.p.id, d.ref, ALL);
    expect(await books(a)).toEqual(owes(0n));
    expect(await tell(d)).toBe('processed');
    expect(await disputeOf(d)).toMatchObject({ currency: 'NZD', amountMinor: ALL, evidenceDueBy: d.evidenceDueBy });
    expect((await disputeOf(d)).fundsWithdrawnAt).not.toBeNull();
    expect(await movements(a)).toEqual([['chargeback', ALL]]);
    expect(await books(a)).toEqual(owes(0n));
    // A review that staff had already closed is not opened again for the same money; the open dispute still stops payments.
    expect(await openTasks(a)).toEqual(['dispute']);
    await sound(a);
    await ends(d, WON);
    expect(await books(a)).toEqual(holds(ALL));
    expect((await rowOf(a)).state).toBe('held');
    await sound(a);
  });

  it('a_new_dispute_on_top: both count towards what was collected, so the second posts nothing and staff are told', async () => {
    const a = await collected();
    await oldChargeback(a.p.id, open(a).ref, ALL);
    const d = await charged(a, { amountMinor: PART });
    expect(await disputeOf(d)).toMatchObject({ fundsWithdrawnAt: null });
    expect(await movements(a)).toEqual([['chargeback', ALL]]);
    expect(await openTasks(a)).toEqual(['chargeback_over_payment', 'dispute']);
    await sound(a);
  });
});

describe('a booking with money in both currencies (25.1)', () => {
  /** The deposit paid in AUD, as asked; the balance collected in NZD, returned, and taken again by the bank. */
  async function both(collectedMinor?: bigint) {
    const b = await approved();
    await pay(b);
    const a = await pay(b, { currency: 'NZD', amountMinor: collectedMinor });
    const amount = collectedMinor ?? a.p.amountMinor;
    expect(await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!))).toBe('processed');
    const before = (await admin.get(`/admin/payments/bookings/${a.bookingId}`)).body as { coverage: { collectedMinor: string } };
    const d = await charged(a);
    return { a, d, amount, before };
  }

  it('the_plan_and_the_ledger: what was paid in AUD still counts, whole', async () => {
    const { a, amount, before } = await both();
    expect(before.coverage.collectedMinor).toBe('100000');
    expect(((await admin.get(`/admin/payments/bookings/${a.bookingId}`)).body as typeof before).coverage).toEqual(before.coverage);
    expect(await books(a, 'AUD')).toEqual({ clearing: ALL, overpayments: 0n, receivable: 0n, funds: -ALL });
    expect(await books(a)).toEqual(owes(amount));
    await sound(a);
    await t.app.get(ReceiptsService).sweep({ bookingIds: [a.bookingId] });
    // The deposit has its receipt; the money in another currency has none, and nothing is waiting for one.
    expect([await t.prisma.receipt.count({ where: { bookingId: a.bookingId } }), await t.prisma.receiptNote.count({ where: { bookingId: a.bookingId } }), await t.app.get(ReceiptsService).missingKeys({ bookingIds: [a.bookingId] })]).toEqual([1, 0, []]);
  });

  it('cancelled: the money in another currency is in no figure of the cancellation', async () => {
    const quote = async (id: string) => (await admin.get(`/admin/bookings/${id}/cancellation-quote`)).body as Record<string, unknown>;
    const plain = await approved();
    await pay(plain);
    const { a, d } = await both();
    const money = (q: Record<string, unknown>) => ['heldMinor', 'disputedMinor', 'penaltyMinor', 'refundableMinor'].map((k) => q[k]);
    expect(money(await quote(a.bookingId))).toEqual(money(await quote(plain.bookingId)));
    await ends(d, { status: 'lost' });
    expect(money(await quote(a.bookingId))).toEqual(money(await quote(plain.bookingId)));
    const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: a.bookingId } });
    expect((await staffCancel(admin, a.bookingId, { version: b.version, reason: 'Changed their mind' })).status).toBe(200);
    expect(await books(a)).toMatchObject({ overpayments: 0n });
    await sound(a);
  });

  it('erasure: an open dispute prevents it, and what we owe in AUD still does once the dispute ended', async () => {
    // A customer with this booking only: every other one of theirs would count too.
    c = await payingCustomer(t);
    // More NZD than we hold in AUD: taken from it, nothing would seem to be held.
    const { a, d } = await both(900000n);
    const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: a.bookingId } });
    expect((await staffCancel(admin, a.bookingId, { version: b.version, reason: 'Changed their mind', operatorCancelled: true })).status).toBe(200);
    const owner = await connect('owner');
    const app = await connect('app');
    const why = async () => {
      const ask = async (db: typeof owner) => (await db.query('SELECT public.privacy_active_trip_reason($1::uuid) AS r', [b.customerId])).rows[0].r as string | null;
      const asApp = await ask(app);
      await owner.query('SET ROLE mt_privacy');
      try {
        expect(await ask(owner)).toBe(asApp);
      } finally {
        await owner.query('RESET ROLE');
      }
      return asApp;
    };
    try {
      expect(await why()).toBe('open_dispute');
      await ends(d, { status: 'lost' });
      expect(await why()).toBe('refund_may_be_due');
    } finally {
      await owner.end();
      await app.end();
    }
  });
});

describe('a payout line of a dispute in another currency (25.1)', () => {
  it('stays_unmatched: as the payment itself does, so none of its fee is posted in the booking\'s currency', async () => {
    const a = await returned();
    const d = await charged(a);
    const day = new Date().toISOString().slice(0, 10);
    const payout = { ref: `sim_po_${randomUUID().slice(0, 12)}`, payoutDate: day, currency: 'NZD', grossMinor: -ALL, feesMinor: 2500n, netMinor: -ALL - 2500n, lines: [{ ref: `sim_line_${randomUUID().slice(0, 12)}`, kind: 'dispute_withdrawal' as const, paymentRef: a.p.providerPaymentRef!, disputeRef: d.ref, amountMinor: -ALL, feeMinor: 2500n }] };
    sim.addPayout(g.acc.id, payout);
    const run = await reconcile();
    expect(run.differences.map((x) => x.code)).toContain('settlement_line_unmatched');
    expect(await t.app.get(SettlementsService).postMissingFees(g.acc.id, 'test')).toBe(0);
    expect(await t.prisma.ledgerTransaction.count({ where: { bookingId: a.bookingId, kind: 'fee' } })).toBe(0);
    await sound(a);
  });
});
