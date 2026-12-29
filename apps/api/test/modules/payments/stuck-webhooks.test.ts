// Task 22.2, A (plan docs/plans/22.2-stuck-payment-states.md, section 2): a gateway event whose job gave up is retried by
// the sweep within a bound, processed when the gateway sends it again, and staff can process it again by hand.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAILED_EVENT_MAX_AGE_HOURS, PaymentsMaintenanceService } from '../../../src/modules/payments/core/maintenance.service';
import { PaymentStateMachine } from '../../../src/modules/payments/core/attempt-state';
import { PaymentWebhooksService } from '../../../src/modules/payments/core/webhooks.service';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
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
});
