// Task 23.8 (plan docs/plans/23.8-refund-undone-by-gateway.md): a refund the gateway made and later undid. The customer
// does not have the money, so staff get one task; a refund that goes out after all is never paid twice; and the daily
// reconciliation finds what no webhook told. Through the API and the simulator, failures first.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderAccountsService } from '../../../src/modules/payments/core/accounts.service';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { AppRefundsService } from '../../../src/modules/payments/core/app-refunds.service';
import { formatMinor } from '../../../src/modules/payments/core/format';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { ProviderError } from '../../../src/modules/payments/core/provider';
import type { ProviderRefund } from '../../../src/modules/payments/core/provider';
import { ReceiptsService } from '../../../src/modules/payments/core/receipts.service';
import { ReconciliationService, reconciliationTaskRef } from '../../../src/modules/payments/core/reconciliation.service';
import { PaymentRefundStateMachine } from '../../../src/modules/payments/core/refunds.service';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { TasksService } from '../../../src/platform/common/tasks/tasks.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, requestBody, staffCancel } from '../../support/bookings';
import { activePolicy, assignPolicy, pct, setCustomerCancellations } from '../../support/cancellations';
import { Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { connect, ledgerOf } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, SimAccount, acceptCurrentTerms, approvedBooking, cleanPayments, deliver, eventFor, gatewayEnds, onlyAccount, payingCustomer, paymentsStaff, sendWebhook, sim, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
let desk: Client;
let c: PayingCustomer;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  desk = await staffClient(t, ['common.task.read', 'common.task.write', 'common.task.manageAutomated']);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const undoneRef = (id: string) => `payments:refund_reversed:${id}`;
const failedRef = (id: string) => `payments:refund_failed:${id}`;
const reviewRef = (id: string) => `payments:refund_review:${id}`;

const bookingStatus = async (id: string) => (await t.prisma.booking.findUniqueOrThrow({ where: { id } })).status;
const refundRow = (id: string) => t.prisma.refund.findUniqueOrThrow({ where: { id } });
const paymentRow = (id: string) => t.prisma.payment.findUniqueOrThrow({ where: { id } });
const lastPayment = async (bookingId: string) => (await t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'desc' } }))[0]!;
const tasksOf = (refundId: string) => t.prisma.task.findMany({ where: { entityId: refundId }, orderBy: { createdAt: 'asc' } });
const openOf = async (refundId: string) => (await tasksOf(refundId)).filter((x) => x.status === 'open' && !x.deletedAt).map((x) => x.sourceRef);
const openTask = async (refundId: string, sourceRef: string) => (await tasksOf(refundId)).find((x) => x.sourceRef === sourceRef && x.status === 'open')!;
const checkLedger = (bookingId: string) => t.app.get(PaymentLedgerCheckService).check({ bookingIds: [bookingId] });
const keysOf = async (bookingId: string, refundId: string) => (await ledgerOf(t, bookingId)).map((x) => x.idempotencyKey).filter((k) => k.startsWith(`refund:${refundId}:`));
const postedAndReversed = (id: string) => [`refund:${id}:succeeded`, `refund:${id}:reversed`];
const refundEvent = (ref: string, over: Parameters<typeof sim.refundEvent>[3] = {}) => sim.refundEvent(acc.secret, acc.id, ref, over);
const notify = async (ref: string) => (await deliver(t, acc, refundEvent(ref))).outcome;
const refunds = async (bookingId: string) => (await admin.get(`/admin/payments/bookings/${bookingId}/refunds`)).body.refundable as Array<{ paymentId: string; refundableMinor: string; blockedReason: string | null; cancellationRefundableMinor: string | null }>;
const ask = async (paymentId: string, purpose = 'overpayment_return') =>
  admin.post(`/admin/payments/payments/${paymentId}/refunds`, { paymentVersion: (await paymentRow(paymentId)).version, purpose, reason: 'Money to give back' }).set('Idempotency-Key', randomUUID());
/** What the simulated gateway holds of a refund, to be changed as only a gateway can. */
type SimRefund = { ref: string; paymentRef: string; status: string; amount: { amountMinor: bigint; currency: string }; refundId?: string };
const atGateway = (ref: string) => (sim as unknown as { world: { account(id: string): { refunds: Map<string, SimRefund> } } }).world.account(acc.id).refunds.get(ref)!;
const sentFor = (paymentRef: string) => [...(sim as unknown as { world: { account(id: string): { refunds: Map<string, SimRefund> } } }).world.account(acc.id).refunds.values()].filter((r) => r.paymentRef === paymentRef);

const reconcile = async () => (await t.app.get(ReconciliationService).runAccount(acc.id, { now: new Date(Date.now() + 2 * 3_600_000) }))!;
const about = (run: { differences: Array<{ entityId: string; code: string }> }, id: string) => run.differences.filter((d) => d.entityId === id).map((d) => d.code);
const genericTasks = (refundId: string) => t.prisma.task.count({ where: { sourceRef: reconciliationTaskRef('refund_status_differs', refundId) } });

