// Task 22.2 (plan docs/plans/22.2-stuck-payment-states.md, section 3): while money a gateway collected for another amount or
// currency waits for staff, everyone who works out what a booking owes, or asks a customer to pay, knows it; the booking
// does not expire; and whatever the gateway does with that money afterwards has a place and a way out.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentMismatchView } from '@mt/shared';
import { BookingExpiryService } from '../../../src/modules/bookings/expiry.service';
import { PaymentPendingService } from '../../../src/modules/payments';
import { PaymentAttemptSyncService } from '../../../src/modules/payments/core/attempt-sync.service';
import { DisputeSyncService } from '../../../src/modules/payments/core/dispute-sync.service';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { testPaymentState } from '../../../src/modules/payments/core/pay-readiness.service';
import { ReconciliationService } from '../../../src/modules/payments/core/reconciliation.service';
import { PaymentRemindersService } from '../../../src/modules/payments/core/reminders.service';
import { TripResultService } from '../../../src/modules/payments/core/trip-result.service';
import { MailService } from '../../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { oldChargeback } from '../../support/foreign-money';
import { balancesOf, connect, ledgerOf, txError } from '../../support/ledger';
import { addDays, editPackage, todayHere } from '../../support/package-dates';
import { must, pricedWorld } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';
import { TestGateway, simulatorGateway } from '../../support/payment-gateways';
import { PayingCustomer, approvedBooking, cleanPayments, deliver, ensureTerms, gatewayEnds, onlyAccount, payingCustomer, paymentsStaff, sim } from '../../support/payments';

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
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

