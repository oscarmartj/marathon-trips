// Task 10.4: instant booking through HTTP, the simulator and a real PostgreSQL (plan docs/plans/10.4-instant-booking.md).
// A request of an instant package stays a request until a payment the gateway confirms covers the deposit; then, in the
// transaction that records it, instant_approve → deposit_covered → auto_confirm. Failure paths first.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { coverageLostTaskRef } from '../../../src/modules/payments/core/refunds.service';
import { BookingInstantApproval, BookingStateMachine } from '../../../src/modules/bookings';
import { BookingExpiryService } from '../../../src/modules/bookings/expiry.service';
import { CrmEmails } from '../../../src/modules/crm/emails';
import { PaymentStateMachine } from '../../../src/modules/payments/core/attempt-state';
import { LedgerService } from '../../../src/modules/payments/core/ledger.service';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff, signInStaffWithRecoveryCode } from '../../support/auth';
import { cleanBookingEvents, makeBookingFor, requestBody, staffCancel } from '../../support/bookings';
import { setCustomerCancellations } from '../../support/cancellations';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';
import { trip } from '../../support/trip';
import {
  PayingCustomer, SimAccount, acceptCurrentTerms, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sendWebhook, sim,
  simulatorAccount, gatewayEnds } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
let owner: Client & { userId: string };
let acc: SimAccount;

beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  const o = await createStaff(t, { owner: true });
  const cookie = await signInStaff(t, o);
  owner = {
    userId: o.id,
    get: (path: string) => t.http().get(path).set('Cookie', cookie),
    post: (path: string, body: object = {}) => t.http().post(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    patch: (path: string, body: object) => t.http().patch(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    put: (path: string, body: object) => t.http().put(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    delete: (path: string) => t.http().delete(path).set(STATE_HEADERS).set('Cookie', cookie),
  };
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
});
beforeEach(async () => {
  await resetGatewayHealth(t);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const toggleUrl = (packageId: string) => `/admin/catalogue/packages/${packageId}/instant-booking`;

/** The owner switches instant booking on or off through its route (step-up: signed in with TOTP just now). */
async function setInstant(packageId: string, enabled: boolean): Promise<void> {
  const cur = await owner.get(toggleUrl(packageId));
  const res = await owner.put(toggleUrl(packageId), { enabled, version: cur.body.version });
  if (res.status !== 200) throw new Error(`toggle failed: ${res.status} ${JSON.stringify(res.body)}`);
}

async function instantWorld(): Promise<PricedWorld> {
  const w = await pricedWorld(admin);
  await setInstant(w.pkg.id, true);
  return w;
}

interface Req {
  c: PayingCustomer;
  reference: string;
  bookingId: string;
}

/** A fresh customer's request on `w`, with the terms accepted. */
async function request(w: PricedWorld, opts: { acceptTerms?: boolean } = {}): Promise<Req> {
  const c = await payingCustomer(t);
  const res = await c.request(requestBody(w));
  if (res.status !== 201) throw new Error(`request failed: ${res.status} ${JSON.stringify(res.body)}`);
  const reference = res.body.reference as string;
  if (opts.acceptTerms !== false) await acceptCurrentTerms(t, c, reference);
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference } });
  return { c, reference, bookingId: b.id };
}

const booking = (id: string) => t.prisma.booking.findUniqueOrThrow({ where: { id } });
const paymentsOf = (bookingId: string) => t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
const lastPayment = async (bookingId: string) => (await paymentsOf(bookingId)).at(-1)!;
const held_ = (bookingId: string) => held(bookingId);
const held = async (bookingId: string) => (await t.prisma.inventoryClaim.findMany({ where: { bookingId }, select: { status: true, quantity: true, poolId: true } })).map((c) => `${c.poolId}:${c.status}:${c.quantity}`).sort();
const consumed = async (poolId: string) => (await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: poolId } })).consumed;
const outboxTypes = async (bookingId: string) => (await t.prisma.outboxEvent.findMany({ where: { aggregateId: bookingId, type: { startsWith: 'bookings.booking.' } }, orderBy: [{ occurredAt: 'asc' }, { aggregateVersion: 'asc' }], select: { type: true } })).map((e) => e.type);
const tasksOf = (sourcePrefix: string) => t.prisma.task.findMany({ where: { sourceRef: { startsWith: sourcePrefix } }, select: { title: true, sourceRef: true, status: true } });

/** Starts the deposit payment by card and collects it at the simulator; returns the payment row. */
async function payDeposit(r: Req, body: object = { method: 'card' }) {
  const res = await r.c.pay(r.reference, body);
  if (res.status !== 201) throw new Error(`pay failed: ${res.status} ${JSON.stringify(res.body)}`);
  return lastPayment(r.bookingId);
}
async function collect(paymentId: string, status: 'succeeded' | 'failed' = 'succeeded') {
  const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  sim.settle(acc.id, p.providerPaymentRef!, status);
  return deliver(t, acc, await eventFor(t, acc, paymentId, { status }));
}