async function settled(paymentId: string) {
  const { amount } = sim.settle(acc.id, (await paymentRow(paymentId)).providerPaymentRef!, 'succeeded');
  expect((await deliver(t, acc, await eventFor(t, acc, paymentId, { ...amount }))).outcome).toBe('processed');
  return paymentRow(paymentId);
}
async function started() {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  return { reference, bookingId, p: await lastPayment(bookingId) };
}
const cancel = async (bookingId: string, operatorCancelled?: boolean) => {
  const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
  expect((await staffCancel(admin, bookingId, { version, reason: 'Trip off', ...(operatorCancelled ? { operatorCancelled } : {}) })).status).toBe(200);
};
/** A cancelled booking whose payment went through afterwards: all of it is an overpayment. */
async function cancelledWithMoney() {
  const s = await started();
  await cancel(s.bookingId);
  return { ...s, p: await settled(s.p.id) };
}
/** A live booking paid twice: `p` owns the overpayment. */
async function paidTwice() {
  const s = await started();
  await gatewayEnds(t, acc, s.p.id, 'failed');
  expect((await c.pay(s.reference, { method: 'card' })).status).toBe(201);
  const other = await settled((await lastPayment(s.bookingId)).id);
  return { ...s, p: await settled(s.p.id), other };
}
/** A paid booking we called off: everything goes back as its cancellation refund. */
async function calledOff() {
  const s = await started();
  const p = await settled(s.p.id);
  await cancel(s.bookingId, true);
  return { ...s, p: await paymentRow(p.id) };
}
/** A booking paid in full under a policy that keeps a tenth, whatever the day. */
async function underPolicy() {
  const w = await pricedWorld(admin);
  const policy = await activePolicy(admin, [pct(0, 1000)]);
  await assignPolicy(admin, w.pkg.id, policy.id);
  const res = await c.request(requestBody(w, { cancellationPolicy: policy }));
  expect(res.status).toBe(201);
  const reference = res.body.reference as string;
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference } });
  expect((await admin.post(`/admin/bookings/${b.id}/approve`, { version: b.version })).status).toBe(200);
  await acceptCurrentTerms(t, c, reference);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  return { reference, bookingId: b.id, p: await settled((await lastPayment(b.id)).id) };
}
async function appRefund(paymentId: string, purpose?: string) {
  const r = await ask(paymentId, purpose);
  expect([r.status, r.body.status], JSON.stringify(r.body)).toEqual([201, 'succeeded']);
  return { id: r.body.id as string, ref: r.body.providerRefundRef as string, amountMinor: BigInt(r.body.amountMinor as string) };
}
async function siteRefund(p: { providerPaymentRef: string | null }, amountMinor: bigint, status?: 'pending' | 'failed') {
  const { ref } = sim.gatewayRefund(acc.id, p.providerPaymentRef!, amountMinor, status);
  expect(await notify(ref)).toBe('processed');
  const row = await t.prisma.refund.findFirstOrThrow({ where: { providerAccountId: acc.id, providerRefundRef: ref } });
  return { id: row.id, ref, amountMinor };
}
/** The bank sends the money back to the gateway, which says so. */
async function undo(r: { ref: string }, how: 'failed' | 'cancelled' = 'failed') {
  sim.settleRefund(acc.id, r.ref, how);
  expect(await notify(r.ref)).toBe('processed');
}
async function wentOut(r: { ref: string }) {
  sim.settleRefund(acc.id, r.ref, 'succeeded');
  expect(await notify(r.ref)).toBe('processed');
}
/** Its last change was 36 days ago: out of what the daily reconciliation looks back at. */
async function longAgo(refundId: string) {
  const db = await connect('owner');
  await db.query(`UPDATE refunds SET "updatedAt" = now() - interval '36 days' WHERE id = $1::uuid`, [refundId]);
  await db.end();
}
async function bankTakes(p: { providerPaymentRef: string | null }, amountMinor?: bigint) {
  const d = sim.openDispute(acc.id, p.providerPaymentRef!, { withdrawn: true, ...(amountMinor ? { amountMinor } : {}) });
  expect((await deliver(t, acc, sim.disputeEvent(acc.secret, acc.id, d.ref))).outcome).toBe('processed');
}
const closeByHand = async (refundId: string, sourceRef: string) => {
  const task = await openTask(refundId, sourceRef);
  const res = await desk.patch(`/admin/tasks/${task.id}`, { version: task.version, status: 'done', reason: 'Settled with the customer' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

describe('a refund undone after it succeeded leaves one task (criterion 1)', () => {
  for (const [name, world, purpose, after] of [
    ['a cancelled booking', cancelledWithMoney, 'overpayment_return', 'cancelled'],
    ['a live booking paid twice', paidTwice, 'overpayment_return', null],
    ['a cancellation refund', calledOff, 'cancellation', 'cancelled'],
  ] as const) {
    it(`from the app, ${name}: what happened, how much, and what to do`, async () => {
      const { reference, bookingId, p } = await world();
      const before = await bookingStatus(bookingId);
      const r = await appRefund(p.id, purpose);
      if (after) expect(await bookingStatus(bookingId)).toBe('refunded');
      await undo(r, purpose === 'cancellation' ? 'cancelled' : 'failed');
      expect((await refundRow(r.id)).status).toBe('reversed');
      expect(await bookingStatus(bookingId)).toBe(after ?? before);
      expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
      const task = await openTask(r.id, undoneRef(r.id));
      expect(task).toMatchObject({ source: 'system', entityType: 'Refund', title: `Refund undone by the payment gateway on booking ${reference}: the customer does not have the money` });
      for (const words of [formatMinor(r.amountMinor, 'AUD'), 'has NOT received it', 'still owed', 'refund it again', 'Refund reversal note']) expect(task.description).toContain(words);
      expect(task.description).not.toMatch(/@|\+61|gateway's own site|same amount/);
      expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
      expect(await checkLedger(bookingId)).toEqual([]);
      // It can really be refunded again from there, whole.
      const row = (await refunds(bookingId)).find((x) => x.paymentId === p.id)!;
      expect([row.blockedReason, purpose === 'cancellation' ? row.cancellationRefundableMinor : row.refundableMinor]).toEqual([null, r.amountMinor.toString()]);
    });
  }

  for (const [name, world] of [['a cancelled booking', cancelledWithMoney], ['a live booking paid twice', paidTwice]] as const) {
    it(`at the gateway's own site, ${name}: the task says so, asks first whether it was repeated there, and replaces the one that said it was made`, async () => {
      const { bookingId, p } = await world();
      const r = await siteRefund(p, p.amountMinor);
      expect(await openOf(r.id)).toEqual([`payments:external_refund:${r.id}`]);
      await undo(r);
      expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
      const { description } = await openTask(r.id, undoneRef(r.id));
      for (const words of [formatMinor(r.amountMinor, 'AUD'), "gateway's own site", 'already repeated there', 'still owed', 'has NOT received it']) expect(description).toContain(words);
      expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
      expect(await checkLedger(bookingId)).toEqual([]);
    });
  }

  it('if its task cannot be written nothing is applied, and the event does it all when it is tried again', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    const w = refundEvent(r.ref);
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const { id } = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    const tasks = t.app.get(TasksService);
    const real = tasks.createSystemIn.bind(tasks);
    const spy = vi.spyOn(tasks, 'createSystemIn').mockImplementation((tx, input, opts) => (input.sourceRef === undoneRef(r.id) ? Promise.reject(new Error('database went away')) : real(tx, input, opts)));
    try {
      await expect(t.app.get(PaymentWebhooksService).process(id)).rejects.toBeTruthy();
    } finally {
      spy.mockRestore();
    }
    expect([(await refundRow(r.id)).status, await bookingStatus(bookingId)]).toEqual(['succeeded', 'refunded']);
    expect(await keysOf(bookingId, r.id)).toEqual([`refund:${r.id}:succeeded`]);
    expect(await t.app.get(PaymentWebhooksService).process(id)).toBe('processed');
    expect((await refundRow(r.id)).status).toBe('reversed');
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
  });
});

describe('repeated, at once and out of order (criterion 2)', () => {
  it('the same event again, others like it, and two at once: one task, each movement posted once', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    const w = refundEvent(r.ref);
    const both = await Promise.all([deliver(t, acc, w), deliver(t, acc, refundEvent(r.ref))]);
    expect(both.map((x) => x.outcome)).toEqual(['processed', 'processed']);
    expect((await sendWebhook(t, acc, w)).body.duplicate).toBe(true);
    expect(await notify(r.ref)).toBe('processed');
    // A late one that still says "succeeded": the gateway says failed, and that is what counts.
    expect((await deliver(t, acc, refundEvent(r.ref, { status: 'succeeded' }))).outcome).toBe('processed');
    expect((await refundRow(r.id)).status).toBe('reversed');
    expect((await tasksOf(r.id)).map((x) => [x.sourceRef, x.status])).toEqual([[undoneRef(r.id), 'open']]);
    expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
    expect(await checkLedger(bookingId)).toEqual([]);
  });

  it('failed before succeeded, from the app: failed with its task, and nothing in the ledger', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    sim.queueRefund(acc.id, 'pending');
    const res = await ask(p.id);
    expect(res.body.status).toBe('pending');
    const r = { id: res.body.id as string, ref: res.body.providerRefundRef as string };
    const made = refundEvent(r.ref, { status: 'succeeded' });
    await undo(r);
    expect((await deliver(t, acc, made)).outcome).toBe('processed');
    expect((await refundRow(r.id)).status).toBe('failed');
    expect(await openOf(r.id)).toEqual([failedRef(r.id)]);
    expect(await keysOf(bookingId, r.id)).toEqual([]);
  });

  it("failed before succeeded, at the gateway's own site: one task, and it does not say the refund was made", async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await siteRefund(p, p.amountMinor, 'failed');
    expect((await deliver(t, acc, refundEvent(r.ref, { status: 'succeeded' }))).outcome).toBe('processed');
    expect((await refundRow(r.id)).status).toBe('failed');
    expect((await tasksOf(r.id)).map((x) => [x.sourceRef, x.status])).toEqual([[failedRef(r.id), 'open']]);
    const { description } = await openTask(r.id, failedRef(r.id));
    for (const words of [formatMinor(p.amountMinor, 'AUD'), "gateway's own site", 'already repeated there', 'still owed']) expect(description).toContain(words);
    expect(await keysOf(bookingId, r.id)).toEqual([]);
  });

  it("in progress at the gateway's own site, then failed: its task is replaced", async () => {
    const { p } = await cancelledWithMoney();
    const r = await siteRefund(p, p.amountMinor, 'pending');
    expect(await openOf(r.id)).toEqual([`payments:external_refund:${r.id}`]);
    await undo(r);
    expect(await openOf(r.id)).toEqual([failedRef(r.id)]);
  });
});