const today = () => new Date().toISOString().slice(0, 10);
const bookingRow = (id: string) => t.prisma.booking.findUniqueOrThrow({ where: { id } });
const rowOf = (paymentId: string) => t.prisma.paymentMismatch.findUniqueOrThrow({ where: { paymentId } });
const checkLedger = (bookingId: string) => t.app.get(PaymentLedgerCheckService).check({ bookingIds: [bookingId] });
const sumsUp = async () => (await t.app.get(TripResultService).report()).reconciliation.filter((r) => r.name === 'customer_money').every((r) => r.matches);
const moneyView = async (bookingId: string) => (await admin.get(`/admin/payments/bookings/${bookingId}/refunds`)).body as { mismatches: PaymentMismatchView[]; refundable: Array<{ paymentId: string; paymentVersion: number }> };
const mismatch = async (a: Attempt) => (await moneyView(a.bookingId)).mismatches[0]!;
const accept = async (a: Attempt) => admin.post(`/admin/payments/payments/${a.p.id}/mismatch/accept`, { version: (await mismatch(a)).version });
const refund = async (a: Attempt) => admin.post(`/admin/payments/payments/${a.p.id}/refunds`, { paymentVersion: (await moneyView(a.bookingId)).refundable.find((r) => r.paymentId === a.p.id)!.paymentVersion, purpose: 'overpayment_return', reason: 'Charged another amount' }).set('Idempotency-Key', randomUUID());
const taskOf = (a: Attempt) => t.prisma.task.findFirst({ where: { sourceRef: `payments:mismatch:${a.p.id}`, status: 'open' } });
const movementsOf = async (a: Attempt) => (await t.prisma.paymentMismatchMovement.findMany({ where: { mismatch: { paymentId: a.p.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((v) => [v.kind, v.amountMinor]);
const clearing = async (bookingId: string) => (await ledgerOf(t, bookingId)).reduce((s, x) => s + ((x.entries as Record<string, bigint>).clearing ?? 0n), 0n);
const timeRunsOut = (bookingId: string) => t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = clock_timestamp() - interval '1 minute' WHERE id = $1::uuid`, bookingId);
const pending = async (bookingId: string) => (await t.app.get(PaymentPendingService).collections(today(), 10, { bookingIds: [bookingId] })).items.map((i) => i.amountDueMinor);

/** What is left to pay an approval whose time has just started. */
const timeLeft = (b: { approvalExpiresAt: Date | null }) => b.approvalExpiresAt!.getTime() - Date.now();

async function attempt(world?: PricedWorld) {
  const { reference, bookingId } = await approvedBooking(t, admin, world ?? (await pricedWorld(admin)), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  return { reference, bookingId, p: await t.prisma.payment.findFirstOrThrow({ where: { bookingId } }) };
}
type Attempt = Awaited<ReturnType<typeof attempt>>;
async function collectedFor(to: (x: bigint) => { amountMinor?: bigint; currency?: string }, world?: PricedWorld) {
  const a = await attempt(world);
  g.reprice(a.p.providerPaymentRef!, to(a.p.amountMinor));
  g.collect(a.p.providerPaymentRef!);
  expect((await g.notify(a.p.id)).outcome).toBe('processed');
  return a;
}
const more = (x: bigint) => ({ amountMinor: x + 1n });
const less = (x: bigint) => ({ amountMinor: x - 100n });
const inNzd = () => ({ currency: 'NZD' });

describe('nobody asks the customer to pay again (22.2 B)', () => {
  for (const [name, to] of [['another amount', more], ['another currency', inNzd]] as const) {
    it(`${name}: no new link, the page of an old one says why, and nothing else to pay with`, async () => {
      const a = await attempt();
      const links = `/admin/payments/bookings/${a.bookingId}/payment-links`;
      const linkMail = async () => {
        const sent = await admin.post(links, {});
        expect(sent.status).toBe(201);
        return (await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${sent.body.id as string}` } })).id;
      };
      await t.app.get(MailService).processSend(await linkMail());
      const token = t.mail.sent.map((m) => /\/pay#token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1]).filter(Boolean).pop()!;
      const view = async () => (await t.http().post('/payment-links/view').set(STATE_HEADERS).send({ token })).body;
      expect(await view()).toMatchObject({ payable: true });

      g.reprice(a.p.providerPaymentRef!, to(a.p.amountMinor));
      g.collect(a.p.providerPaymentRef!);
      expect((await g.notify(a.p.id)).outcome).toBe('processed');
      expect(await view()).toMatchObject({ payable: false, notPayableReason: 'payment_being_checked' });
      expect((await t.http().post('/payment-links/payments').set(STATE_HEADERS).set('Idempotency-Key', randomUUID()).send({ token, method: 'card' })).body.code).toBe('payment_being_checked');
      expect((await admin.post(links, {})).body.code).toBe('payment_being_checked');
      // The other methods, and paying by transfer, are not offered either.
      expect((await c.pay(a.reference, { method: 'apple_pay' })).body.code).toBe('payment_being_checked');
    });
  }

  it('a_link_email_queued_before_the_money_came: it never leaves', async () => {
    const a = await attempt();
    const sent = await admin.post(`/admin/payments/bookings/${a.bookingId}/payment-links`, {});
    const mail = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${sent.body.id as string}` } });
    g.reprice(a.p.providerPaymentRef!, inNzd());
    g.collect(a.p.providerPaymentRef!);
    await g.notify(a.p.id);
    const before = t.mail.sent.length;
    await t.app.get(MailService).processSend(mail.id).catch(() => undefined);
    expect(t.mail.sent.slice(before)).toEqual([]);
    expect((await t.prisma.paymentLink.findUniqueOrThrow({ where: { id: sent.body.id as string } })).tokenHash).toBeNull();
  });

  it('no_reminder: the balance is not asked for while an earlier payment of it is being checked', async () => {
    // The deposit is paid as asked; the balance is collected for another amount.
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    const pay = async (to?: { amountMinor?: bigint; currency?: string }) => {
      expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
      const p = await t.prisma.payment.findFirstOrThrow({ where: { liveBookingId: bookingId } });
      if (to) g.reprice(p.providerPaymentRef!, to);
      g.collect(p.providerPaymentRef!);
      expect((await g.notify(p.id)).outcome).toBe('processed');
      return p;
    };
    await pay();
    const item = await t.prisma.paymentScheduleItem.findFirstOrThrow({ where: { bookingId, state: 'active', kind: 'balance' } });
    const due = item.dueDate.toISOString().slice(0, 10);
    const remind = () => t.app.get(PaymentRemindersService).remind(item.id, bookingId, [0], due);
    await pay({ currency: 'NZD' });
    expect(await remind()).toBe('payment_under_review');
  });
});

describe('what is owed, in the lists staff see (22.2 B)', () => {
  it('money_on_hold_is_not_paid: the pending collections say the whole amount, as the plan does', async () => {
    for (const to of [more, less]) {
      const a = await collectedFor(to);
      const due = (await c.plan(a.reference)).body.nextPayable.amountMinor as string;
      expect(due).toBe(a.p.amountMinor.toString());
      expect(await pending(a.bookingId)).toEqual([due]);
      const money = async () => (await admin.get(`/admin/payments/bookings/${a.bookingId}`)).body as { coverage: { collectedMinor: string }; allocation: { byPayment: unknown[] } };
      expect([(await money()).coverage.collectedMinor, (await money()).allocation.byPayment]).toEqual(['0', []]);
      expect((await accept(a)).status).toBe(200);
      expect((await money()).allocation.byPayment).not.toEqual([]);
      // Accepted, it counts: what is left of a short one, and nothing of the deposit when it was covered.
      expect(await pending(a.bookingId)).toEqual(to === less ? ['100'] : []);
    }
  });

  it('a_refunded_payment_is_owed_again in the list, as in the plan', async () => {
    const a = await attempt();
    g.collect(a.p.providerPaymentRef!);
    await g.notify(a.p.id);
    expect(await pending(a.bookingId)).toEqual([]);
    expect(await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!, 300n))).toBe('processed');
    expect(await pending(a.bookingId)).toEqual(['300']);
  });
});

describe('the approval does not run out with money on hold (22.2 B)', () => {
  const expire = () => t.app.get(BookingExpiryService).run(1000);

  it('skipped_by_the_sweep: whatever the currency, and the task names the booking', async () => {
    for (const to of [more, inNzd]) {
      const a = await collectedFor(to);
      await timeRunsOut(a.bookingId);
      await expire();
      expect(await t.app.get(BookingExpiryService).expireApproval(a.bookingId)).toBe('blocked');
      expect((await bookingRow(a.bookingId)).status).toBe('approved');
      expect((await taskOf(a))!.title).toContain(a.reference);
      expect((await c.plan(a.reference)).body.notPayableReason).toBe('payment_being_checked');
    }
  });

  it('accepted_after_the_time_ran_out: the deposit is covered and the booking goes on', async () => {
    const a = await collectedFor(more);
    await timeRunsOut(a.bookingId);
    await expire();
    expect((await accept(a)).status).toBe(200);
    await expire();
    expect(['deposit_paid', 'confirmed']).toContain((await bookingRow(a.bookingId)).status);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('a_short_amount_accepted, or the money given back, after the time ran out: the time to pay starts again, so the rest can be paid', async () => {
    const short = await collectedFor(less);
    const back = await collectedFor(more);
    const other = await collectedFor(inNzd);
    for (const a of [short, back, other]) await timeRunsOut(a.bookingId);
    expect((await accept(short)).status).toBe(200);
    expect((await refund(back)).status).toBe(201);
    expect(await g.notifyRefund(g.dashboardRefund(other.p.providerPaymentRef!))).toBe('processed');
    await expire();
    for (const [a, due] of [[short, '100'], [back, back.p.amountMinor.toString()], [other, other.p.amountMinor.toString()]] as const) {
      const b = await bookingRow(a.bookingId);
      expect([b.status, b.approvalExpiresAt!.getTime() > Date.now()]).toEqual(['approved', true]);
      expect((await c.plan(a.reference)).body).toMatchObject({ payable: true, nextPayable: { amountMinor: due } });
    }
    // One minute left is not time to pay either: a hold that ends always leaves the usual time, never less than there was.
    const window = timeLeft(await bookingRow(back.bookingId));
    for (const left of ['1 minute', '30 days']) {
      const a = await collectedFor(more);
      await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = clock_timestamp() + $2::interval WHERE id = $1::uuid`, a.bookingId, left);
      const before = (await bookingRow(a.bookingId)).approvalExpiresAt!;
      expect((await refund(a)).status).toBe(201);
      const after = (await bookingRow(a.bookingId)).approvalExpiresAt!;
      if (left === '30 days') expect(after).toEqual(before);
      else expect(after.getTime() - Date.now()).toBeGreaterThan(window - 5 * 60_000);
    }
  });

  it('the_trip_leaves_first: the time that starts again ends the day before departure, as any approval does (task 22.8)', async () => {
    const departure = addDays(todayHere(), 2);
    const leaving = async () => {
      const w = await pricedWorld(admin);
      must(await editPackage(admin, w.pkg.id, { checkInDate: departure, checkOutDate: addDays(departure, 3), balanceDueDate: departure }), 'dates');
      return collectedFor(more, w);
    };
    const eve = new Date(`${addDays(departure, -1)}T23:59:59.999+10:00`);
    const a = await leaving();
    expect((await bookingRow(a.bookingId)).approvalExpiresAt).toEqual(eve);
    await timeRunsOut(a.bookingId);
    expect((await refund(a)).status).toBe(201);
    expect((await bookingRow(a.bookingId)).approvalExpiresAt).toEqual(eve);
    // It had not run out: it already ended on the eve, and it still does.
    const b = await leaving();
    expect((await refund(b)).status).toBe(201);
    expect((await bookingRow(b.bookingId)).approvalExpiresAt).toEqual(eve);
    // Once the trip has left, the usual hours, as when a voided transfer reopens an approval.
    const late = await leaving();
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "departureDate" = $2::date WHERE id = $1::uuid`, late.bookingId, todayHere());
    expect((await refund(late)).status).toBe(201);
    expect(timeLeft(await bookingRow(late.bookingId))).toBeGreaterThan(71 * 3_600_000);
  });

  it('cancelled_meanwhile: only a refund is offered, accepting is refused, and the refund goes through', async () => {
    const a = await collectedFor(more);
    expect((await mismatch(a)).action).toBe('accept_or_refund');
    expect((await staffCancel(admin, a.bookingId, { version: (await bookingRow(a.bookingId)).version, reason: 'Changed their mind' })).status).toBe(200);
    expect(await mismatch(a)).toMatchObject({ state: 'held', action: 'refund' });
    expect((await accept(a)).body.code).toBe('booking_not_payable');
    expect((await refund(a)).status).toBe(201);
    expect(await mismatch(a)).toMatchObject({ heldMinor: '0', action: null });
    expect(await taskOf(a)).toBeNull();
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });
});

describe('money in another currency after it was recorded (22.2 B)', () => {
  const dispute = async (a: Attempt, opts: Parameters<typeof sim.openDispute>[2] = { withdrawn: true }) => sim.openDispute(g.acc.id, a.p.providerPaymentRef!, opts);
  const tellDispute = async (ref: string) => (await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, ref))).outcome;

  it('taken_by_a_chargeback: posted once, nothing is left on hold, and the booking waits for staff', async () => {
    const a = await collectedFor(inNzd);
    const d = await dispute(a);
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'charged_back', returnedRef: null });
    expect(await mismatch(a)).toMatchObject({ heldMinor: '0', action: null, movements: [expect.objectContaining({ kind: 'chargeback', providerRef: d.ref })] });
    expect(await movementsOf(a)).toEqual([['chargeback', a.p.amountMinor]]);
    expect(await clearing(a.bookingId)).toBe(0n);
    expect(await taskOf(a)).toBeNull();
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect(await sumsUp()).toBe(true);
    expect((await c.plan(a.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_payment_under_review' });
  });

  it('a_chargeback_we_win: the money is on hold again, with its task, and it can go back', async () => {
    const a = await collectedFor(inNzd);
    const d = await dispute(a);
    await tellDispute(d.ref);
    sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', resolvedAt: null });
    expect(await mismatch(a)).toMatchObject({ heldMinor: a.p.amountMinor.toString(), action: 'record_return' });
    expect(await taskOf(a)).not.toBeNull();
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect(await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!))).toBe('processed');
    expect((await rowOf(a.p.id)).state).toBe('returned');
    expect(await clearing(a.bookingId)).toBe(0n);
  });

  it('part_refunded_and_the_rest_charged_back: both posted, and nothing is left', async () => {
    const a = await collectedFor(inNzd);
    await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!, 400n));
    const d = await dispute(a, { withdrawn: true, amountMinor: a.p.amountMinor - 400n });
    expect(await tellDispute(d.ref)).toBe('processed');
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    expect(await movementsOf(a)).toEqual([['refund', 400n], ['chargeback', a.p.amountMinor - 400n]]);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('more_than_is_left: recorded, with its dispute, and what had already gone back is owed (task 25.1)', async () => {
    const a = await collectedFor(inNzd);
    await g.notifyRefund(g.dashboardRefund(a.p.providerPaymentRef!, 400n));
    const d = await dispute(a);
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await movementsOf(a)).toEqual([['refund', 400n], ['chargeback', a.p.amountMinor]]);
    expect(await clearing(a.bookingId)).toBe(-400n);
    expect(await balancesOf(t, a.bookingId, 'NZD')).toEqual({ fundsMinor: 0n, overpaymentsMinor: 0n, receivableMinor: 400n });
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    const row = await t.prisma.dispute.findFirstOrThrow({ where: { providerDisputeRef: d.ref } });
    expect(row).toMatchObject({ status: 'open', currency: 'NZD', amountMinor: a.p.amountMinor, evidenceDueBy: d.evidenceDueBy });
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:dispute:${row.id}`, status: 'open' } })).toBe(1);
    expect(await t.prisma.task.count({ where: { entityId: a.p.id, sourceRef: { startsWith: 'payments:dispute_refused:' } } })).toBe(0);
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await movementsOf(a)).toHaveLength(2);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('a_dispute_that_took_nothing_yet: registered with its deadline, and the money stays on hold (task 25.1)', async () => {
    const a = await collectedFor(inNzd);
    const d = await dispute(a, { withdrawn: false });
    expect(await tellDispute(d.ref)).toBe('processed');
    expect(await movementsOf(a)).toEqual([]);
    expect(await t.prisma.dispute.findFirstOrThrow({ where: { providerDisputeRef: d.ref } })).toMatchObject({ status: 'open', currency: 'NZD', evidenceDueBy: d.evidenceDueBy, fundsWithdrawnAt: null });
    expect(await t.prisma.task.count({ where: { entityId: a.p.id, sourceRef: { startsWith: 'payments:dispute_refused:' } } })).toBe(0);
    expect((await rowOf(a.p.id)).state).toBe('held');
    expect((await c.plan(a.reference)).body.payable).toBe(false);
    sim.moveDispute(g.acc.id, d.ref, { fundsWithdrawn: true });
    for (let i = 0; i < 2; i++) expect(await tellDispute(d.ref)).toBe('processed');
    expect(await movementsOf(a)).toEqual([['chargeback', a.p.amountMinor]]);
  });

  it('a_return_that_comes_back: reversed in the ledger, on hold again with its task, and it can be returned once more', async () => {
    const a = await collectedFor(inNzd);
    const ref = g.dashboardRefund(a.p.providerPaymentRef!);
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await taskOf(a)).toBeNull();
    sim.settleRefund(g.acc.id, ref, 'failed');
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', returnedRef: null, resolvedAt: null });
    expect(await movementsOf(a)).toEqual([['refund', a.p.amountMinor], ['refund_reversed', a.p.amountMinor]]);
    expect((await taskOf(a))!.description).toContain('came back to us');
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect(await sumsUp()).toBe(true);
    expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
    const again = g.dashboardRefund(a.p.providerPaymentRef!);
    const done = await admin.post(`/admin/payments/payments/${a.p.id}/mismatch/returned`, { version: (await mismatch(a)).version, providerRefundRef: again });
    expect([done.status, done.body.mismatches[0].state]).toEqual([200, 'returned']);
    expect(await clearing(a.bookingId)).toBe(0n);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('two_parts_at_once: each posted once', async () => {
    const a = await collectedFor(inNzd);
    const refs = [g.dashboardRefund(a.p.providerPaymentRef!, 700n), g.dashboardRefund(a.p.providerPaymentRef!, a.p.amountMinor - 700n)];
    await Promise.all([...refs, ...refs].map((r) => g.notifyRefund(r)));
    expect((await rowOf(a.p.id)).state).toBe('returned');
    expect((await movementsOf(a)).map((m) => m[1]).sort()).toEqual([700n, a.p.amountMinor - 700n].sort());
    expect(await clearing(a.bookingId)).toBe(0n);
  });

  it('events_that_never_came: the daily reconciliation records the refund, the chargeback and what came back', async () => {
    const reconcile = async () => (await t.app.get(ReconciliationService).runAccount(g.acc.id, { now: new Date(Date.now() + 2 * 3_600_000) }))!;
    const a = await collectedFor(inNzd);
    const ref = g.dashboardRefund(a.p.providerPaymentRef!, 600n);
    const d = await dispute(a, { withdrawn: true, amountMinor: a.p.amountMinor - 600n });
    expect((await reconcile()).differences.filter((x) => x.entityId === ref || x.entityId === d.ref || x.entityId === a.p.id)).toEqual([]);
    expect(await movementsOf(a)).toEqual(expect.arrayContaining([['refund', 600n], ['chargeback', a.p.amountMinor - 600n]]));
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    sim.settleRefund(g.acc.id, ref, 'failed');
    await reconcile();
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held' });
    expect((await mismatch(a)).heldMinor).toBe('600');
    // Registered by the first run (task 25.1), so it is known, as any dispute is.
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('skipped');
    expect(await movementsOf(a)).toHaveLength(3);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });
});