describe('starting to pay a request (plan 10.4, section 5, steps 2 to 4)', () => {
  it('the_plan_says_what_the_start_answers (task 20.fix-2): under review nothing is offered, and a payment that ran out of time with its request cannot be finished', async () => {
    const r = await request(await instantWorld());
    await payDeposit(r);
    await t.prisma.task.create({ data: { title: 'Payment review (test)', entityType: 'Booking', entityId: r.bookingId, source: 'system', sourceRef: coverageLostTaskRef(r.bookingId) } });
    const plan = (await r.c.plan(r.reference)).body;
    expect([plan.instant, plan.payable, plan.notPayableReason, plan.liveAttempt.resumable]).toEqual([true, false, 'booking_payment_under_review', false]);
    expect((await r.c.pay(r.reference, { method: 'card' })).body.code).toBe('booking_payment_under_review');
    await t.prisma.task.updateMany({ where: { sourceRef: coverageLostTaskRef(r.bookingId) }, data: { status: 'done' } });
    expect((await r.c.plan(r.reference)).body).toMatchObject({ payable: true, liveAttempt: { resumable: true } });
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, r.bookingId);
    const late = await r.c.pay(r.reference, { method: 'card' });
    expect([late.status, late.body.code, late.body.reason]).toEqual([409, 'instant_booking_unavailable', 'request_expired']);
    expect((await r.c.plan(r.reference)).body.liveAttempt).toMatchObject({ status: 'requires_action', resumable: false });
  });

  // Task 20.4 (code review, point 2): a new attempt must end before the request stops holding its places. With less time
  // than that left, the payment already open is the only one the customer can finish: it is never closed for another.
  it('not_replaced_when_a_new_attempt_no_longer_fits (task 20.4): 409, nothing cancelled, and the open one can still be paid', async () => {
    const r = await request(await instantWorld());
    const first = await payDeposit(r);
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() + interval '30 minutes' WHERE id = $1::uuid`, r.bookingId);
    const cancels = sim.effectiveCancels(acc.id);
    const res = await r.c.pay(r.reference, { method: 'apple_pay', replaceLiveAttempt: true });
    expect([res.status, res.body.code, res.body.reason]).toEqual([409, 'instant_booking_unavailable', 'request_expired']);
    expect(sim.effectiveCancels(acc.id)).toBe(cancels);
    expect((await paymentsOf(r.bookingId)).map((p) => [p.id, p.status])).toEqual([[first.id, 'requires_action']]);
    // Task 20.fix-2 (B1): what checkout reads to say that one can still be finished.
    expect((await r.c.plan(r.reference)).body.liveAttempt).toMatchObject({ resumable: true });
    const again = await r.c.pay(r.reference, { method: 'card' });
    expect([again.status, again.body.nextAction?.type]).toEqual([201, 'redirect']);
    await collect(first.id);
    expect((await booking(r.bookingId)).status).not.toBe('requested');
    // With time enough it is replaced as always.
    const w = await request(await instantWorld());
    await payDeposit(w);
    expect((await w.c.pay(w.reference, { method: 'apple_pay', replaceLiveAttempt: true })).status).toBe(201);
    expect((await paymentsOf(w.bookingId)).map((p) => p.status)).toEqual(['cancelled', 'requires_action']);
  });

  it('instant_plan_view: an instant request is payable with the plan approval would make; a plain one is not', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const plan = await r.c.plan(r.reference);
    expect(plan.status).toBe(200);
    const b = await booking(r.bookingId);
    expect(plan.body).toMatchObject({ payable: true, instant: true, depositDueBy: null, manualIntent: null, liveAttempt: null, collectedMinor: '0' });
    expect(plan.body.items.map((i: { kind: string; amountMinor: string }) => [i.kind, i.amountMinor])).toEqual([['deposit', b.depositMinor.toString()], ['balance', (b.totalMinor - b.depositMinor).toString()]]);
    expect(plan.body.nextPayable).toEqual({ sequence: 1, amountMinor: b.depositMinor.toString() });
    expect(plan.body.methods.length).toBeGreaterThan(0);
    for (const m of plan.body.methods as string[]) expect(['card', 'apple_pay', 'google_pay']).toContain(m);

    const plain = await request(await pricedWorld(admin), { acceptTerms: false });
    expect((await plain.c.plan(plain.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_not_payable', items: [] });
  });

  it('instant_plan_view_not_eligible_is_not_payable: with no method that can confirm on its own, the request just waits', async () => {
    const w = await instantWorld();
    const r = await request(w);
    await onlyAccount(t, null);
    try {
      expect((await r.c.plan(r.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_not_payable' });
      const res = await r.c.pay(r.reference, { method: 'card' });
      expect([res.status, res.body.code]).toEqual([409, 'no_payment_method_available']);
      expect(await paymentsOf(r.bookingId)).toHaveLength(0);
    } finally {
      await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'active' } });
    }
  });

  it('instant_start_requires_terms', async () => {
    const r = await request(await instantWorld(), { acceptTerms: false });
    const res = await r.c.pay(r.reference, { method: 'card' });
    expect([res.status, res.body.code]).toEqual([409, 'terms_not_accepted']);
    expect(await paymentsOf(r.bookingId)).toHaveLength(0);
  });

  it('instant_start_rejected_leaves_request_untouched: instant booking off is a 409 with its reason and nothing written', async () => {
    const w = await instantWorld();
    const r = await request(w);
    await setInstant(w.pkg.id, false);
    const before = await booking(r.bookingId);
    const res = await r.c.pay(r.reference, { method: 'card' });
    expect([res.status, res.body.code]).toEqual([409, 'booking_not_payable']);
    const after = await booking(r.bookingId);
    expect([after.status, after.version]).toEqual(['requested', before.version]);
    expect(await paymentsOf(r.bookingId)).toHaveLength(0);
  });

  it('instant_booking_unavailable carries the reason: an expired request cannot be paid', async () => {
    const r = await request(await instantWorld());
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, r.bookingId);
    const res = await r.c.pay(r.reference, { method: 'card' });
    expect([res.status, res.body.code, res.body.details?.reason ?? res.body.reason]).toEqual([409, 'instant_booking_unavailable', 'request_expired']);
    expect(await paymentsOf(r.bookingId)).toHaveLength(0);
  });

  it('instant_attempt_must_end_before_the_request_expires: a request with less time left than an attempt lasts is not paid now', async () => {
    const r = await request(await instantWorld());
    // An attempt lasts 60 minutes by default; the request stops holding its stock in 30.
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() + interval '30 minutes' WHERE id = $1::uuid`, r.bookingId);
    expect((await r.c.plan(r.reference)).body).toMatchObject({ payable: false, notPayableReason: 'booking_not_payable' });
    const res = await r.c.pay(r.reference, { method: 'card' });
    expect([res.status, res.body.code, res.body.details?.reason ?? res.body.reason]).toEqual([409, 'instant_booking_unavailable', 'request_expired']);
    expect(await paymentsOf(r.bookingId)).toHaveLength(0);
    // With two hours left it can.
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() + interval '2 hours' WHERE id = $1::uuid`, r.bookingId);
    expect((await r.c.pay(r.reference, { method: 'card' })).status).toBe(201);
  });

  it('instant_start_rejects_client_amount and instant_manual_method_never_starts', async () => {
    const r = await request(await instantWorld());
    expect((await r.c.pay(r.reference, { method: 'card', amountMinor: '1' })).status).toBe(422);
    const manual = await r.c.pay(r.reference, { method: 'payid_transfer' });
    expect([manual.status, manual.body.code]).toEqual([409, 'no_payment_method_available']);
    expect(await paymentsOf(r.bookingId)).toHaveLength(0);
  });

  it('instant_attempt_amount_equals_snapshot_deposit: an attempt on the request, with no plan and the booking unchanged', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    const b = await booking(r.bookingId);
    expect([b.status, p.instantRequest, p.targetScheduleItemId, p.amountMinor, p.origin]).toEqual(['requested', true, null, b.depositMinor, 'collection']);
    expect(await t.prisma.paymentSchedule.count({ where: { bookingId: r.bookingId } })).toBe(0);
    // Paying again resumes the same attempt.
    const again = await r.c.pay(r.reference, { method: 'card' });
    expect(again.status).toBe(201);
    expect(await paymentsOf(r.bookingId)).toHaveLength(1);
  });

  it('instant_gateway_timeout_resumes_same_attempt: the request stays a request and a retry reuses the gateway object', async () => {
    const r = await request(await instantWorld());
    sim.queue(acc.id, 'timeout_after_create');
    const key = randomUUID();
    const first = await r.c.pay(r.reference, { method: 'card' }, key);
    expect([first.status, first.body.code]).toEqual([503, 'provider_unavailable']);
    expect((await booking(r.bookingId)).status).toBe('requested');
    const again = await r.c.pay(r.reference, { method: 'card' }, key);
    expect(again.status).toBe(201);
    const all = await paymentsOf(r.bookingId);
    expect(all).toHaveLength(1);
    expect(all[0]!.providerPaymentRef).toBe(sim.find(acc.id, { paymentId: all[0]!.id })!.ref);
    expect((await collect(all[0]!.id)).outcome).toBe('processed');
    expect((await booking(r.bookingId)).status).toBe('confirmed');
  });

  it('payment_link_on_requested_refused: staff cannot send a payment link for a request', async () => {
    const r = await request(await instantWorld());
    const res = await admin.post(`/admin/payments/bookings/${r.bookingId}/payment-links`, {});
    expect(res.status).toBe(409);
    expect(await t.prisma.paymentLink.count({ where: { bookingId: r.bookingId } })).toBe(0);
  });
});

describe('the money confirms the request (plan 10.4, section 5, step 6)', () => {
  it('instant_happy_path_confirms_on_signed_webhook: requested → approved → deposit_paid → confirmed in one transaction; stock untouched', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const claimsBefore = await held(r.bookingId);
    const pool = await consumed(w.roomPoolId);
    const p = await payDeposit(r);
    // Plan 10.4, 5.6 step 5: once approved, the usual overpayment check runs (and finds nothing to report).
    const check = vi.spyOn(PaymentStateMachine.prototype as unknown as { checkOverpayment: () => Promise<void> }, 'checkOverpayment');
    try {
      expect((await collect(p.id)).outcome).toBe('processed');
      expect(check).toHaveBeenCalledTimes(1);
    } finally {
      check.mockRestore();
    }
    const b = await booking(r.bookingId);
    expect([b.status, b.approvedInstantly, b.approvedAt !== null]).toEqual(['confirmed', true, true]);
    expect(await outboxTypes(r.bookingId)).toEqual(['bookings.booking.requested', 'bookings.booking.approved_instantly', 'bookings.booking.deposit_paid', 'bookings.booking.confirmed']);
    const plan = await t.prisma.paymentSchedule.findUniqueOrThrow({ where: { bookingId: r.bookingId }, include: { items: { where: { state: 'active' }, orderBy: { sequence: 'asc' } } } });
    expect([plan.version, plan.items[0]!.kind, plan.items[0]!.amountMinor]).toEqual([1, 'deposit', b.depositMinor]);
    // The money is the customer's funds, not an overpayment, and no task asks Oscar anything.
    expect((await r.c.plan(r.reference)).body).toMatchObject({ overpaidMinor: '0', collectedMinor: b.depositMinor.toString() });
    expect(await tasksOf(`payments:instant_review:${p.id}`)).toEqual([]);
    expect(await tasksOf(`payments:overpaid:${p.id}`)).toEqual([]);
    expect(await held(r.bookingId)).toEqual(claimsBefore);
    expect(await consumed(w.roomPoolId)).toBe(pool);
    const audit = await t.prisma.auditLog.findMany({ where: { entityId: r.bookingId, action: 'bookings.booking.status_changed' }, orderBy: { occurredAt: 'asc' } });
    expect(audit.map((a) => (a.changes as { _context: { event: string } })._context.event)).toEqual(['instant_approve', 'deposit_covered', 'auto_confirm']);
  });

  it('instant_approve_event_not_plain_approved_for_automations: no "approved" event, and the booking emails send nothing for it', async () => {
    const r = await request(await instantWorld());
    await collect((await payDeposit(r)).id);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: r.bookingId, type: 'bookings.booking.approved' } })).toBe(0);
    const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: r.bookingId, type: 'bookings.booking.approved_instantly' } });
    const before = await t.prisma.outboundEmail.count({ where: { dedupeKey: { startsWith: `booking:${r.bookingId}:` } } });
    await t.prisma.$transaction((tx) => t.app.get(CrmEmails).onBookingEvent({ id: ev.id, type: ev.type, payload: ev.payload, occurredAt: ev.occurredAt } as never, { tx } as never));
    expect(await t.prisma.outboundEmail.count({ where: { dedupeKey: { startsWith: `booking:${r.bookingId}:` } } })).toBe(before);
    expect(await t.prisma.outboundEmail.count({ where: { dedupeKey: `booking:${r.bookingId}:approved` } })).toBe(0);
  });

  it('instant_refresh_read_confirms: the return page refresh reads the gateway from the server and confirms', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    const res = await t.http().post(`/booking-requests/${r.reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', r.c.cookie).send({});
    expect([res.status, res.body.bookingStatus]).toEqual([200, 'confirmed']);
  });

  it('instant_pay_in_full_reaches_balance_paid', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r, { method: 'card', upToSequence: 2 });
    const b0 = await booking(r.bookingId);
    expect(p.amountMinor).toBe(b0.totalMinor);
    await collect(p.id);
    expect((await booking(r.bookingId)).status).toBe('balance_paid');
  });

  it('instant_duplicate_webhook_confirms_once: the same signed event twice approves and confirms once', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    const ev = await eventFor(t, acc, p.id);
    expect((await deliver(t, acc, ev)).outcome).toBe('processed');
    const second = await deliver(t, acc, ev);
    expect(second.status).toBe(200);
    // A second event of the same success (another id) changes nothing either.
    await deliver(t, acc, await eventFor(t, acc, p.id));
    expect(await outboxTypes(r.bookingId)).toEqual(['bookings.booking.requested', 'bookings.booking.approved_instantly', 'bookings.booking.deposit_paid', 'bookings.booking.confirmed']);
    expect(await t.prisma.ledgerTransaction.count({ where: { paymentId: p.id } })).toBe(1);
    expect(await t.prisma.paymentSchedule.count({ where: { bookingId: r.bookingId } })).toBe(1);
  });

  it('instant_duplicate_webhooks_concurrent_once: two events of the same success at once', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    const [a, b] = [await eventFor(t, acc, p.id), await eventFor(t, acc, p.id)];
    expect(a.eventId).not.toBe(b.eventId);
    await Promise.all([deliver(t, acc, a), deliver(t, acc, b)]);
    expect((await booking(r.bookingId)).status).toBe('confirmed');
    expect((await outboxTypes(r.bookingId)).filter((x) => x === 'bookings.booking.confirmed')).toHaveLength(1);
    expect(await t.prisma.paymentSchedule.count({ where: { bookingId: r.bookingId } })).toBe(1);
  });

  it('instant_out_of_order_failed_after_succeeded_ignored', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    await collect(p.id);
    await gatewayEnds(t, acc, p.id, 'failed');
    expect([(await booking(r.bookingId)).status, (await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status]).toEqual(['confirmed', 'succeeded']);
  });

  it('instant_unsigned_webhook_never_confirms: a forged event is refused and nothing changes', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    const forged = sim.paymentEvent('not-the-secret', { ref: p.providerPaymentRef!, status: 'succeeded', amountMinor: p.amountMinor, currency: p.currency, paymentId: p.id });
    const res = await sendWebhook(t, acc, forged);
    expect(res.status).not.toBe(200);
    expect((await booking(r.bookingId)).status).toBe('requested');
  });

  it('instant_return_params_never_confirm: what the browser says on its way back changes nothing', async () => {
    const r = await request(await instantWorld());
    await payDeposit(r);
    const page = await t.http().get(`/booking-requests/${r.reference}/payment-plan?status=succeeded&paid=true`).set('Cookie', r.c.cookie);
    expect(page.status).toBe(200);
    expect((await booking(r.bookingId)).status).toBe('requested');
  });

  it('instant_amount_mismatch_not_recorded: a gateway amount that is not ours approves nothing', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, p.id, { amountMinor: p.amountMinor - 1n }));
    expect((await booking(r.bookingId)).status).toBe('requested');
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).not.toBe('succeeded');
  });

  it('instant_coverage_failure_rolls_back_and_tasks: a failing approval undoes the recording and opens a task', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    const spy = vi.spyOn(t.app.get(BookingInstantApproval), 'approve').mockRejectedValueOnce(new Error('boom'));
    try {
      await expect(collect(p.id)).rejects.toMatchObject({ code: 'coverage_failed' });
    } finally {
      spy.mockRestore();
    }
    const b = await booking(r.bookingId);
    expect([b.status, b.approvedInstantly]).toEqual(['requested', false]);
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).not.toBe('succeeded');
    expect(await t.prisma.ledgerTransaction.count({ where: { paymentId: p.id } })).toBe(0);
    expect(await tasksOf(`payments:coverage_failed:${p.id}`)).toHaveLength(1);
  });
});

