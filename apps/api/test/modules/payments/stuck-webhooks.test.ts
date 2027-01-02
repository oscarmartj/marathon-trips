// Task 22.2, A (plan docs/plans/22.2-stuck-payment-states.md, section 2): a gateway event whose job gave up is retried by
// the sweep within a bound, processed when the gateway sends it again, and staff can process it again by hand.
import { randomUUID } from 'node:crypto';
import type { FailedWebhookEventView } from '@mt/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentDisputesService } from '../../../src/modules/payments/core/disputes.service';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { PaymentRefundStateMachine } from '../../../src/modules/payments/core/refunds.service';
import { FAILED_EVENT_MAX_AGE_HOURS, PaymentsMaintenanceService, failedEventDue } from '../../../src/modules/payments/core/maintenance.service';
import { PaymentStateMachine } from '../../../src/modules/payments/core/attempt-state';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { ALL_PAYMENT_PERMISSIONS, PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, paymentsStaff, sendWebhook, sim, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const MIN = 60_000;
const HOUR = 60 * MIN;
let t: TestApp;
let admin: Client;
let acc: SimAccount;
let c: PayingCustomer;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
});
beforeEach(() => clearJobs());
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const clearJobs = () => t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'payments.webhooks'`);
const jobsFor = async (id: string) => Number((await t.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pgboss.job WHERE name = 'payments.webhooks' AND data->>'webhookEventId' = ${id}`)[0]!.n);
const webhooks = () => t.app.get(PaymentWebhooksService);
const sweep = (inMs: number) => t.app.get(PaymentsMaintenanceService).run(new Date(Date.now() + inMs));
const eventRow = (id: string) => t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
const paymentStatus = async (id: string) => (await t.prisma.payment.findUniqueOrThrow({ where: { id } })).status;
const again = (id: string, who: Client = admin) => who.post(`/admin/payments/webhook-events/${id}/process`, {});
const tasksOf = (id: string) => t.prisma.task.findMany({ where: { sourceRef: `payments:webhook_failed:${id}` } });

/** A collected payment whose event was received, and whose job then failed as many times as pg-boss tries it. */
async function gaveUp(tries = 6) {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
  sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
  const w = await eventFor(t, acc, p.id);
  expect((await sendWebhook(t, acc, w)).status).toBe(200);
  const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
  await failTimes(ev.id, tries);
  await clearJobs();
  return { reference, bookingId, paymentId: p.id, w, eventId: ev.id };
}

/** Runs the event's job as the worker would, with the database failing under it. */
async function failTimes(eventId: string, tries: number) {
  const spy = vi.spyOn(t.app.get(PaymentStateMachine), 'apply').mockRejectedValue(new Error('database went away'));
  try {
    for (let i = 0; i < tries; i++) await expect(webhooks().process(eventId)).rejects.toThrow();
  } finally {
    spy.mockRestore();
  }
}