describe('money on hold in the booking\'s own currency, taken by the bank (22.2 B)', () => {
  it('its task closes when nothing is left to decide, and opens again if we win it', async () => {
    const a = await collectedFor(more);
    expect(await taskOf(a)).not.toBeNull();
    const d = sim.openDispute(g.acc.id, a.p.providerPaymentRef!, { withdrawn: true });
    const tell = async () => (await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, d.ref))).outcome;
    expect(await tell()).toBe('processed');
    expect(await taskOf(a)).toBeNull();
    expect(await mismatch(a)).toMatchObject({ heldMinor: '0', action: null });
    sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
    expect(await tell()).toBe('processed');
    expect(await taskOf(a)).not.toBeNull();
    expect(await mismatch(a)).toMatchObject({ heldMinor: (a.p.amountMinor + 1n).toString(), action: 'accept_or_refund' });
    expect((await c.pay(a.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });
});

describe('the bank keeps part of the money on hold (22.2 B)', () => {
  /** 1,000.01 on hold, and a dispute of 400.00 that we lose: 600.01 is left. */
  async function partLost() {
    const a = await collectedFor(more);
    expect(a.p.amountMinor).toBe(100000n);
    const d = sim.openDispute(g.acc.id, a.p.providerPaymentRef!, { withdrawn: true, amountMinor: 40000n });
    const tell = async () => (await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, d.ref))).outcome;
    expect(await tell()).toBe('processed');
    // While it is open nobody knows how it ends: neither way out yet.
    expect((await accept(a)).body.code).toBe('mismatch_payment_blocked');
    expect((await refund(a)).body.code).toBe('refund_of_disputed_payment_rejected');
    sim.moveDispute(g.acc.id, d.ref, { status: 'lost' });
    expect(await tell()).toBe('processed');
    expect(await mismatch(a)).toMatchObject({ state: 'held', heldMinor: '60001', action: 'accept_or_refund' });
    return a;
  }
  const keys = async (a: Attempt) => (await ledgerOf(t, a.bookingId)).map((x) => x.idempotencyKey);

  it('what_is_left_is_refunded: 600.01, once, and the row ends', async () => {
    const a = await partLost();
    const r = await refund(a);
    expect([r.status, r.body.code, r.body.status, r.body.amountMinor]).toEqual([201, undefined, 'succeeded', '60001']);
    expect((await keys(a)).filter((k) => k.startsWith('refund:'))).toHaveLength(1);
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    expect(await mismatch(a)).toMatchObject({ heldMinor: '0', action: null });
    expect(await taskOf(a)).toBeNull();
    expect(await clearing(a.bookingId)).toBe(0n);
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect((await refund(a)).status).toBe(409);
  });

  it('what_is_left_is_accepted: 600.01 counts towards the plan, once, and the row ends', async () => {
    const a = await partLost();
    expect((await accept(a)).status).toBe(200);
    expect((await accept(a)).status).toBe(200);
    expect((await keys(a)).filter((k) => k.endsWith(':mismatch_accepted'))).toHaveLength(1);
    expect((await rowOf(a.p.id)).state).toBe('accepted');
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('60001');
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('all_of_it_given_back_or_taken: the row ends too, and is on hold again if it comes back', async () => {
    const a = await collectedFor(more);
    expect((await refund(a)).status).toBe(201);
    const made = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'returned', returnedRef: made.providerRefundRef });
    sim.settleRefund(g.acc.id, made.providerRefundRef!, 'failed');
    expect(await g.notifyRefund(made.providerRefundRef!)).toBe('processed');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', returnedRef: null });
    expect((await accept(a)).status).toBe(200);
  });
});