describe('when the request cannot be confirmed on its own (plan 10.4, D4, D5, D6 and A10)', () => {
  it('instant_failed_payment_stays_requested: a declined card leaves the request with Oscar, its stock held', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const claims = await held(r.bookingId);
    const p = await payDeposit(r);
    await collect(p.id, 'failed');
    const b = await booking(r.bookingId);
    expect([b.status, b.approvedInstantly]).toEqual(['requested', false]);
    expect(await held(r.bookingId)).toEqual(claims);
    expect((await r.c.plan(r.reference)).body).toMatchObject({ payable: true, instant: true, liveAttempt: null });
    // Oscar can now decline it as usual, or approve it.
    const ok = await admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: b.version, reason: 'No rooms' });
    expect(ok.status).toBe(200);
  });

  it('instant_live_attempt_blocks_decline_and_cancel, and instant_live_attempt_blocks_request_expiry', async () => {
    const w = await instantWorld();
    const r = await request(w);
    await payDeposit(r);
    const b = await booking(r.bookingId);
    const declined = await admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: b.version, reason: 'No rooms' });
    expect([declined.status, declined.body.code]).toEqual([409, 'payment_attempt_in_progress']);
    // The real cancellation quote, so the refusal is the live attempt's and nothing else's (staff and customer routes).
    const byStaff = await staffCancel(admin, r.bookingId, { version: b.version, reason: 'Changed plans' });
    expect([byStaff.status, byStaff.body.code]).toEqual([409, 'payment_attempt_in_progress']);
    await setCustomerCancellations(t, true);
    try {
      const quote = await t.http().get(`/account/bookings/${r.reference}/cancellation-quote`).set('Cookie', r.c.cookie);
      expect(quote.status).toBe(200);
      const byCustomer = await t.http().post(`/account/bookings/${r.reference}/cancel`).set(STATE_HEADERS).set('Cookie', r.c.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest: quote.body.quoteDigest });
      // A customer can never cancel a request online (task 6.4: only contracted states), so the live attempt is never
      // the reason there; the request and its stock stay as they are.
      expect([byCustomer.status, byCustomer.body.code]).toEqual([409, 'customer_cancellation_needs_staff']);
      expect((await booking(r.bookingId)).status).toBe('requested');
    } finally {
      await setCustomerCancellations(t, false);
    }
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, r.bookingId);
    await t.app.get(BookingExpiryService).run();
    expect((await booking(r.bookingId)).status).toBe('requested');
    expect((await held(r.bookingId)).every((c) => c.includes(':held:'))).toBe(true);
  });

  it('instant_success_not_eligible_tasks_oscar: switched off while paying, the money waits for Oscar; his approval then confirms', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const p = await payDeposit(r);
    await setInstant(w.pkg.id, false);
    expect((await collect(p.id)).outcome).toBe('processed');
    const b = await booking(r.bookingId);
    expect([b.status, b.approvedInstantly]).toEqual(['requested', false]);
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('succeeded');
    const tasks = await tasksOf(`payments:instant_review:${p.id}`);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.title).toBe(`Payment received for request ${r.reference}: review it`);
    expect(await outboxTypes(r.bookingId)).toEqual(['bookings.booking.requested']);
    const ok = await admin.post(`/admin/bookings/${r.bookingId}/approve`, { version: b.version });
    expect(ok.status).toBe(200);
    const after = await booking(r.bookingId);
    expect([after.status, after.approvedInstantly]).toEqual(['confirmed', false]);
    expect((await r.c.plan(r.reference)).body).toMatchObject({ overpaidMinor: '0' });
  });

  it('instant_after_toggle_off_and_autoconfirm_off_waits_for_oscar: with auto-confirmation off too, it stops at deposit paid', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const p = await payDeposit(r);
    await setInstant(w.pkg.id, false);
    const pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { autoConfirmOnDeposit: false, version: pkg.version })).status).toBe(200);
    await collect(p.id);
    const b = await booking(r.bookingId);
    expect(b.status).toBe('requested');
    expect(await admin.post(`/admin/bookings/${r.bookingId}/approve`, { version: b.version }).then((x) => x.status)).toBe(200);
    expect((await booking(r.bookingId)).status).toBe('deposit_paid');
  });

  it('instant_late_success_after_release_never_confirms: money after Oscar declined stays an overpayment, stock untouched', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const p = await payDeposit(r);
    await collect(p.id, 'failed');
    const b = await booking(r.bookingId);
    expect((await admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: b.version, reason: 'No rooms' })).status).toBe(200);
    const pool = await consumed(w.roomPoolId);
    const claims = await held(r.bookingId);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, p.id, { status: 'succeeded' }));
    const after = await booking(r.bookingId);
    expect([after.status, after.approvedInstantly]).toEqual(['declined', false]);
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('succeeded');
    expect(await consumed(w.roomPoolId)).toBe(pool);
    expect(await held(r.bookingId)).toEqual(claims);
    expect(await tasksOf(`payments:late_success:${p.id}`)).toHaveLength(1);
    expect(await tasksOf(`payments:overpaid:${p.id}`)).toHaveLength(1);
    expect(await tasksOf(`payments:instant_review:${p.id}`)).toHaveLength(0);
  });

  it('instant_late_success_after_expiry_never_confirms: money after the request expired stays an overpayment, stock untouched', async () => {
    const w = await instantWorld();
    const r = await request(w);
    const p = await payDeposit(r);
    await collect(p.id, 'failed');
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, r.bookingId);
    await t.app.get(BookingExpiryService).run();
    expect((await booking(r.bookingId)).status).toBe('expired');
    const pool = await consumed(w.roomPoolId);
    const claims = await held(r.bookingId);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, p.id, { status: 'succeeded' }));
    const after = await booking(r.bookingId);
    expect([after.status, after.approvedInstantly]).toEqual(['expired', false]);
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('succeeded');
    expect(await consumed(w.roomPoolId)).toBe(pool);
    expect(await held(r.bookingId)).toEqual(claims);
    expect(await tasksOf(`payments:late_success:${p.id}`)).toHaveLength(1);
    expect(await tasksOf(`payments:overpaid:${p.id}`)).toHaveLength(1);
  });

  it('instant_attempt_after_staff_approval_confirms_normally (and instant_success_vs_staff_approve_one_plan)', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    const b = await booking(r.bookingId);
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    const ev = await eventFor(t, acc, p.id);
    const [approved] = await Promise.all([admin.post(`/admin/bookings/${r.bookingId}/approve`, { version: b.version }), deliver(t, acc, ev)]);
    // Whoever won, one plan, one approval, and the booking is confirmed.
    expect(await t.prisma.paymentSchedule.count({ where: { bookingId: r.bookingId } })).toBe(1);
    const after = await booking(r.bookingId);
    if (approved.status !== 200) await deliver(t, acc, ev);
    const final = await booking(r.bookingId);
    expect(['confirmed']).toContain(final.status);
    expect((await outboxTypes(r.bookingId)).filter((x) => x === 'bookings.booking.approved' || x === 'bookings.booking.approved_instantly')).toHaveLength(1);
    expect(after.approvedInstantly).toBe(approved.status !== 200);
  });
});