describe('how the task closes', () => {
  it('a later refund from the app that covers it closes it; if that one is undone too, it has its own', async () => {
    const { bookingId, p } = await calledOff();
    const first = await appRefund(p.id, 'cancellation');
    await undo(first);
    const second = await appRefund(p.id, 'cancellation');
    expect([await openOf(first.id), await openOf(second.id)]).toEqual([[], []]);
    expect(await bookingStatus(bookingId)).toBe('refunded');
    await undo(second);
    expect([await openOf(first.id), await openOf(second.id)]).toEqual([[], [undoneRef(second.id)]]);
    expect(await checkLedger(bookingId)).toEqual([]);
  });

  it('two undone refunds given back in one: both close', async () => {
    const { p } = await cancelledWithMoney();
    const a = await siteRefund(p, 100n);
    const b = await siteRefund(p, p.amountMinor - 100n);
    await undo(a);
    await undo(b);
    expect([await openOf(a.id), await openOf(b.id)]).toEqual([[undoneRef(a.id)], [undoneRef(b.id)]]);
    expect((await appRefund(p.id)).amountMinor).toBe(p.amountMinor);
    expect([await openOf(a.id), await openOf(b.id)]).toEqual([[], []]);
  });

  it('one that does not fit whole in the new refund stays open', async () => {
    const { bookingId, p } = await underPolicy();
    await cancel(bookingId);
    const a = await appRefund(p.id, 'cancellation');
    await undo(a);
    await siteRefund(p, 50n);
    expect((await appRefund(p.id, 'cancellation')).amountMinor).toBe(a.amountMinor - 50n);
    expect(await openOf(a.id)).toEqual([undoneRef(a.id)]);
  });

  it('a refund of another payment leaves it open', async () => {
    const { bookingId, p, other } = await paidTwice();
    const a = await appRefund(p.id);
    await undo(a);
    await cancel(bookingId, true);
    await appRefund(other.id);
    expect(await openOf(a.id)).toEqual([undoneRef(a.id)]);
  });

  it('a refund for another purpose that leaves part of the payment with us leaves it open', async () => {
    const { bookingId, p } = await underPolicy();
    const a = await siteRefund(p, 50n);
    await undo(a);
    await cancel(bookingId);
    const back = await appRefund(p.id, 'cancellation');
    expect(back.amountMinor).toBeLessThan(p.amountMinor);
    expect(back.amountMinor).toBeGreaterThan(50n);
    expect(await openOf(a.id)).toEqual([undoneRef(a.id)]);
  });

  it('once all of the payment has gone back, whatever for, nothing of it is owed: it closes, and so does one that failed at the gateway\'s own site', async () => {
    const { bookingId, p, other } = await paidTwice();
    const a = await appRefund(p.id);
    await undo(a);
    const b = await siteRefund(p, 50n, 'failed');
    expect([await openOf(a.id), await openOf(b.id)]).toEqual([[undoneRef(a.id)], [failedRef(b.id)]]);
    await cancel(bookingId, true);
    expect((await appRefund(p.id, 'cancellation')).amountMinor).toBe(p.amountMinor);
    expect([await openOf(a.id), await openOf(b.id)]).toEqual([[], []]);
    await appRefund(other.id, 'cancellation');
    expect(await bookingStatus(bookingId)).toBe('refunded');
  });

  it("the same when the rest goes back at the gateway's own site", async () => {
    const { p } = await cancelledWithMoney();
    const a = await appRefund(p.id);
    await undo(a);
    await siteRefund(p, p.amountMinor - 1n);
    expect(await openOf(a.id)).toEqual([undoneRef(a.id)]);
    await siteRefund(p, 1n);
    expect(await openOf(a.id)).toEqual([]);
  });

  it('a refund of the same amount already on its way when the first was undone leaves it open: it paid something else', async () => {
    const { p } = await cancelledWithMoney();
    const a = await siteRefund(p, p.amountMinor / 2n);
    sim.queueRefund(acc.id, 'pending');
    const res = await ask(p.id);
    expect(res.body.status).toBe('pending');
    await undo(a);
    sim.settleRefund(acc.id, res.body.providerRefundRef, 'succeeded');
    expect(await notify(res.body.providerRefundRef)).toBe('processed');
    expect((await refundRow(res.body.id)).status).toBe('succeeded');
    expect(await openOf(a.id)).toEqual([undoneRef(a.id)]);
  });

  it('by hand, with a reason, by staff who may change the system\'s tasks; the event again does not bring it back', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    const task = await openTask(r.id, undoneRef(r.id));
    const plain = await staffClient(t, ['common.task.read', 'common.task.write']);
    expect((await plain.patch(`/admin/tasks/${task.id}`, { version: task.version, status: 'done' })).status).toBe(403);
    await closeByHand(r.id, undoneRef(r.id));
    expect(await notify(r.ref)).toBe('processed');
    expect(await openOf(r.id)).toEqual([]);
  });
});