describe('the bank takes money on hold that had already gone back (22.2 B)', () => {
  const open = (a: Attempt, opts: Parameters<typeof sim.openDispute>[2] = {}) => sim.openDispute(g.acc.id, a.p.providerPaymentRef!, { withdrawn: true, ...opts });
  const tell = async (ref: string) => (await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, ref))).outcome;
  /** What was posted for its refunds and its disputes, in order. */
  const moved = async (a: Attempt) => (await ledgerOf(t, a.bookingId)).filter((x) => /^(refund|chargeback):/.test(x.idempotencyKey)).map((x) => [x.kind, x.idempotencyKey.split(':')[2], x.entries.clearing]);
  /** Nothing else is posted and the row does not move when everything the gateway said is said again. */
  async function againChangesNothing(a: Attempt, d: ReturnType<typeof open>) {
    const before = [await ledgerOf(t, a.bookingId), await rowOf(a.p.id)];
    expect(await tell(d.ref)).toBe('processed');
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('skipped');
    expect([await ledgerOf(t, a.bookingId), await rowOf(a.p.id)]).toEqual(before);
  }
  async function refunded() {
    const a = await collectedFor(more);
    expect(a.p.amountMinor).toBe(100000n);
    expect((await refund(a)).body).toMatchObject({ status: 'succeeded', amountMinor: '100001' });
    expect((await rowOf(a.p.id)).state).toBe('returned');
    return a;
  }
  const balanced = async (a: Attempt) => {
    expect(await checkLedger(a.bookingId)).toEqual([]);
    expect(await sumsUp()).toBe(true);
  };

  for (const [name, amountMinor] of [['all of it, 1,000.01', 100001n], ['part of it, 400.00', 40000n]] as const) {
    it(`refunded_then_charged_back: ${name}, posted once, and given back if we win it`, async () => {
      const a = await refunded();
      const d = open(a, { amountMinor });
      expect(await tell(d.ref)).toBe('processed');
      expect(await moved(a)).toEqual([['refund', 'succeeded', -100001n], ['chargeback', 'withdrawn', -amountMinor]]);
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'charged_back', returnedRef: null });
      expect((await rowOf(a.p.id)).resolvedAt).not.toBeNull();
      expect(await mismatch(a)).toMatchObject({ heldMinor: '0', action: null });
      // It went out twice: the customer owes it, staff are told, and nothing new is charged meanwhile.
      expect(await balancesOf(t, a.bookingId)).toEqual({ fundsMinor: 0n, overpaymentsMinor: 0n, receivableMinor: amountMinor });
      expect(await clearing(a.bookingId)).toBe(-amountMinor);
      expect((await c.plan(a.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_payment_under_review' });
      await balanced(a);
      await againChangesNothing(a, d);

      sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
      expect(await tell(d.ref)).toBe('processed');
      expect((await moved(a)).slice(2)).toEqual([['reversal', 'reinstated', amountMinor]]);
      const made = await t.prisma.refund.findFirstOrThrow({ where: { bookingId: a.bookingId } });
      expect(await rowOf(a.p.id)).toMatchObject({ state: 'returned', returnedRef: made.providerRefundRef });
      expect(await taskOf(a)).toBeNull();
      expect(await balancesOf(t, a.bookingId)).toEqual({ fundsMinor: 0n, overpaymentsMinor: 0n, receivableMinor: 0n });
      await balanced(a);
      await againChangesNothing(a, d);
    });
  }

  it('refunded_and_the_dispute_heard_of_once_won: both parts of it posted, and the row ends where it was', async () => {
    const a = await refunded();
    const d = open(a, { status: 'won' });
    sim.moveDispute(g.acc.id, d.ref, { fundsReinstated: true });
    expect(await tell(d.ref)).toBe('processed');
    // Both in one transaction, so in no order between them.
    expect((await moved(a)).slice(1).sort((x, y) => String(x[0]).localeCompare(String(y[0])))).toEqual([['chargeback', 'withdrawn', -100001n], ['reversal', 'reinstated', 100001n]]);
    expect((await rowOf(a.p.id)).state).toBe('returned');
    await balanced(a);
    await againChangesNothing(a, d);
  });

  it('two_disputes_after_the_refund: it stays with the bank until the last one is given back', async () => {
    const a = await refunded();
    const [one, two] = [open(a, { amountMinor: 40000n }), open(a, { amountMinor: 60001n })];
    for (const d of [one, two]) expect(await tell(d.ref)).toBe('processed');
    const states = [];
    for (const d of [one, two]) {
      sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
      expect(await tell(d.ref)).toBe('processed');
      states.push((await rowOf(a.p.id)).state);
    }
    expect(states).toEqual(['charged_back', 'returned']);
    await balanced(a);
  });

  it('told_by_the_daily_reconciliation: posted and moved the same way', async () => {
    const a = await refunded();
    const d = open(a);
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('applied');
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    expect(await t.app.get(DisputeSyncService).apply(g.acc.id, d, 'sweep:test')).toBe('skipped');
    expect(await moved(a)).toHaveLength(2);
    await balanced(a);
  });

  it('charged_back_then_won_then_refunded: on hold in between, and each movement posted once', async () => {
    const a = await collectedFor(more);
    const d = open(a);
    expect(await tell(d.ref)).toBe('processed');
    sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
    expect(await tell(d.ref)).toBe('processed');
    expect((await rowOf(a.p.id)).state).toBe('held');
    expect((await refund(a)).body).toMatchObject({ status: 'succeeded', amountMinor: '100001' });
    expect((await rowOf(a.p.id)).state).toBe('returned');
    expect(await moved(a)).toEqual([['chargeback', 'withdrawn', -100001n], ['reversal', 'reinstated', 100001n], ['refund', 'succeeded', -100001n]]);
    expect(await clearing(a.bookingId)).toBe(0n);
    await balanced(a);
    await againChangesNothing(a, d);
  });

  it('charged_back_then_refunded_at_the_gateway_then_won: 400.00 and 1,000.01, straight to returned', async () => {
    const a = await collectedFor(more);
    const d = open(a, { amountMinor: 40000n });
    expect(await tell(d.ref)).toBe('processed');
    const ref = g.dashboardRefund(a.p.providerPaymentRef!);
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect((await rowOf(a.p.id)).state).toBe('charged_back');
    expect(await balancesOf(t, a.bookingId)).toMatchObject({ receivableMinor: 40000n });
    await balanced(a);
    sim.moveDispute(g.acc.id, d.ref, { status: 'won', fundsReinstated: true });
    expect(await tell(d.ref)).toBe('processed');
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'returned', returnedRef: ref });
    expect(await moved(a)).toEqual([['chargeback', 'withdrawn', -40000n], ['refund', 'succeeded', -100001n], ['reversal', 'reinstated', 40000n]]);
    expect(await clearing(a.bookingId)).toBe(0n);
    await balanced(a);
    await againChangesNothing(a, d);
    expect(await g.notifyRefund(ref)).toBe('processed');
    expect(await moved(a)).toHaveLength(3);
  });
});