describe('races (plan 10.4, section 6)', () => {
  /** The only two ends a race may have: confirmed by the instant approval, or a request with money waiting for Oscar. */
  async function expectAllowedEnd(r: Req, paymentId: string): Promise<'confirmed' | 'review'> {
    const b = await booking(r.bookingId);
    if (b.status === 'confirmed') {
      expect(b.approvedInstantly).toBe(true);
      return 'confirmed';
    }
    expect([b.status, b.approvedInstantly]).toEqual(['requested', false]);
    expect(await tasksOf(`payments:instant_review:${paymentId}`)).toHaveLength(1);
    return 'review';
  }
  const settle = async (paymentId: string) => {
    const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    return eventFor(t, acc, paymentId);
  };
  const noServerError = (statuses: number[]) => { for (const s of statuses) expect(s).toBeLessThan(500); };

  it('instant_success_vs_toggle_off_concurrent: confirmed, or a request waiting for Oscar; never a server error', async () => {
    for (let i = 0; i < 3; i++) {
      const w = await instantWorld();
      const r = await request(w);
      const p = await payDeposit(r);
      const ev = await settle(p.id);
      const v = (await owner.get(toggleUrl(w.pkg.id))).body.version;
      const [off, got] = await Promise.all([owner.put(toggleUrl(w.pkg.id), { enabled: false, version: v }), deliver(t, acc, ev)]);
      noServerError([off.status, got.status]);
      expect([off.status, got.outcome]).toEqual([200, 'processed']);
      await expectAllowedEnd(r, p.id);
    }
  });

  it('instant_success_vs_decline_concurrent: the decline is refused either way and the booking is confirmed', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await request(await instantWorld());
      const p = await payDeposit(r);
      const ev = await settle(p.id);
      const b = await booking(r.bookingId);
      const [declined, got] = await Promise.all([admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: b.version, reason: 'No rooms' }), deliver(t, acc, ev)]);
      noServerError([declined.status, got.status]);
      expect(declined.status).toBe(409);
      expect(['payment_attempt_in_progress', 'transition_not_allowed', 'version_conflict']).toContain(declined.body.code);
      expect(await expectAllowedEnd(r, p.id)).toBe('confirmed');
    }
  });

  it('instant_success_vs_request_expiry_concurrent: an expired request with money waits for Oscar, its stock held', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await request(await instantWorld());
      const p = await payDeposit(r);
      const ev = await settle(p.id);
      await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() + interval '50 milliseconds' WHERE id = $1::uuid`, r.bookingId);
      await new Promise((ok) => setTimeout(ok, 60));
      const [swept, got] = await Promise.all([t.app.get(BookingExpiryService).run(), deliver(t, acc, ev)]);
      noServerError([got.status]);
      expect(swept.failed).toBe(0);
      expect(await expectAllowedEnd(r, p.id)).toBe('review');
      // A later sweep does not expire it either: it holds money.
      expect((await t.app.get(BookingExpiryService).run()).failed).toBe(0);
      expect((await booking(r.bookingId)).status).toBe('requested');
      expect((await held(r.bookingId)).every((c) => c.includes(':held:'))).toBe(true);
    }
  });

  it('request_expiry_batch_not_filled_by_live_attempts: more than 100 blocked requests do not stop a due one from expiring', async () => {
    const w = await pricedWorld(admin);
    const blocked: string[] = [];
    for (let i = 0; i < 101; i++) {
      const { bookingId } = await makeBookingFor(t, w, undefined, new Date(Date.now() - 3 * 86_400_000));
      blocked.push(bookingId);
    }
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = ANY($1::uuid[])`, blocked);
    await t.prisma.$executeRawUnsafe(
      `INSERT INTO payments (id, "bookingId", currency, origin, "attemptNumber", "payerCustomerId", "providerAccountId", mode, "adapterKey", method, "amountMinor", status, "liveBookingId", "idempotencyKey", "pendingExpiresAt", "instantRequest", "updatedAt")
       SELECT gen_random_uuid(), b.id, b.currency, 'collection', 1, b."customerId", $2::uuid, 'test', 'simulator', 'card', 100, 'created', b.id, 'booking:' || b.id || ':attempt:1', now() + interval '1 hour', true, now()
       FROM bookings b WHERE b.id = ANY($1::uuid[])`, blocked, acc.id);
    // Due after all of them, so it comes last in the order.
    const { bookingId: due } = await makeBookingFor(t, w, undefined, new Date(Date.now() - 86_400_000));
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() - interval '1 second' WHERE id = $1::uuid`, due);
    const res = await t.app.get(BookingExpiryService).run();
    expect(res.failed).toBe(0);
    expect((await booking(due)).status).toBe('expired');
    expect(await t.prisma.booking.count({ where: { id: { in: blocked }, status: 'requested' } })).toBe(101);
    // Tidy up: the blocked attempts end, so other suites see no live attempts of these requests.
    await t.prisma.$executeRawUnsafe(`UPDATE payments SET status = 'failed', "liveBookingId" = NULL, "failureCode" = 'test', version = version + 1 WHERE "bookingId" = ANY($1::uuid[])`, blocked);
  });
});

describe('a request that holds money (plan 10.4, D13)', () => {
  /** An instant payment that could not confirm the request (switched off while paying): the request holds the money. */
  async function requestWithMoney() {
    const w = await instantWorld();
    const r = await request(w);
    const p = await payDeposit(r);
    await setInstant(w.pkg.id, false);
    expect((await collect(p.id)).outcome).toBe('processed');
    expect((await booking(r.bookingId)).status).toBe('requested');
    return { w, r, p: await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } }) };
  }
  const expireNowSql = (id: string) => t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, id);
  const openTask = (sourceRef: string) => t.prisma.task.findFirst({ where: { sourceRef, status: 'open' } });

  it('expired_request_with_money_can_only_be_declined: the task says decline and refund; the decline releases the places and the money is refundable', async () => {
    const { w, r, p } = await requestWithMoney();
    expect((await openTask(`payments:instant_review:${p.id}`))?.description).toContain('Approve it');
    await expireNowSql(r.bookingId);
    const res = await t.app.get(BookingExpiryService).run();
    expect(res.failed).toBe(0);
    expect(res.requestsHeldWithPayment).toBeGreaterThanOrEqual(1);
    expect((await booking(r.bookingId)).status).toBe('requested');
    // The task that offered to approve it is closed; the one left says what can still be done.
    expect(await openTask(`payments:instant_review:${p.id}`)).toBeNull();
    const held = await openTask(`bookings:expired_request_payment:${r.bookingId}`);
    expect(held?.title).toBe(`Expired request ${r.reference} holds a payment: decline and refund`);
    expect(held?.description).not.toContain('Approve');
    // Once per request: another sweep changes nothing.
    await t.app.get(BookingExpiryService).run();
    expect(await t.prisma.task.count({ where: { sourceRef: `bookings:expired_request_payment:${r.bookingId}` } })).toBe(1);
    // It can no longer be approved, and the sweep's own transition is refused with its code.
    const b = await booking(r.bookingId);
    expect((await admin.post(`/admin/bookings/${r.bookingId}/approve`, { version: b.version })).body.code).toBe('request_expired');
    await expect(t.prisma.$transaction((tx) => t.app.get(BookingStateMachine).transition(tx, r.bookingId, 'expire_request', { actor: { type: 'system', id: null } as never }))).rejects.toMatchObject({ code: 'request_holds_payment' });
    // Oscar declines it: 200, the places come back, and the money is an overpayment to refund.
    const pool = await consumed(w.roomPoolId);
    const declined = await admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: b.version, reason: 'Request expired' });
    expect(declined.status).toBe(200);
    expect((await booking(r.bookingId)).status).toBe('declined');
    expect((await held_(r.bookingId)).every((c) => c.includes(':released:'))).toBe(true);
    expect(await consumed(w.roomPoolId)).toBeLessThan(pool);
    expect(await openTask(`bookings:expired_request_payment:${r.bookingId}`)).toBeNull();
    expect((await openTask(`payments:overpaid:declined:${r.bookingId}`))?.title).toBe(`Overpayment on booking ${r.reference}`);
    const refundable = (await admin.get(`/admin/payments/bookings/${r.bookingId}/refunds`)).body.refundable as Array<{ paymentId: string; refundableMinor: string; blockedReason: string | null }>;
    expect(refundable.find((x) => x.paymentId === p.id)).toMatchObject({ refundableMinor: p.amountMinor.toString(), blockedReason: null });
  });

  it('disputed_money_in_another_currency (task 25.1): it is not taken from the money the request holds, so staff still get its task', async () => {
    const w = await instantWorld();
    const r = await request(w);
    // The first payment came in NZD and went back; the second, in AUD, could not confirm the request.
    const first = await payDeposit(r);
    sim.alterPayment(acc.id, first.providerPaymentRef!, { currency: 'NZD' });
    sim.settle(acc.id, first.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, first.id, { status: 'succeeded', currency: 'NZD' }))).outcome).toBe('processed');
    const back = sim.gatewayRefund(acc.id, first.providerPaymentRef!, first.amountMinor);
    expect((await deliver(t, acc, sim.refundEvent(acc.secret, acc.id, back.ref))).outcome).toBe('processed');
    const second = await payDeposit(r);
    await setInstant(w.pkg.id, false);
    expect((await collect(second.id)).outcome).toBe('processed');
    const d = sim.openDispute(acc.id, first.providerPaymentRef!, { withdrawn: true });
    expect((await deliver(t, acc, sim.disputeEvent(acc.secret, acc.id, d.ref))).outcome).toBe('processed');
    await expireNowSql(r.bookingId);
    expect((await t.app.get(BookingExpiryService).run()).failed).toBe(0);
    expect((await booking(r.bookingId)).status).toBe('requested');
    expect(await openTask(`bookings:expired_request_payment:${r.bookingId}`)).not.toBeNull();
  });

  it('request_holds_payment: the sweep leaves a request with money alone until the money is refunded, then it expires', async () => {
    const { r, p } = await requestWithMoney();
    await expireNowSql(r.bookingId);
    expect((await t.app.get(BookingExpiryService).run()).failed).toBe(0);
    expect((await booking(r.bookingId)).status).toBe('requested');
    const refund = await admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: p.version, purpose: 'overpayment_return', reason: 'Request not confirmed' }).set('Idempotency-Key', randomUUID());
    expect(refund.status).toBeLessThan(300);
    expect((await t.prisma.refund.findFirstOrThrow({ where: { paymentId: p.id } })).status).toBe('succeeded');
    const res = await t.app.get(BookingExpiryService).run();
    expect(res.failed).toBe(0);
    expect((await booking(r.bookingId)).status).toBe('expired');
    expect((await held_(r.bookingId)).every((c) => c.includes(':released:'))).toBe(true);
  });

  it('request_expiry_batch_not_filled_by_requests_with_money: more than limit × 5 of them do not stop a due one from expiring', async () => {
    const w = await pricedWorld(admin);
    const withMoney: string[] = [];
    for (let i = 0; i < 11; i++) withMoney.push((await makeBookingFor(t, w, undefined, new Date(Date.now() - 3 * 86_400_000))).bookingId);
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = ANY($1::uuid[])`, withMoney);
    await t.prisma.$executeRawUnsafe(
      `INSERT INTO payments (id, "bookingId", currency, origin, "attemptNumber", "payerCustomerId", "providerAccountId", mode, "adapterKey", method, "amountMinor", status, "liveBookingId", "idempotencyKey", "pendingExpiresAt", "instantRequest", "updatedAt")
       SELECT gen_random_uuid(), b.id, b.currency, 'collection', 1, b."customerId", $2::uuid, 'test', 'simulator', 'card', 100, 'created', b.id, 'booking:' || b.id || ':attempt:1', now() + interval '1 hour', true, now()
       FROM bookings b WHERE b.id = ANY($1::uuid[])`, withMoney, acc.id);
    await t.prisma.$executeRawUnsafe(`UPDATE payments SET status = 'succeeded', "providerPaymentRef" = 'sim_' || id::text, "succeededAt" = now(), "liveBookingId" = NULL, version = version + 1 WHERE "bookingId" = ANY($1::uuid[])`, withMoney);
    // Each payment posted to the ledger as a real one would be (an overpayment: a request has no plan), so the ledger
    // stays balanced for the suites that check it.
    const ledger = t.app.get(LedgerService);
    for (const p of await t.prisma.payment.findMany({ where: { bookingId: { in: withMoney } } })) {
      await t.prisma.$transaction((tx) => ledger.postPaymentSucceeded(tx, { id: p.bookingId, currency: p.currency }, { id: p.id, providerAccountId: p.providerAccountId, amountMinor: p.amountMinor, mode: p.mode }));
    }
    const { bookingId: due } = await makeBookingFor(t, w, undefined, new Date(Date.now() - 86_400_000));
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = now() - interval '1 second' WHERE id = $1::uuid`, due);
    const res = await t.app.get(BookingExpiryService).run(2);
    expect(res.failed).toBe(0);
    expect((await booking(due)).status).toBe('expired');
    expect(res.requestsHeldWithPayment).toBe(2);
    expect(await t.prisma.booking.count({ where: { id: { in: withMoney }, status: 'requested' } })).toBe(11);
    // Out of every later batch: decline them as Oscar would (the money then waits for a refund).
    for (const id of withMoney) {
      const b = await booking(id);
      expect((await admin.post(`/admin/bookings/${id}/decline`, { version: b.version, reason: 'Tidy up' })).status).toBe(200);
    }
  });
});

describe('stock (plan 10.4, section 7)', () => {
  it('inventory_never_negative_with_instant: two requests for the last room, one gets it and confirms; the pool never goes past its capacity', async () => {
    const w = await instantWorld();
    await t.prisma.$executeRawUnsafe(`UPDATE inventory_pools SET capacity = consumed + 1 WHERE id = $1::uuid`, w.roomPoolId);
    const [c1, c2] = [await payingCustomer(t), await payingCustomer(t)];
    const [a, b] = await Promise.all([c1.request(requestBody(w)), c2.request(requestBody(w))]);
    const won = [a, b].filter((x) => x.status === 201);
    expect(won).toHaveLength(1);
    expect([a, b].find((x) => x.status !== 201)!.status).toBe(409);
    const winner = a.status === 201 ? c1 : c2;
    const reference = won[0]!.body.reference as string;
    await acceptCurrentTerms(t, winner, reference);
    const bookingId = (await t.prisma.booking.findUniqueOrThrow({ where: { reference } })).id;
    await collect((await payDeposit({ c: winner, reference, bookingId })).id);
    expect((await booking(bookingId)).status).toBe('confirmed');
    const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.roomPoolId } });
    expect(pool.consumed).toBe(pool.capacity);
  });
});

describe('instant booking in the panel (plan 10.4, section 10)', () => {
  it('instant_toggle_owner_step_up_only: no permission, a non-owner with the permission, or an owner whose session has no TOTP check are refused', async () => {
    const w = await pricedWorld(admin);
    const v = (await admin.get(toggleUrl(w.pkg.id))).body;
    expect(v).toMatchObject({ enabled: false, changedAt: null, autoConfirmOnDeposit: true, depositConfigured: true });
    const nobody = await staffClient(t, CATALOGUE_AND_PRICING.filter((k) => k !== 'catalogue.package.setInstantBooking'));
    expect((await nobody.put(toggleUrl(w.pkg.id), { enabled: true, version: v.version })).status).toBe(403);
    const withPermission = await staffClient(t, CATALOGUE_AND_PRICING);
    expect(CATALOGUE_AND_PRICING).toContain('catalogue.package.setInstantBooking');
    const r1 = await withPermission.put(toggleUrl(w.pkg.id), { enabled: true, version: v.version });
    expect([r1.status, r1.body.code]).toEqual([403, 'owner_only']);
    const o = await createStaff(t, { owner: true });
    // Task fix-owner-step-up (requirement change, 2026-12-06): the toggle is not a critical permission, so an owner's old
    // sign-in check now covers it; only a session that never passed a TOTP check (recovery-code sign-in) is asked.
    const cookie = await signInStaffWithRecoveryCode(t, o);
    const r2 = await t.http().put(toggleUrl(w.pkg.id)).set(STATE_HEADERS).set('Cookie', cookie).send({ enabled: true, version: v.version });
    expect([r2.status, r2.body.code]).toEqual([403, 'step_up_required']);
    expect((await t.prisma.package.findUniqueOrThrow({ where: { id: w.pkg.id } })).instantBooking).toBe(false);
  });

  it('instant_toggle_never_through_an_api_key: the permission cannot be a scope, and a key with the package scopes is refused', async () => {
    const flag = await t.prisma.featureFlag.findUnique({ where: { key: 'module.integrations' } });
    await t.prisma.featureFlag.update({ where: { key: 'module.integrations' }, data: { enabled: true } });
    try {
      const o = await createStaff(t, { owner: true });
      const cookie = await signInStaff(t, o);
      const refused = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', cookie).send({ name: 'x', scopes: ['catalogue.package.setInstantBooking'] });
      expect(refused.status).toBe(422);
      const key = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', cookie).send({ name: 'x', scopes: ['catalogue.package.read', 'catalogue.package.manage'] });
      expect(key.status).toBe(201);
      const w = await pricedWorld(admin);
      const v = (await owner.get(toggleUrl(w.pkg.id))).body.version;
      const res = await t.http().put(toggleUrl(w.pkg.id)).set('Authorization', `Bearer ${key.body.token}`).send({ enabled: true, version: v });
      expect(res.status).toBe(403);
      expect((await t.prisma.package.findUniqueOrThrow({ where: { id: w.pkg.id } })).instantBooking).toBe(false);
    } finally {
      if (flag) await t.prisma.featureFlag.update({ where: { key: 'module.integrations' }, data: { enabled: flag.enabled } });
    }
  });

  it('instant_toggle_audited and instant_toggle_version_conflict_409', async () => {
    const w = await pricedWorld(admin);
    const v = (await owner.get(toggleUrl(w.pkg.id))).body.version as number;
    expect((await owner.put(toggleUrl(w.pkg.id), { enabled: true, version: v - 1 })).body.code).toBe('version_conflict');
    const on = await owner.put(toggleUrl(w.pkg.id), { enabled: true, version: v, reason: 'Card payments verified' });
    expect(on.status).toBe(200);
    expect(on.body.enabled).toBe(true);
    expect(on.body.changedAt).toBeTruthy();
    const row = await t.prisma.package.findUniqueOrThrow({ where: { id: w.pkg.id } });
    expect(row.instantBookingChangedById).toBe(owner.userId);
    const logs = await t.prisma.auditLog.findMany({ where: { entityId: w.pkg.id, action: 'catalogue.package.instant_booking_changed' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.changes).toMatchObject({ instantBooking: { before: false, after: true } });
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: w.pkg.id, type: 'catalogue.package.instant_booking_changed' } })).toBe(1);
  });

  it('instant_toggle_requires_auto_confirm and auto_confirm_off_blocked_while_instant (with the CHECK as a net)', async () => {
    const w = await pricedWorld(admin);
    let pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { autoConfirmOnDeposit: false, version: pkg.version })).status).toBe(200);
    let v = (await owner.get(toggleUrl(w.pkg.id))).body.version;
    expect((await owner.put(toggleUrl(w.pkg.id), { enabled: true, version: v })).body.code).toBe('instant_booking_needs_auto_confirm');
    pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { autoConfirmOnDeposit: true, version: pkg.version })).status).toBe(200);
    v = (await owner.get(toggleUrl(w.pkg.id))).body.version;
    expect((await owner.put(toggleUrl(w.pkg.id), { enabled: true, version: v })).status).toBe(200);
    pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { autoConfirmOnDeposit: false, version: pkg.version })).body.code).toBe('instant_booking_needs_auto_confirm');
    await expect(t.prisma.$executeRawUnsafe(`UPDATE packages SET "autoConfirmOnDeposit" = false WHERE id = $1::uuid`, w.pkg.id)).rejects.toThrow(/packages_instant_booking_owner/);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE packages SET "instantBookingChangedById" = NULL WHERE id = $1::uuid`, w.pkg.id)).rejects.toThrow(/packages_instant_booking_owner/);
  });

  it('package_create_rejects_instant_booking and package_update_rejects_instant_booking (422)', async () => {
    const w = await pricedWorld(admin);
    const pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { instantBooking: true, version: pkg.version })).status).toBe(422);
    const created = await admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, {
      slug: `p-${randomUUID().slice(0, 8)}`, name: { 'en-AU': 'Weekend' }, checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, instantBooking: true,
    });
    expect(created.status).toBe(422);
    expect((await t.prisma.package.findUniqueOrThrow({ where: { id: w.pkg.id } })).instantBooking).toBe(false);
  });

  it('duplicate_package_never_copies_instant', async () => {
    const w = await instantWorld();
    const res = await admin.post(`/admin/catalogue/packages/${w.pkg.id}/duplicate`, { targetEditionId: w.edition.id, slug: `copy-${randomUUID().slice(0, 8)}`, checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue });
    expect(res.status).toBeLessThan(300);
    const copy = await t.prisma.package.findUniqueOrThrow({ where: { id: res.body.id } });
    expect([copy.instantBooking, copy.instantBookingChangedAt]).toEqual([false, null]);
  });

  it('public_package_has_no_instant_booking', async () => {
    const w = await instantWorld();
    const res = await t.http().get(`/catalogue/races/${w.race.slug}/editions/${w.edition.year}/packages/${w.pkg.slug}`);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('instantBooking');
    expect(JSON.stringify(res.body)).not.toContain('instantBooking');
  });

  it('instant_confirmation_warning: the panel lists the methods that can confirm on their own', async () => {
    const res = await admin.get('/admin/payments/instant-confirmation');
    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('AUD');
    expect((res.body.methods as Array<{ method: string }>).map((m) => m.method)).toContain('card');
  });
});