describe('undone or failed, and sent after all: nobody is paid twice', () => {
  it('the task changes, says the books still count the money as ours, and no new refund of the booking starts, even if staff close it, until the gateway says that it did not go out', async () => {
    const { reference, bookingId, p, other } = await paidTwice();
    const r = await appRefund(p.id);
    await undo(r);
    await wentOut(r);
    expect((await refundRow(r.id)).status).toBe('reversed');
    expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
    const task = await openTask(r.id, reviewRef(r.id));
    expect(task.title).toBe(`Check before refunding again on booking ${reference}: a refund that did not go through now shows as sent`);
    for (const words of [formatMinor(r.amountMinor, 'AUD'), 'Nothing was recorded', 'the ledger and the booking still count this money as ours', 'If it did go out, leave this task open, do not refund it again', 'closing this task does not lift it']) expect(task.description).toContain(words);
    expect(task.description).not.toMatch(/close this task|Another refund/i);
    expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
    for (const row of await refunds(bookingId)) expect([row.refundableMinor, row.blockedReason]).toEqual(['0', 'undone_refund_to_check']);
    for (const id of [p.id, other.id]) {
      const no = await ask(id);
      expect([no.status, no.body.code]).toEqual([409, 'undone_refund_to_check']);
    }
    expect(sentFor(p.providerPaymentRef!)).toHaveLength(1);
    expect(await notify(r.ref)).toBe('processed');
    expect((await tasksOf(r.id)).filter((x) => x.sourceRef === reviewRef(r.id))).toHaveLength(1);
    // Closing the task changes nothing of that: it is the gateway that says it was sent.
    await closeByHand(r.id, reviewRef(r.id));
    expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
    expect(sentFor(p.providerPaymentRef!)).toHaveLength(1);
    // It did not go out after all, and the gateway says so: it is owed again, and can be refunded.
    await undo(r);
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    expect((await appRefund(p.id)).amountMinor).toBe(r.amountMinor);
    expect(await openOf(r.id)).toEqual([]);
  });

  it('a second refund already asked for and not answered is held: neither the retries nor a new send reach the gateway', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    sim.queueRefund(acc.id, 'unavailable');
    const second = await ask(p.id);
    expect([second.status, second.body.status]).toEqual([202, 'requested']);
    await wentOut(r);
    const service = t.app.get(AppRefundsService);
    expect(await service.retryDue(new Date(Date.now() + 10 * 60_000))).toContain(second.body.id);
    expect(await service.send(second.body.id)).toBe('review');
    expect((await refundRow(second.body.id)).status).toBe('requested');
    expect(sentFor(p.providerPaymentRef!)).toHaveLength(1);
    expect(await openOf(second.body.id)).toEqual([reviewRef(second.body.id)]);
    expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
    expect((await openTask(r.id, reviewRef(r.id))).description).toContain('Another refund of this booking has been asked for or made since');
    expect(await keysOf(bookingId, second.body.id)).toEqual([]);
  });

  it("one made at the gateway's own site that failed and then went out: the same", async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await siteRefund(p, p.amountMinor, 'failed');
    await wentOut(r);
    expect((await refundRow(r.id)).status).toBe('failed');
    expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
    expect((await openTask(r.id, reviewRef(r.id))).description).toContain("gateway's own site");
    expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
    expect(await keysOf(bookingId, r.id)).toEqual([]);
  });

  it('in progress again at the gateway holds too; failed once more puts the first task back', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    sim.settleRefund(acc.id, r.ref, 'pending');
    expect(await notify(r.ref)).toBe('processed');
    expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
    expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
    await undo(r);
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    expect((await appRefund(p.id)).amountMinor).toBe(r.amountMinor);
  });

  it('closed by staff, and then failed again: the customer is owed it again, so there is a task again, once', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    await wentOut(r);
    await closeByHand(r.id, reviewRef(r.id));
    await undo(r);
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    await closeByHand(r.id, undoneRef(r.id));
    expect(await notify(r.ref)).toBe('processed');
    expect(await openOf(r.id)).toEqual([]);
  });

  it('the booking cannot be cancelled meanwhile, by staff or by the customer: what a cancellation leaves refundable is kept for good', async () => {
    const { reference, bookingId, p } = await underPolicy();
    const r = await siteRefund(p, 50n);
    const quote = async () => (await admin.get(`/admin/bookings/${bookingId}/cancellation-quote`)).body as { refundableMinor: string; blockedReason: string | null; quoteDigest: string };
    const made = BigInt((await quote()).refundableMinor);
    await undo(r);
    await wentOut(r);
    expect((await quote()).blockedReason).toBe('cancellation_blocked_by_refund_in_progress');
    const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    const no = await staffCancel(admin, bookingId, { version, reason: 'Trip off' });
    expect([no.status, no.body.code]).toEqual([409, 'cancellation_blocked_by_refund_in_progress']);
    await setCustomerCancellations(t, true);
    try {
      const q = await t.http().get(`/account/bookings/${reference}/cancellation-quote`).set('Cookie', c.cookie);
      expect([q.status, q.body.blockedReason]).toEqual([200, 'cancellation_blocked_by_refund_in_progress']);
      const theirs = await t.http().post(`/account/bookings/${reference}/cancel`).set(STATE_HEADERS).set('Cookie', c.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest: q.body.quoteDigest });
      expect([theirs.status, theirs.body.code]).toEqual([409, 'cancellation_blocked_by_refund_in_progress']);
    } finally {
      await setCustomerCancellations(t, false);
    }
    // Nor once staff close the task.
    await closeByHand(r.id, reviewRef(r.id));
    expect((await quote()).blockedReason).toBe('cancellation_blocked_by_refund_in_progress');
    expect(await t.prisma.cancellation.count({ where: { bookingId } })).toBe(0);
    // It did not go out: the money is ours to give back, and the booking can be cancelled.
    await undo(r);
    await cancel(bookingId);
    expect((await t.prisma.cancellation.findUniqueOrThrow({ where: { bookingId } })).refundableMinor).toBe(made + 50n);
  });

  it('a refund by bank transfer waits too: its account is not saved or shown; one already sent can still be confirmed', async () => {
    const manual = await t.app.get(ProviderAccountsService).createManualAccount({ displayName: 'Undone refunds transfer' });
    try {
      const s = await started();
      const p = await settled(s.p.id);
      const site = await siteRefund(p, 50n, 'failed');
      const { totalMinor } = await t.prisma.booking.findUniqueOrThrow({ where: { id: s.bookingId } });
      expect((await admin.post(`/admin/payments/bookings/${s.bookingId}/inbound-payments`, { amountMinor: totalMinor.toString(), reference: `IN-${randomUUID().slice(0, 8)}` })).status).toBe(200);
      const inbound = await t.prisma.payment.findFirstOrThrow({ where: { bookingId: s.bookingId, origin: 'inbound' } });
      const asked = await ask(inbound.id);
      expect([asked.status, asked.body.manualRefund]).toEqual([201, true]);
      const url = `/admin/payments/refunds/${asked.body.id as string}`;
      const save = async () => admin.put(`${url}/destination`, { version: (await refundRow(asked.body.id)).version, accountName: 'Mia Fernandez', payId: { type: 'email', value: 'mia@example.test' } });
      await wentOut(site);
      const held = await save();
      expect([held.status, held.body.code]).toEqual([409, 'undone_refund_to_check']);
      await undo(site);
      expect((await save()).status).toBe(200);
      expect((await admin.get(`${url}/destination`)).status).toBe(200);
      await wentOut(site);
      const hidden = await admin.get(`${url}/destination`);
      expect([hidden.status, hidden.body.code]).toEqual([409, 'undone_refund_to_check']);
      expect(JSON.stringify(hidden.body)).not.toContain('mia@');
      expect((await openTask(site.id, reviewRef(site.id))).description).toContain('the account for a bank transfer is not shown or saved');
      const sent = await admin.post(`${url}/confirm-manual`, { version: (await refundRow(asked.body.id)).version, bankReference: `OUT-${randomUUID().slice(0, 8)}` });
      expect([sent.status, sent.body.status]).toEqual([200, 'succeeded']);
    } finally {
      await t.prisma.providerAccount.update({ where: { id: manual.id }, data: { status: 'paused' } });
    }
  });

  it("the same for the gateway's own site", async () => {
    const { p } = await cancelledWithMoney();
    const r = await siteRefund(p, p.amountMinor, 'failed');
    await wentOut(r);
    await undo(r);
    expect(await openOf(r.id)).toEqual([failedRef(r.id)]);
  });

  it('a review left from a refund made late does not hold the booking once that refund is undone', async () => {
    const { p } = await cancelledWithMoney();
    sim.queueRefund(acc.id, 'unavailable');
    const res = await ask(p.id);
    const row = await refundRow(res.body.id);
    expect((await admin.post(`/admin/payments/refunds/${row.id}/resolve`, { version: row.version })).body.status).toBe('failed');
    const { ref } = sim.gatewayRefund(acc.id, p.providerPaymentRef!, row.amountMinor, 'succeeded', row.id);
    expect(await notify(ref)).toBe('processed');
    expect((await refundRow(row.id)).status).toBe('succeeded');
    expect(await openOf(row.id)).toEqual([reviewRef(row.id)]);
    await undo({ ref });
    expect(await openOf(row.id)).toEqual([undoneRef(row.id)]);
    expect((await refunds(row.bookingId)).find((x) => x.paymentId === p.id)!.blockedReason).toBeNull();
  });
});