describe('another payment is open when money goes on hold (22.2 B)', () => {
  /** The first attempt ended here, and its object was charged 1,000.01 later, with a second one open. */
  async function twoOpen(to: (x: bigint) => { amountMinor?: bigint; currency?: string } = more) {
    const a = await attempt();
    await gatewayEnds(t, g.acc, a.p.id, 'failed');
    expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
    const second = await t.prisma.payment.findFirstOrThrow({ where: { liveBookingId: a.bookingId } });
    expect(second.id).not.toBe(a.p.id);
    g.reprice(a.p.providerPaymentRef!, to(a.p.amountMinor));
    g.collect(a.p.providerPaymentRef!);
    expect((await g.notify(a.p.id)).outcome).toBe('processed');
    return { a, second };
  }
  const jobs = async (id: string) => (await t.prisma.$queryRaw<Array<{ action: string }>>`SELECT data->>'action' AS action FROM pgboss.job WHERE name = 'payments.attempts' AND data->>'paymentId' = ${id}`).map((j) => j.action);

  it('it_is_cancelled_at_the_gateway, whatever the currency of the money on hold', async () => {
    for (const to of [more, inNzd]) {
      const { second } = await twoOpen(to);
      expect(await jobs(second.id)).toContain('cancel');
      expect(await t.app.get(PaymentAttemptSyncService).run(second.id, 'cancel')).toBe('applied');
      expect(sim.find(g.acc.id, { ref: second.providerPaymentRef! })!.status).toBe('cancelled');
      expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('cancelled');
    }
  });

  it('charged_before_it_could_be_cancelled: 1,000.00 more goes on hold too, never to the plan, and each has its way out', async () => {
    const { a, second } = await twoOpen();
    g.collect(second.providerPaymentRef!);
    expect(await t.app.get(PaymentAttemptSyncService).run(second.id, 'cancel')).toBe('applied');
    const b: Attempt = { ...a, p: second };
    expect(await rowOf(second.id)).toMatchObject({ state: 'held', extra: true, expectedMinor: 100000n, reportedMinor: 100000n });
    expect(await rowOf(a.p.id)).toMatchObject({ state: 'held', extra: false, reportedMinor: 100001n });
    expect((await c.plan(a.reference)).body).toMatchObject({ collectedMinor: '0', payable: false, notPayableReason: 'payment_being_checked' });
    expect((await bookingRow(a.bookingId)).status).toBe('approved');
    expect((await taskOf(b))!.description).toContain('another payment of this booking was on hold');
    expect(await clearing(a.bookingId)).toBe(200001n);
    expect(await checkLedger(a.bookingId)).toEqual([]);
    const rowFor = async (id: string) => (await moneyView(a.bookingId)).mismatches.find((m) => m.paymentId === id)!;
    expect((await admin.post(`/admin/payments/payments/${second.id}/mismatch/accept`, { version: (await rowFor(second.id)).version })).status).toBe(200);
    // The other one still waits, so nothing else is asked for.
    expect((await c.plan(a.reference)).body.notPayableReason).toBe('payment_being_checked');
    expect((await refund(a)).body.amountMinor).toBe('100001');
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('100000');
    expect(await clearing(a.bookingId)).toBe(100000n);
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });

  it('told_by_its_own_event: held as well', async () => {
    const { a, second } = await twoOpen(inNzd);
    g.collect(second.providerPaymentRef!);
    expect((await g.notify(second.id)).outcome).toBe('processed');
    expect((await g.notify(second.id)).outcome).toBe('processed');
    expect(await rowOf(second.id)).toMatchObject({ state: 'held', extra: true });
    expect((await c.plan(a.reference)).body.collectedMinor).toBe('0');
    expect(await checkLedger(a.bookingId)).toEqual([]);
  });
});