describe('a gateway event whose job gave up (22.2 A)', () => {
  it('failed_event_retried_by_the_sweep: the payment is recorded without anyone sending it again', async () => {
    const e = await gaveUp();
    expect(await eventRow(e.eventId)).toMatchObject({ status: 'failed', attempts: 6 });
    const run = await sweep(31 * MIN);
    expect(run.requeued).toContain(e.eventId);
    expect(await jobsFor(e.eventId)).toBe(1);
    expect(await webhooks().process(e.eventId)).toBe('processed');
    expect(await paymentStatus(e.paymentId)).toBe('succeeded');
    expect((await ledgerOf(t, e.bookingId)).map((x) => x.idempotencyKey)).toEqual([`payment:${e.paymentId}:succeeded`]);
  });

  it('redelivery_of_a_failed_event_is_processed: not dropped as a duplicate, and its stored body is kept', async () => {
    const e = await gaveUp();
    const before = await eventRow(e.eventId);
    const again = await sendWebhook(t, acc, e.w);
    expect([again.status, again.body]).toEqual([200, { received: true, duplicate: true }]);
    expect(await jobsFor(e.eventId)).toBe(1);
    expect(await webhooks().process(e.eventId)).toBe('processed');
    expect(await paymentStatus(e.paymentId)).toBe('succeeded');
    const after = await eventRow(e.eventId);
    expect(Buffer.from(after.rawBody!).equals(Buffer.from(before.rawBody!))).toBe(true);
    expect(await t.prisma.webhookEvent.count({ where: { providerAccountId: acc.id, providerEventId: e.w.eventId } })).toBe(1);
    // Sent once more now that it is processed: a plain duplicate, no job.
    await clearJobs();
    expect((await sendWebhook(t, acc, e.w)).body).toEqual({ received: true, duplicate: true });
    expect(await jobsFor(e.eventId)).toBe(0);
  });

  it('bounded_backoff_and_age: each round waits longer, and after a day only a person or the gateway starts it', async () => {
    const at = (attempts: number, failedMin: number, ageH: number) => {
      const now = new Date();
      return failedEventDue({ attempts, updatedAt: new Date(now.getTime() - failedMin * MIN), receivedAt: new Date(now.getTime() - ageH * HOUR) }, now);
    };
    // Rounds of six attempts: 30 minutes, then 1, 2, 4 and 8 hours.
    for (const [attempts, wait] of [[1, 30], [6, 30], [12, 60], [18, 120], [24, 240], [30, 480]] as const) {
      expect([attempts, at(attempts, wait - 1, 10), at(attempts, wait, 10)]).toEqual([attempts, false, true]);
    }
    expect([at(6, 60, FAILED_EVENT_MAX_AGE_HOURS - 1), at(6, 60, FAILED_EVENT_MAX_AGE_HOURS)]).toEqual([true, false]);

    const e = await gaveUp();
    expect((await sweep(29 * MIN)).requeued).not.toContain(e.eventId);
    expect((await sweep(31 * MIN)).requeued).toContain(e.eventId);
    await failTimes(e.eventId, 6);
    expect((await sweep(31 * MIN)).requeued).not.toContain(e.eventId);
    expect((await sweep(61 * MIN)).requeued).toContain(e.eventId);
    expect((await sweep(25 * HOUR)).requeued).not.toContain(e.eventId);
  });

  it('one_task_per_event: open while it fails, never a second one, and closed when it goes through', async () => {
    const e = await gaveUp();
    expect((await sweep(31 * MIN)).failedFlagged).toContain(e.eventId);
    await sweep(41 * MIN);
    await sweep(25 * HOUR);
    const [task, ...more] = await tasksOf(e.eventId);
    expect([task!.status, more]).toEqual(['open', []]);
    expect(task!.description).toContain('Process again');
    // Closed by hand without fixing it: not opened again every ten minutes.
    await t.prisma.task.update({ where: { id: task!.id }, data: { status: 'done' } });
    await sweep(26 * HOUR);
    expect(await tasksOf(e.eventId)).toHaveLength(1);
    // The gateway sends it again two days later: it is processed all the same.
    await sendWebhook(t, acc, e.w);
    expect(await jobsFor(e.eventId)).toBe(1);
    expect(await webhooks().process(e.eventId)).toBe('processed');
    expect((await tasksOf(e.eventId)).map((x) => x.status)).toEqual(['done']);
  });

  it('process_again_by_staff: listed without its body, processed once, audited; again it only answers', async () => {
    const e = await gaveUp();
    await sweep(31 * MIN);
    const list = (await admin.get('/admin/payments/webhook-events/failed')).body.events as FailedWebhookEventView[];
    const row = list.find((x) => x.id === e.eventId)!;
    expect(row).toMatchObject({ type: 'payment.updated', attempts: 6 });
    expect(Object.keys(row).sort()).toEqual(['accountName', 'attempts', 'bookingId', 'bookingReference', 'dismissible', 'errorCode', 'id', 'lastTriedAt', 'receivedAt', 'type']);
    // Two people at once, and the job behind them.
    const both = await Promise.all([again(e.eventId), again(e.eventId), webhooks().process(e.eventId).catch(() => 'lost the race')]);
    expect(both.slice(0, 2).map((r) => (r as { status: number }).status)).toEqual([200, 200]);
    expect((await again(e.eventId)).body).toEqual({ status: 'processed', errorCode: null });
    expect(await paymentStatus(e.paymentId)).toBe('succeeded');
    expect((await ledgerOf(t, e.bookingId)).map((x) => x.idempotencyKey)).toEqual([`payment:${e.paymentId}:succeeded`]);
    expect((await tasksOf(e.eventId)).map((x) => x.status)).toEqual(['done']);
    const audits = await t.prisma.auditLog.count({ where: { entityId: e.eventId, action: 'payments.webhook_event.process_requested' } });
    expect(audits).toBeGreaterThanOrEqual(1);
    expect(audits).toBeLessThanOrEqual(2);
    expect(((await admin.get('/admin/payments/webhook-events/failed')).body.events as FailedWebhookEventView[]).map((x) => x.id)).not.toContain(e.eventId);
  });

  it('process_again_that_fails: the answer says so with a code, and the event stays to be tried', async () => {
    const e = await gaveUp();
    const spy = vi.spyOn(t.app.get(PaymentStateMachine), 'apply').mockRejectedValue(new Error('secret words of a database'));
    const r = await again(e.eventId);
    spy.mockRestore();
    expect([r.status, r.body.status]).toEqual([200, 'failed']);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    expect(await eventRow(e.eventId)).toMatchObject({ status: 'failed', attempts: 7 });
    expect((await again(e.eventId)).body.status).toBe('processed');
  });

  it('out_of_order_after_a_retry: an older event processed late never takes the payment back', async () => {
    const e = await gaveUp();
    const older = await eventFor(t, acc, e.paymentId, { status: 'pending' });
    expect(await webhooks().process(e.eventId)).toBe('processed');
    expect((await deliver(t, acc, older)).outcome).toBe('processed');
    expect(await paymentStatus(e.paymentId)).toBe('succeeded');
  });

  /** A signed event received, whose job then failed as many times as pg-boss tries it, on `failing`. */
  async function exhausted(w: { eventId: string } & Parameters<typeof sendWebhook>[2], failing: () => { mockRestore(): void }) {
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    const spy = failing();
    try {
      for (let i = 0; i < 6; i++) await expect(webhooks().process(ev.id)).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    await clearJobs();
    return ev.id;
  }
  /** A cancelled booking whose payment is being refunded, and the gateway has not finished. */
  async function refunding() {
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, p.id))).outcome).toBe('processed');
    const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect((await staffCancel(admin, bookingId, { version, reason: 'Changed their mind' })).status).toBe(200);
    sim.queueRefund(acc.id, 'pending');
    const row = ((await admin.get(`/admin/payments/bookings/${bookingId}/refunds`)).body as { refundable: Array<{ paymentId: string; paymentVersion: number; refundableMinor: string }> }).refundable.find((r) => r.paymentId === p.id)!;
    const res = await admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: row.paymentVersion, purpose: 'overpayment_return', reason: 'Cancelled' }).set('Idempotency-Key', randomUUID());
    expect([res.status, res.body.status]).toEqual([201, 'pending']);
    const refund = await t.prisma.refund.findFirstOrThrow({ where: { bookingId } });
    return { reference, bookingId, p, refund, ref: refund.providerRefundRef! };
  }
  const refundNow = (id: string) => t.prisma.refund.findUniqueOrThrow({ where: { id } });

  it('out_of_order_after_a_retry, a refund: a success that the gateway took back is never posted when it is replayed', async () => {
    const r = await refunding();
    sim.settleRefund(acc.id, r.ref, 'succeeded');
    const eventId = await exhausted(sim.refundEvent(acc.secret, acc.id, r.ref), () => vi.spyOn(t.app.get(PaymentRefundStateMachine), 'apply').mockRejectedValue(new Error('database went away')));
    // The bank sent the money back: the gateway says failed, and staff are told to refund it another way.
    sim.settleRefund(acc.id, r.ref, 'failed');
    expect((await deliver(t, acc, sim.refundEvent(acc.secret, acc.id, r.ref))).outcome).toBe('processed');
    expect((await refundNow(r.refund.id)).status).toBe('failed');
    const before = await ledgerOf(t, r.bookingId);
    const tasks = () => t.prisma.task.findMany({ where: { entityId: { in: [r.refund.id, r.bookingId, r.p.id] }, status: 'open' }, select: { sourceRef: true }, orderBy: { sourceRef: 'asc' } });
    const told = await tasks();
    expect(told.length).toBeGreaterThan(0);

    expect((await sweep(31 * MIN)).requeued).toContain(eventId);
    await webhooks().process(eventId);
    expect((await refundNow(r.refund.id)).status).toBe('failed');
    expect(await ledgerOf(t, r.bookingId)).toEqual(before);
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: r.bookingId } })).status).toBe('cancelled');
    expect(await tasks()).toEqual(told);
    expect(((await admin.get(`/admin/payments/bookings/${r.bookingId}/refunds`)).body as { refundable: Array<{ paymentId: string; refundableMinor: string }> }).refundable.find((x) => x.paymentId === r.p.id)!.refundableMinor).toBe(r.p.amountMinor.toString());
    expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [r.bookingId] })).toEqual([]);
  });

  it('a_refund_event_the_gateway_does_not_confirm: nothing is applied on its own word; it is retried, and staff get its task', async () => {
    const r = await refunding();
    const w = sim.refundEvent(acc.secret, acc.id, r.ref, { status: 'succeeded' });
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const { id } = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    for (const outcome of ['not_found', 'unavailable'] as const) {
      sim.failNextRefundRetrieve(acc.id, outcome);
      await expect(webhooks().process(id)).rejects.toMatchObject({ code: outcome === 'not_found' ? 'refund_not_confirmed_by_gateway' : 'provider_unavailable' });
      expect((await refundNow(r.refund.id)).status).toBe('pending');
    }
    expect((await sweep(31 * MIN)).failedFlagged).toContain(id);
    // Asked again, the gateway says it is still on its way: that is what counts, not the event.
    expect(await webhooks().process(id)).toBe('processed');
    expect((await refundNow(r.refund.id)).status).toBe('pending');
  });

  it('a_refund_that_changes_while_the_gateway_is_asked: the older answer is thrown away and it is asked again', async () => {
    const r = await refunding();
    sim.settleRefund(acc.id, r.ref, 'succeeded');
    const w = sim.refundEvent(acc.secret, acc.id, r.ref);
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const { id } = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    const adapter = t.app.get(PaymentAdapterRegistry).get('simulator')!;
    const real = adapter.retrieveRefund.bind(adapter);
    let first = true;
    const spy = vi.spyOn(adapter, 'retrieveRefund').mockImplementation(async (ctx, by) => {
      const answer = await real(ctx, by);
      if (first) {
        first = false;
        // Between that answer and our lock, the gateway takes it back and its event is processed.
        sim.settleRefund(acc.id, r.ref, 'failed');
        expect((await deliver(t, acc, sim.refundEvent(acc.secret, acc.id, r.ref))).outcome).toBe('processed');
      }
      return answer;
    });
    try {
      await webhooks().process(id);
    } finally {
      spy.mockRestore();
    }
    expect((await refundNow(r.refund.id)).status).toBe('failed');
    expect((await ledgerOf(t, r.bookingId)).map((x) => x.idempotencyKey)).not.toContain(`refund:${r.refund.id}:succeeded`);
  });

  it('out_of_order_after_a_retry, a dispute: one that was won is not opened again, and its money moves once', async () => {
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, p.id));
    const d = sim.openDispute(acc.id, p.providerPaymentRef!, { withdrawn: true });
    const eventId = await exhausted(sim.disputeEvent(acc.secret, acc.id, d.ref), () => vi.spyOn(t.app.get(PaymentDisputesService), 'applyRemote').mockRejectedValue(new Error('database went away')));
    sim.moveDispute(acc.id, d.ref, { status: 'won', fundsReinstated: true });
    expect((await deliver(t, acc, sim.disputeEvent(acc.secret, acc.id, d.ref))).outcome).toBe('processed');
    const before = await ledgerOf(t, bookingId);
    expect((await sweep(31 * MIN)).requeued).toContain(eventId);
    expect(await webhooks().process(eventId)).toBe('processed');
    expect((await t.prisma.dispute.findFirstOrThrow({ where: { bookingId } })).status).toBe('won');
    expect(await ledgerOf(t, bookingId)).toEqual(before);
  });

  it('a_replayed_payment_event_is_read_again: an old failure does not end an attempt the gateway still holds open', async () => {
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    const eventId = await exhausted(await eventFor(t, acc, p.id, { status: 'failed' }), () => vi.spyOn(t.app.get(PaymentStateMachine), 'apply').mockRejectedValue(new Error('database went away')));
    // The customer tried another card meanwhile: the same payment is on its way at the gateway.
    sim.settle(acc.id, p.providerPaymentRef!, 'pending');
    expect(await webhooks().process(eventId)).toBe('processed');
    expect(await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'pending', liveBookingId: bookingId });
  });

  it('a_late_first_delivery: an end without money is read at the gateway first, even for an event we have only just received', async () => {
    for (const status of ['failed', 'cancelled'] as const) {
      const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
      expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
      const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
      // The gateway issued it long ago; its object is payable now, so closing ours would leave two that can be charged.
      expect((await deliver(t, acc, await eventFor(t, acc, p.id, { status }))).outcome).toBe('processed');
      expect(await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'requires_action', liveBookingId: bookingId });
      sim.settle(acc.id, p.providerPaymentRef!, status);
      expect((await deliver(t, acc, await eventFor(t, acc, p.id, { status }))).outcome).toBe('processed');
      expect(await paymentStatus(p.id)).toBe(status);
    }
  });

  it('dismissed_by_staff: only an event the gateway says it does not know, once, audited, and nothing else changes', async () => {
    const dismiss = (id: string, who: Client = admin) => who.post(`/admin/payments/webhook-events/${id}/dismiss`, {});
    const r = await refunding();
    const w = sim.refundEvent(acc.secret, acc.id, r.ref, { status: 'succeeded' });
    expect((await sendWebhook(t, acc, w)).status).toBe(200);
    const { id } = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    expect((await dismiss(id)).body.code).toBe('event_not_dismissible');
    sim.failNextRefundRetrieve(acc.id, 'unavailable');
    await webhooks().process(id).catch(() => undefined);
    expect((await dismiss(id)).body.code).toBe('event_not_dismissible');
    sim.failNextRefundRetrieve(acc.id, 'not_found');
    await webhooks().process(id).catch(() => undefined);
    await sweep(31 * MIN);
    expect((await tasksOf(id)).map((x) => x.status)).toEqual(['open']);
    const listed = async () => ((await admin.get('/admin/payments/webhook-events/failed')).body.events as FailedWebhookEventView[]).find((x) => x.id === id);
    expect((await listed())!.dismissible).toBe(true);
    const stale = await staffClient(t, ALL_PAYMENT_PERMISSIONS);
    await t.prisma.session.updateMany({ where: { userId: stale.staff.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * MIN) } });
    expect((await dismiss(id, stale)).body.code).toBe('step_up_required');
    expect((await dismiss(id, await staffClient(t, [...CATALOGUE_AND_PRICING, 'payments.reconciliation.read']))).status).toBe(403);
    const [before, ledger] = [await refundNow(r.refund.id), await ledgerOf(t, r.bookingId)];
    expect((await dismiss(id)).body).toEqual({ status: 'ignored', errorCode: 'dismissed_by_staff' });
    expect((await dismiss(id)).body).toEqual({ status: 'ignored', errorCode: 'dismissed_by_staff' });
    expect(await listed()).toBeUndefined();
    expect((await tasksOf(id)).map((x) => x.status)).toEqual(['done']);
    expect([await refundNow(r.refund.id), await ledgerOf(t, r.bookingId)]).toEqual([before, ledger]);
    expect((await eventRow(id)).rawBody).not.toBeNull();
    expect(await t.prisma.auditLog.count({ where: { entityId: id, action: 'payments.webhook_event.dismissed' } })).toBe(1);
    expect((await sweep(2 * HOUR)).requeued).not.toContain(id);
  });

  it('process_again_permission_and_step_up', async () => {
    const e = await gaveUp();
    const reader = await staffClient(t, [...CATALOGUE_AND_PRICING, 'payments.reconciliation.read']);
    expect((await reader.get('/admin/payments/webhook-events/failed')).status).toBe(200);
    expect((await again(e.eventId, reader)).status).toBe(403);
    const stale = await staffClient(t, ALL_PAYMENT_PERMISSIONS);
    await t.prisma.session.updateMany({ where: { userId: stale.staff.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * MIN) } });
    expect((await again(e.eventId, stale)).body.code).toBe('step_up_required');
    expect((await eventRow(e.eventId)).status).toBe('failed');
    const none = await staffClient(t, CATALOGUE_AND_PRICING);
    expect((await none.get('/admin/payments/webhook-events/failed')).status).toBe(403);
    expect((await again(randomUUID())).status).toBe(404);
  });
});