/** The gateway's answers about one refund, by turn; what the function gives back is what the reconciliation hears. */
async function answering(ref: string, turn: (n: number, answer: ProviderRefund | null) => Promise<ProviderRefund | null>, then: () => Promise<void>) {
  const adapter = t.app.get(PaymentAdapterRegistry).get('simulator')!;
  const real = adapter.retrieveRefund.bind(adapter);
  let n = 0;
  const spy = vi.spyOn(adapter, 'retrieveRefund').mockImplementation(async (ctx, by) => {
    const answer = await real(ctx, by);
    return 'ref' in by && by.ref === ref ? turn(++n, answer) : answer;
  });
  try {
    await then();
  } finally {
    spy.mockRestore();
  }
}

describe('the daily reconciliation, when no event came (criterion 2)', () => {
  it('an undone refund is recorded as its event would have, once, and the event that comes later changes nothing', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    expect(about(await reconcile(), r.id)).toEqual([]);
    expect([(await refundRow(r.id)).status, await bookingStatus(bookingId)]).toEqual(['reversed', 'cancelled']);
    expect(about(await reconcile(), r.id)).toEqual([]);
    expect(await notify(r.ref)).toBe('processed');
    expect((await tasksOf(r.id)).map((x) => [x.sourceRef, x.status])).toEqual([[undoneRef(r.id), 'open']]);
    expect(await genericTasks(r.id)).toBe(0);
    expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
    expect(await checkLedger(bookingId)).toEqual([]);
  });

  it("the same for one made at the gateway's own site and `cancelled` there, and a generic task left open about it closes", async () => {
    const { bookingId, p } = await paidTwice();
    const r = await siteRefund(p, p.amountMinor);
    sim.settleRefund(acc.id, r.ref, 'cancelled');
    const apply = vi.spyOn(t.app.get(PaymentRefundStateMachine), 'apply').mockRejectedValue(new Error('database went away'));
    try {
      expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']);
    } finally {
      apply.mockRestore();
    }
    expect(await openOf(r.id)).toContain(reconciliationTaskRef('refund_status_differs', r.id));
    expect(about(await reconcile(), r.id)).toEqual([]);
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
  });

  it('at the same time as its event: one task, posted once', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    const [run, outcome] = await Promise.all([reconcile(), notify(r.ref)]);
    expect([run.status === 'failed', about(run, r.id), outcome]).toEqual([false, [], 'processed']);
    expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    expect(await keysOf(bookingId, r.id)).toEqual(postedAndReversed(r.id));
  });

  const untrusted: Array<[string, (g: SimRefund) => Promise<void> | void, string]> = [
    ['another reference', (g) => void (g.ref = 'sim_ref_of_another_refund'), 'refund_status_differs'],
    ['a payment that is not ours', async (g) => void (g.paymentRef = (await started()).p.providerPaymentRef!), 'refund_status_differs'],
    ['a payment the gateway does not know', (g) => void (g.paymentRef = 'sim_pay_unknown'), 'refund_status_differs'],
    ['the id of another refund of ours', (g) => void (g.refundId = randomUUID()), 'refund_status_differs'],
    ['another amount', (g) => void (g.amount.amountMinor -= 1n), 'refund_amount_differs'],
    ['another currency', (g) => void (g.amount.currency = 'NZD'), 'refund_amount_differs'],
    ['still in progress', (g) => void (g.status = 'pending'), 'refund_status_differs'],
  ];
  for (const [name, change, code] of untrusted) {
    it(`is not believed about ${name}: nothing is undone and the difference is reported`, async () => {
      const { bookingId, p } = await cancelledWithMoney();
      const r = await appRefund(p.id);
      sim.settleRefund(acc.id, r.ref, 'failed');
      await change(atGateway(r.ref));
      expect(about(await reconcile(), r.id)).toEqual([code]);
      expect([(await refundRow(r.id)).status, await bookingStatus(bookingId)]).toEqual(['succeeded', 'refunded']);
      expect(await openOf(r.id)).toEqual([reconciliationTaskRef(code as 'refund_status_differs', r.id)]);
      expect(await keysOf(bookingId, r.id)).toEqual([`refund:${r.id}:succeeded`]);
    });
  }

  const last: Array<[string, (answer: ProviderRefund | null) => ProviderRefund | null]> = [
    ['no such refund', () => null],
    ['in progress', (a) => ({ ...a!, status: 'pending' })],
    ['made', (a) => ({ ...a!, status: 'succeeded' })],
    ['for another amount', (a) => ({ ...a!, amount: { ...a!.amount, amountMinor: a!.amount.amountMinor - 1n } })],
    ['nothing (an outage)', () => { throw new ProviderError('provider_unavailable', true); }],
  ];
  for (const [name, answer] of last) {
    it(`asks once more before undoing it: if the answer is then ${name}, nothing is undone`, async () => {
      const { p } = await cancelledWithMoney();
      const r = await appRefund(p.id);
      sim.settleRefund(acc.id, r.ref, 'failed');
      await answering(r.ref, async (n, a) => (n === 3 ? answer(a) : a), async () => expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']));
      expect((await refundRow(r.id)).status).toBe('succeeded');
      // The next day it is clear.
      expect(about(await reconcile(), r.id)).toEqual([]);
      expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
    });
  }

  it('a refund that changed between the answer and the lock is left for the next run', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    await answering(r.ref, async (n, a) => {
      if (n === 3) {
        const db = await connect('owner');
        await db.query(`UPDATE refunds SET version = version + 1 WHERE id = $1::uuid`, [r.id]);
        await db.end();
      }
      return a;
    }, async () => expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']));
    expect((await refundRow(r.id)).status).toBe('succeeded');
    expect(about(await reconcile(), r.id)).toEqual([]);
    expect((await refundRow(r.id)).status).toBe('reversed');
  });

  it('one that cannot be applied stays as a difference, and the others are still done', async () => {
    const one = await cancelledWithMoney();
    const two = await cancelledWithMoney();
    const a = await appRefund(one.p.id);
    const b = await appRefund(two.p.id);
    for (const r of [a, b]) sim.settleRefund(acc.id, r.ref, 'failed');
    const machine = t.app.get(PaymentRefundStateMachine);
    const real = machine.apply.bind(machine);
    const spy = vi.spyOn(machine, 'apply').mockImplementation((...args) => (args[3].id === a.id ? Promise.reject(new Error('database went away')) : real(...args)));
    try {
      const run = await reconcile();
      expect([run.status, about(run, a.id), about(run, b.id)]).toEqual(['mismatch', ['refund_status_differs'], []]);
    } finally {
      spy.mockRestore();
    }
    expect([(await refundRow(a.id)).status, (await refundRow(b.id)).status]).toEqual(['succeeded', 'reversed']);
  });

  for (const [name, make] of [
    ['undone', async () => { const s = await cancelledWithMoney(); const r = await appRefund(s.p.id); await undo(r); return { ...s, r }; }],
    ["failed at the gateway's own site", async () => { const s = await cancelledWithMoney(); return { ...s, r: await siteRefund(s.p, s.p.amountMinor, 'failed') }; }],
  ] as const) {
    it(`one ${name} that went out after all, seen only here: held, reported every day, and asked again if someone closed it`, async () => {
      const { bookingId, p, r } = await make();
      const ledger = await ledgerOf(t, bookingId);
      sim.settleRefund(acc.id, r.ref, 'succeeded');
      expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']);
      expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
      expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
      expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']);
      expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
      await closeByHand(r.id, reviewRef(r.id));
      expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']);
      expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
      expect(await genericTasks(r.id)).toBe(0);
      expect(await ledgerOf(t, bookingId)).toEqual(ledger);
      // It is followed for as long as it holds the booking, not only the days a run looks back.
      await closeByHand(r.id, reviewRef(r.id));
      await longAgo(r.id);
      expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
      expect(about(await reconcile(), r.id)).toEqual(['refund_status_differs']);
      expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
      // And what the gateway says ends it here too, with no event.
      await longAgo(r.id);
      await closeByHand(r.id, reviewRef(r.id));
      sim.settleRefund(acc.id, r.ref, 'failed');
      expect(about(await reconcile(), r.id)).toEqual([]);
      expect(await openOf(r.id)).toEqual([name === 'undone' ? undoneRef(r.id) : failedRef(r.id)]);
      expect(about(await reconcile(), r.id)).toEqual([]);
      expect((await ask(p.id)).status).toBe(201);
    });
  }
});