describe('proof that an account works (22.2 B)', () => {
  it('a_charge_for_another_amount_is_not_a_test_payment: not even once staff accept it; a right one is', async () => {
    const state = async () => testPaymentState(t.prisma, g.acc.id, (await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: g.acc.id } })).credentialsChangedAt);
    const missing = async () => ((await admin.get('/admin/payments/pay-readiness')).body.missing as Array<{ code: string; accountId?: string }>).filter((m) => m.accountId === g.acc.id).map((m) => m.code);
    const a = await collectedFor(more);
    expect(await state()).toBe('none');
    expect(await missing()).toContain('no_test_payment');
    expect((await accept(a)).status).toBe(200);
    expect(await state()).toBe('none');
    const ok = await attempt();
    g.collect(ok.p.providerPaymentRef!);
    await g.notify(ok.p.id);
    expect(await state()).toBe('done');
    expect(await missing()).not.toContain('no_test_payment');
  });
});

describe('the database keeps it so (22.2 B)', () => {
  it('resolved_rows_and_movements: nothing about who, when or how is rewritten, whoever asks', async () => {
    const accepted = await collectedFor(more);
    await accept(accepted);
    const returned = await collectedFor(inNzd);
    await g.notifyRefund(g.dashboardRefund(returned.p.providerPaymentRef!));
    const open = await collectedFor(inNzd);
    const plain = await attempt();
    const NOBODY = randomUUID();
    const insert = (paymentId: string, kind: string, amount: bigint, currency = 'NZD', ref = 'x'): [string, unknown[]] => [`
      INSERT INTO payment_mismatch_movements (id, "mismatchId", kind, "providerRef", "amountMinor", currency) SELECT gen_random_uuid(), id, $2::"PaymentMismatchMovementKind", $5, $3, $4 FROM payment_mismatches WHERE "paymentId" = $1::uuid`, [paymentId, kind, amount.toString(), currency, ref]];
    for (const role of ['app', 'owner'] as const) {
      const db = await connect(role);
      try {
        for (const a of [accepted, returned]) {
          for (const set of [`"resolvedById" = '${NOBODY}'`, `"resolvedAt" = now() + interval '1 day'`, 'version = version + 1']) {
            expect([role, set, await txError(db, [[`UPDATE payment_mismatches SET ${set} WHERE "paymentId" = $1::uuid`, [a.p.id]]])]).toEqual([role, set, '42501']);
          }
        }
        expect(await txError(db, [[`UPDATE payment_mismatches SET "returnedRef" = 'other' WHERE "paymentId" = $1::uuid`, [returned.p.id]]])).toBe('42501');
        // A payment is not recorded for what we asked while what was collected says otherwise, nor the other way round.
        const succeed = (id: string): [string, unknown[]] => [`UPDATE payments SET status = 'succeeded', "succeededAt" = now(), "liveBookingId" = NULL, version = version + 1 WHERE id = $1::uuid`, [id]];
        expect(await txError(db, [succeed(open.p.id)])).toBe('23514');
        expect(await txError(db, [
          [`INSERT INTO payment_mismatches (id, "paymentId", "bookingId", "expectedMinor", "expectedCurrency", "reportedMinor", "reportedCurrency", state, "updatedAt") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, 'AUD', $4, 'AUD', 'held', now())`, [plain.p.id, plain.bookingId, plain.p.amountMinor.toString(), (plain.p.amountMinor + 1n).toString()]],
          succeed(plain.p.id),
        ])).toBe('23514');
        // Money that is still there is not "returned", and no part is more than what is left, or in another currency.
        expect(await txError(db, [[`UPDATE payment_mismatches SET state = 'returned', "returnedRef" = 'x', "resolvedAt" = now(), version = version + 1 WHERE "paymentId" = $1::uuid`, [open.p.id]]])).toBe('23514');
        expect(await txError(db, [insert(open.p.id, 'refund', open.p.amountMinor + 1n)])).toBe('23514');
        expect(await txError(db, [insert(open.p.id, 'refund', 1n, 'AUD')])).toBe('23514');
        expect(await txError(db, [insert(open.p.id, 'refund_reversed', 1n)])).toBe('23514');
        expect(await txError(db, [insert(accepted.p.id, 'refund', 1n, 'AUD')])).toBe('23514');
        for (const change of [`UPDATE payment_mismatch_movements SET "amountMinor" = 1`, 'DELETE FROM payment_mismatch_movements']) expect(await txError(db, [[change, []]])).toBe('42501');
      } finally {
        await db.end();
      }
    }
  });

  it('caps_and_currency_in_another_currency: each way out up to what was collected, by hand up to what is left, and a dispute in the currency collected (task 25.1)', async () => {
    const taken = await collectedFor(inNzd);
    await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, sim.openDispute(g.acc.id, taken.p.providerPaymentRef!, { withdrawn: true, amountMinor: 40000n }).ref));
    const plain = await attempt();
    g.collect(plain.p.providerPaymentRef!);
    await g.notify(plain.p.id);
    const move = (kind: string, amount: bigint, by: string | null = null): [string, unknown[]] => [`
      INSERT INTO payment_mismatch_movements (id, "mismatchId", kind, "providerRef", "amountMinor", currency, "recordedById") SELECT gen_random_uuid(), id, $2::"PaymentMismatchMovementKind", $3, $4, 'NZD', $5::uuid FROM payment_mismatches WHERE "paymentId" = $1::uuid`, [taken.p.id, kind, randomUUID(), amount.toString(), by]];
    const dispute = (a: Attempt, currency: string): [string, unknown[]] => [`
      INSERT INTO disputes (id, "paymentId", "bookingId", "providerAccountId", mode, currency, "providerDisputeRef", "amountMinor", "reasonCode", status, "updatedAt")
      VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'test', $4, $5, 100, 'other', 'open', now())`, [a.p.id, a.bookingId, g.acc.id, currency, randomUUID()]];
    for (const role of ['app', 'owner'] as const) {
      const db = await connect(role);
      const tried = async (...changes: Array<[string, unknown[]]>) => {
        const code = await txError(db, [...changes, [`DO $$ BEGIN RAISE EXCEPTION 'undo' USING ERRCODE = 'UUNDO'; END $$`]]);
        return code === 'UUNDO' ? null : code;
      };
      try {
        expect(await tried(move('refund', 100000n))).toBeNull();
        expect(await tried(move('refund', 100001n))).toBe('23514');
        expect(await tried(move('refund', 60000n), move('refund', 40001n))).toBe('23514');
        expect(await tried(move('refund', 60000n, randomUUID()))).toBeNull();
        expect(await tried(move('refund', 60001n, randomUUID()))).toBe('23514');
        expect(await tried(move('chargeback', 1n))).toBe('23514');
        expect([await tried(dispute(taken, 'NZD')), await tried(dispute(taken, 'AUD')), await tried(dispute(taken, 'USD'))]).toEqual([null, '23514', '23514']);
        expect([await tried(dispute(plain, 'AUD')), await tried(dispute(plain, 'NZD'))]).toEqual([null, '23514']);
      } finally {
        await db.end();
      }
    }
  });

  it('every_other_change_of_state: refused, whoever asks; returned and charged back change places only when the bank says so', async () => {
    const states = ['no_money', 'held', 'accepted', 'returned', 'charged_back'] as const;
    type State = (typeof states)[number];
    const disputed = async (a: Attempt, opts: Parameters<typeof sim.openDispute>[2]) => {
      const d = sim.openDispute(g.acc.id, a.p.providerPaymentRef!, opts);
      expect((await deliver(t, g.acc, sim.disputeEvent(g.acc.secret, g.acc.id, d.ref))).outcome).toBe('processed');
      return (await t.prisma.dispute.findFirst({ where: { providerDisputeRef: d.ref } }))?.id;
    };
    const ended = await attempt();
    g.reprice(ended.p.providerPaymentRef!, more(ended.p.amountMinor));
    g.end(ended.p.providerPaymentRef!);
    await g.notify(ended.p.id);
    const held = await collectedFor(more);
    const accepted = await collectedFor(more);
    await accept(accepted);
    const returned = await collectedFor(more);
    await refund(returned);
    const taken = await collectedFor(more);
    await disputed(taken, { withdrawn: true });
    const heldNzd = await collectedFor(inNzd);
    const returnedNzd = await collectedFor(inNzd);
    await g.notifyRefund(g.dashboardRefund(returnedNzd.p.providerPaymentRef!));
    const takenNzd = await collectedFor(inNzd);
    await disputed(takenNzd, { withdrawn: true });
    // Task 25.1: the same as before its dispute was kept, when only the movement says that the bank took it.
    const oldNzd = await collectedFor(inNzd);
    await oldChargeback(oldNzd.p.id, `old_${randomUUID()}`, oldNzd.p.amountMinor);
    const rows: Array<[string, Attempt, State]> = [
      ['AUD', ended, 'no_money'], ['AUD', held, 'held'], ['AUD', accepted, 'accepted'], ['AUD', returned, 'returned'], ['AUD', taken, 'charged_back'],
      ['NZD', heldNzd, 'held'], ['NZD', returnedNzd, 'returned'], ['NZD', takenNzd, 'charged_back'], ['NZD', oldNzd, 'charged_back'],
    ];
    for (const [, a, from] of rows) expect((await rowOf(a.p.id)).state).toBe(from);
    // Returned, with a dispute open that has taken nothing yet.
    const waiting = await collectedFor(more);
    await refund(waiting);
    const disputeId = await disputed(waiting, { withdrawn: false });
    const waitingNzd = await collectedFor(inNzd);
    const nzdRefund = g.dashboardRefund(waitingNzd.p.providerPaymentRef!);
    await g.notifyRefund(nzdRefund);
    const nzdDispute = (await disputed(waitingNzd, { withdrawn: false }))!;

    // Well formed for its new state, so only the guard can refuse it.
    const to = (a: Attempt, state: State, version = 'version + 1'): [string, unknown[]] => [`
      UPDATE payment_mismatches SET state = $2::"PaymentMismatchState", version = ${version}, "returnedRef" = CASE WHEN $2 = 'returned' THEN 'x' END,
        "resolvedById" = CASE WHEN $2 = 'accepted' THEN gen_random_uuid() END, "resolvedAt" = CASE WHEN $2 IN ('accepted', 'returned', 'charged_back') THEN now() END
      WHERE "paymentId" = $1::uuid`, [a.p.id, state]];
    const bank = (column: 'fundsWithdrawnAt' | 'fundsReinstatedAt'): [string, unknown[]] => [`UPDATE disputes SET "${column}" = now(), version = version + 1 WHERE id = $1::uuid`, [disputeId]];
    for (const role of ['app', 'owner'] as const) {
      const db = await connect(role);
      // What a list of changes ends with, leaving nothing behind: null when all of them were taken.
      const tried = async (...changes: Array<[string, unknown[]]>) => {
        const undo = `undo_${randomUUID().slice(0, 8)}`;
        const code = await txError(db, [...changes, [`DO $$ BEGIN RAISE EXCEPTION '${undo}' USING ERRCODE = 'UUNDO'; END $$`]]);
        return code === 'UUNDO' ? null : code;
      };
      try {
        for (const [currency, a, from] of rows) {
          for (const state of states) {
            // Staff accept what is on hold, in the booking's currency: the one change that no movement decides.
            const taken = from === 'no_money' ? state === 'held' : from === 'held' && state === 'accepted' && currency === 'AUD';
            if (state !== from && !taken) expect([role, currency, from, state, await tried(to(a, state))]).toEqual([role, currency, from, state, '23514']);
          }
        }
        expect(await tried(to(waiting, 'charged_back'))).toBe('23514');
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back'))).toBeNull();
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back', 'version'))).toBe('23514');
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back'), to(waiting, 'returned'))).toBe('23514');
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back'), to(waiting, 'held'))).toBe('23514');
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back'), to(waiting, 'accepted'))).toBe('23514');
        expect(await tried(bank('fundsWithdrawnAt'), to(waiting, 'charged_back'), bank('fundsReinstatedAt'), to(waiting, 'returned'))).toBeNull();
        // Task 25.1: the same in another currency, where the movements say who has it, not the dispute alone, and the refund
        // that returned it has to be one of its own that stands.
        const bankNzd = (column: 'fundsWithdrawnAt' | 'fundsReinstatedAt'): [string, unknown[]] => [`UPDATE disputes SET "${column}" = now(), version = version + 1 WHERE id = $1::uuid`, [nzdDispute]];
        const moved = (kind: string): [string, unknown[]] => [`INSERT INTO payment_mismatch_movements (id, "mismatchId", kind, "providerRef", "amountMinor", currency)
          SELECT gen_random_uuid(), m.id, $2::"PaymentMismatchMovementKind", d."providerDisputeRef", d."amountMinor", d.currency FROM payment_mismatches m JOIN disputes d ON d."paymentId" = m."paymentId" WHERE d.id = $1::uuid`, [nzdDispute, kind]];
        const back = (ref: string): [string, unknown[]] => [`UPDATE payment_mismatches SET state = 'returned', "returnedRef" = $2, "resolvedAt" = now(), version = version + 1 WHERE "paymentId" = $1::uuid`, [waitingNzd.p.id, ref]];
        const taken = [bankNzd('fundsWithdrawnAt'), moved('chargeback')];
        const won = [bankNzd('fundsReinstatedAt'), moved('chargeback_reversed')];
        expect(await tried(to(waitingNzd, 'charged_back'))).toBe('23514');
        expect(await tried(bankNzd('fundsWithdrawnAt'), to(waitingNzd, 'charged_back'))).toBe('23514');
        expect(await tried(moved('chargeback'))).toBe('23514');
        expect(await tried(...taken, to(waitingNzd, 'charged_back'))).toBeNull();
        expect(await tried(...taken, to(waitingNzd, 'charged_back', 'version'))).toBe('23514');
        for (const state of ['held', 'accepted'] as const) expect(await tried(...taken, to(waitingNzd, 'charged_back'), to(waitingNzd, state))).toBe('23514');
        expect(await tried(...taken, to(waitingNzd, 'charged_back'), back(nzdRefund))).toBe('23514');
        expect(await tried(...taken, moved('chargeback_reversed'))).toBe('23514');
        expect(await tried(...taken, to(waitingNzd, 'charged_back'), ...won, back(nzdRefund))).toBeNull();
        expect(await tried(...taken, to(waitingNzd, 'charged_back'), ...won, back('x'))).toBe('23514');
        // An old chargeback has no dispute to ask, so a reference alone never makes it returned.
        expect(await tried([`UPDATE payment_mismatches SET state = 'returned', "returnedRef" = 'x', "resolvedAt" = now(), version = version + 1 WHERE "paymentId" = $1::uuid`, [oldNzd.p.id]])).toBe('23514');
      } finally {
        await db.end();
      }
    }
    for (const [, a, from] of rows) expect((await rowOf(a.p.id)).state).toBe(from);
  });
});