describe('database nets (plan 10.4, section 3)', () => {
  it('approved_instantly_trigger_guard: only on requested → approved, and never cleared', async () => {
    const r = await request(await instantWorld());
    await expect(t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvedInstantly" = true WHERE id = $1::uuid`, r.bookingId)).rejects.toThrow(/approvedInstantly is set only/);
    await collect((await payDeposit(r)).id);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvedInstantly" = false WHERE id = $1::uuid`, r.bookingId)).rejects.toThrow(/approvedInstantly is set only/);
  });

  it('instant_request_payment_guards: never changes, only on a request, never with a plan item', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE payments SET "instantRequest" = false WHERE id = $1::uuid`, p.id)).rejects.toThrow(/instantRequest never changes/);
    await collect(p.id);
    await expect(t.prisma.$executeRawUnsafe(
      `INSERT INTO payments (id, "bookingId", currency, origin, "attemptNumber", "payerCustomerId", "providerAccountId", mode, "adapterKey", method, "amountMinor", status, "idempotencyKey", "pendingExpiresAt", "instantRequest", "updatedAt")
       SELECT gen_random_uuid(), b.id, b.currency, 'collection', 9, b."customerId", $2::uuid, 'test', 'simulator', 'card', 100, 'created', 'booking:' || b.id || ':attempt:9', now() + interval '1 hour', true, now() FROM bookings b WHERE b.id = $1::uuid`, r.bookingId, acc.id,
    )).rejects.toThrow(/only started on a booking request/);
  });
});

describe('a deposit the gateway collected for another amount (task 22.2)', () => {
  it('never_confirms_a_request_on_its_own: the money waits; staff accept it and approve, and then it counts', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.alterPayment(acc.id, p.providerPaymentRef!, { amountMinor: p.amountMinor + 1n });
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, p.id, { amountMinor: p.amountMinor + 1n }))).outcome).toBe('processed');
    expect(await lastPayment(r.bookingId)).toMatchObject({ status: 'succeeded', amountMinor: p.amountMinor + 1n, liveBookingId: null });
    expect((await booking(r.bookingId)).status).toBe('requested');
    expect((await tasksOf(`payments:instant_review:${p.id}`))).toEqual([]);
    const { mismatches } = (await admin.get(`/admin/payments/bookings/${r.bookingId}/refunds`)).body;
    expect((await admin.post(`/admin/payments/payments/${p.id}/mismatch/accept`, { version: mismatches[0].version })).status).toBe(200);
    expect((await booking(r.bookingId)).status).toBe('requested');
    const ok = await admin.post(`/admin/bookings/${r.bookingId}/approve`, { version: (await booking(r.bookingId)).version });
    expect(ok.status).toBe(200);
    expect((await booking(r.bookingId)).status).toBe('confirmed');
    expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [r.bookingId] })).toEqual([]);
  });

  it('a_request_does_not_run_out_with_money_on_hold, whatever its currency: it waits for staff, who decline it, and the money goes back', async () => {
    const r = await request(await instantWorld());
    const p = await payDeposit(r);
    sim.alterPayment(acc.id, p.providerPaymentRef!, { currency: 'NZD' });
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, p.id, { currency: 'NZD' }))).outcome).toBe('processed');
    expect((await r.c.plan(r.reference)).body).toMatchObject({ payable: false, notPayableReason: 'payment_being_checked' });
    expect((await r.c.pay(r.reference, { method: 'card' })).body.code).toBe('payment_being_checked');
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE id = $1::uuid`, r.bookingId);
    expect((await t.app.get(BookingExpiryService).run()).failed).toBe(0);
    expect((await booking(r.bookingId)).status).toBe('requested');
    await expect(t.prisma.$transaction((tx) => t.app.get(BookingStateMachine).transition(tx, r.bookingId, 'expire_request', { actor: { type: 'system', id: null } as never }))).rejects.toMatchObject({ code: 'request_holds_payment' });
    const mine = () => t.prisma.task.findMany({ where: { sourceRef: { in: [`bookings:expired_request_payment:${r.bookingId}`, `payments:mismatch:${p.id}`] }, status: 'open' }, orderBy: { sourceRef: 'asc' }, select: { sourceRef: true } });
    expect((await mine()).map((x) => x.sourceRef)).toEqual([`bookings:expired_request_payment:${r.bookingId}`, `payments:mismatch:${p.id}`]);
    expect((await admin.post(`/admin/bookings/${r.bookingId}/decline`, { version: (await booking(r.bookingId)).version, reason: 'Request expired' })).status).toBe(200);
    expect((await mine()).map((x) => x.sourceRef)).toEqual([`payments:mismatch:${p.id}`]);
    const ref = sim.gatewayRefund(acc.id, p.providerPaymentRef!, p.amountMinor).ref;
    expect((await deliver(t, acc, sim.refundEvent(acc.secret, acc.id, ref))).outcome).toBe('processed');
    expect(await mine()).toEqual([]);
    expect((await booking(r.bookingId)).status).toBe('declined');
    expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [r.bookingId] })).toEqual([]);
  });
});