describe('the daily reconciliation and one that went out for another amount, or that the gateway lost', () => {
  it('for another amount: it holds the booking all the same, and the amount is still reported', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    sim.settleRefund(acc.id, r.ref, 'succeeded');
    atGateway(r.ref).amount.amountMinor -= 1n;
    expect(about(await reconcile(), r.id)).toContain('refund_amount_differs');
    expect(await openOf(r.id)).toEqual(expect.arrayContaining([reviewRef(r.id)]));
    expect(await openOf(r.id)).not.toContain(undoneRef(r.id));
    expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
  });

  it('not found there any more: still held and still reported', async () => {
    const { p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    await undo(r);
    await wentOut(r);
    await answering(r.ref, async () => null, async () => expect(about(await reconcile(), r.id)).toEqual(['refund_missing_at_gateway']));
    expect(await openOf(r.id)).toEqual([reviewRef(r.id)]);
    expect((await ask(p.id)).body.code).toBe('undone_refund_to_check');
  });
});

describe('the customer has the payment back from their bank', () => {
  for (const from of ['the app', "the gateway's own site"] as const) {
    it(`a payment of another amount, refunded from ${from} and taken by the bank: staff are told not to refund it again`, async () => {
      const s = await started();
      sim.alterPayment(acc.id, s.p.providerPaymentRef!, { amountMinor: s.p.amountMinor + 1n });
      const p = await settled(s.p.id);
      const r = from === 'the app' ? await appRefund(p.id) : await siteRefund(p, p.amountMinor);
      await bankTakes(p);
      await undo(r);
      expect((await t.prisma.paymentMismatch.findUniqueOrThrow({ where: { paymentId: p.id } })).state).toBe('charged_back');
      expect(await openOf(r.id)).toEqual([undoneRef(r.id)]);
      const task = await openTask(r.id, undoneRef(r.id));
      expect(task.title).toBe(`Refund undone by the payment gateway on booking ${s.reference}: do not refund it again`);
      for (const words of [formatMinor(r.amountMinor, 'AUD'), 'Do not refund it again', 'do not ask them for money they no longer owe']) expect(task.description).toContain(words);
      expect(task.description).not.toMatch(/has NOT received|agree another way/);
      expect(await checkLedger(s.bookingId)).toEqual([]);
    });
  }

  it('an ordinary payment: the same when the bank took all of it, and how much when it took a part', async () => {
    for (const part of [false, true]) {
      const { p } = await cancelledWithMoney();
      const r = await appRefund(p.id);
      await bankTakes(p, part ? 100n : undefined);
      await undo(r);
      const task = await openTask(r.id, undoneRef(r.id));
      expect(task.title.endsWith('do not refund it again')).toBe(!part);
      if (part) expect(task.description).toContain(`Their bank has already given them ${formatMinor(100n, 'AUD')} of this payment`);
    }
  });
});

describe('money on hold keeps its own task (criterion 4)', () => {
  async function held() {
    const s = await started();
    sim.alterPayment(acc.id, s.p.providerPaymentRef!, { amountMinor: s.p.amountMinor + 1n });
    const p = await settled(s.p.id);
    const mismatch = () => t.prisma.task.count({ where: { sourceRef: `payments:mismatch:${p.id}`, status: 'open' } });
    expect(await mismatch()).toBe(1);
    return { ...s, p, mismatch };
  }

  it('its refund undone: on hold again with its one task, by its event or by the reconciliation', async () => {
    for (const find of [(ref: string) => notify(ref), () => reconcile()]) {
      const { bookingId, p, mismatch } = await held();
      const r = await appRefund(p.id);
      expect(await mismatch()).toBe(0);
      sim.settleRefund(acc.id, r.ref, 'failed');
      await find(r.ref);
      expect((await refundRow(r.id)).status).toBe('reversed');
      expect([await openOf(r.id), await mismatch()]).toEqual([[], 1]);
      expect(await checkLedger(bookingId)).toEqual([]);
    }
  });

  it('once accepted it is the booking\'s money: a refund of it that is undone has the new task', async () => {
    const { bookingId, p, mismatch } = await held();
    const { version } = await t.prisma.paymentMismatch.findUniqueOrThrow({ where: { paymentId: p.id } });
    expect((await admin.post(`/admin/payments/payments/${p.id}/mismatch/accept`, { version })).status).toBe(200);
    await cancel(bookingId, true);
    const r = await appRefund(p.id, 'cancellation');
    await undo(r);
    expect([await openOf(r.id), await mismatch()]).toEqual([[undoneRef(r.id)], 0]);
  });
});

describe('notices about our refund that are not about it (criterion 6)', () => {
  const ignored = async (ref: string, code: string, paymentId: string) => {
    const w = refundEvent(ref);
    expect((await deliver(t, acc, w)).outcome).toBe('ignored');
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    expect(ev.errorCode).toBe(code);
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:refund_refused:${ev.id}`, status: 'open' } })).toBe(1);
    expect(await t.prisma.task.count({ where: { sourceRef: { startsWith: 'payments:refund_refused:' }, entityId: paymentId } })).toBe(1);
  };

  it('refund_amount_mismatch: the same refund, now failed and for another amount', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    sim.settleRefund(acc.id, r.ref, 'failed');
    atGateway(r.ref).amount.amountMinor -= 1n;
    await ignored(r.ref, 'refund_amount_mismatch', p.id);
    expect(await refundRow(r.id)).toMatchObject({ status: 'succeeded', amountMinor: r.amountMinor });
    expect(await keysOf(bookingId, r.id)).toEqual([`refund:${r.id}:succeeded`]);
    expect(await openOf(r.id)).toEqual([]);
  });

  it('refund_reference_mismatch: a failed refund with our id and another reference', async () => {
    const { bookingId, p } = await cancelledWithMoney();
    const r = await appRefund(p.id);
    // The gateway lets a second one exist only while ours is not made there; then ours is made again.
    sim.settleRefund(acc.id, r.ref, 'failed');
    const { ref } = sim.gatewayRefund(acc.id, p.providerPaymentRef!, r.amountMinor, 'failed', r.id);
    sim.settleRefund(acc.id, r.ref, 'succeeded');
    await ignored(ref, 'refund_reference_mismatch', p.id);
    expect(await refundRow(r.id)).toMatchObject({ status: 'succeeded', providerRefundRef: r.ref });
    expect(await keysOf(bookingId, r.id)).toEqual([`refund:${r.id}:succeeded`]);
    expect(await openOf(r.id)).toEqual([]);
  });
});

describe('what the customer sees (criterion 3)', () => {
  it('the booking is closed and no longer refunded, both notes are there, and nothing is sent to them', async () => {
    const { reference, bookingId, p } = await calledOff();
    const r = await appRefund(p.id, 'cancellation');
    const account = async () => (await t.http().get(`/account/bookings/${reference}`).set('Cookie', c.cookie)).body as { booking: { status: string }; cancellation: { record: { refundableMinor: string } } };
    expect((await account()).booking.status).toBe('refunded');
    const mails = await t.prisma.outboundEmail.count();
    await undo(r);
    await t.app.get(ReceiptsService).sweep({ bookingIds: [bookingId] });
    const after = await account();
    expect([after.booking.status, after.cancellation.record.refundableMinor]).toEqual(['cancelled', r.amountMinor.toString()]);
    expect((await t.app.get(ReceiptsService).listForBooking(bookingId)).map((x) => x.kind).sort()).toEqual(['receipt', 'refund', 'refund_reversal']);
    expect(await t.prisma.outboundEmail.count()).toBe(mails);
  });
});
