// Task 22.2, D (plan docs/plans/22.2-stuck-payment-states.md, section 5): the 24-hour requery of a refund whose reference
// we never got, because the gateway's answer was lost. Against the simulator and the Stripe adapter with the fake.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderGateway } from '../../../src/modules/payments/core/gateway';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { PaymentsMaintenanceService } from '../../../src/modules/payments/core/maintenance.service';
import { ProviderError } from '../../../src/modules/payments/core/provider';
import { PaymentRefundSyncService } from '../../../src/modules/payments/core/refund-sync.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { ALL_PAYMENT_PERMISSIONS, PayingCustomer, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff } from '../../support/payments';
import { TestGateway, simulatorGateway, stripeGateway } from '../../support/payment-gateways';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const DAY_AND_A_BIT = 25 * 3_600_000;
let t: TestApp;
let admin: Client;
let c: PayingCustomer;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const refresh = (reference: string) => t.http().post(`/booking-requests/${reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});

const sync = () => t.app.get(PaymentRefundSyncService);
const refundRow = (id: string) => t.prisma.refund.findUniqueOrThrow({ where: { id } });
const refundPostings = async (bookingId: string) => (await ledgerOf(t, bookingId)).filter((x) => x.kind === 'refund').map((x) => x.idempotencyKey);
const tasksOf = (refundId: string) => t.prisma.task.findMany({ where: { sourceRef: { contains: refundId } } });
const mark = (id: string, version: number, providerRefundRef: string, who: Client = admin) => who.post(`/admin/payments/refunds/${id}/mark-refunded`, { version, providerRefundRef });
/** The gateway answers nothing until the spy is restored. */
const silent = async () => vi.spyOn(t.app.get(ProviderGateway), 'call').mockRejectedValue(new ProviderError('provider_unavailable', true));

for (const [name, make] of [['simulator', simulatorGateway], ['stripe', stripeGateway]] as const) {
  describe(`requery of a refund without a reference: ${name} (22.2 D)`, () => {
    let g: TestGateway;
    beforeAll(async () => { g = await make(t); });
    beforeEach(() => onlyAccount(t, g.acc.id).then(() => t.prisma.providerAccount.update({ where: { id: g.acc.id }, data: { status: 'active' } })));
    afterAll(async () => {
      await t.prisma.providerAccount.update({ where: { id: g.acc.id }, data: { status: 'paused' } });
      g.close();
    });

    /** A refund asked for in the panel that the gateway did not answer, its automatic retries over. */
    async function unanswered() {
      const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
      expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
      const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
      g.collect(p.providerPaymentRef!);
      await refresh(reference);
      const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
      expect((await staffCancel(admin, bookingId, { version, reason: 'Trip called off', operatorCancelled: true })).status).toBe(200);
      const row = await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
      const spy = await silent();
      const res = await admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: row.version, purpose: 'cancellation', reason: 'Trip cancelled' }).set('Idempotency-Key', randomUUID());
      spy.mockRestore();
      expect([res.status, res.body.status, res.body.providerRefundRef]).toEqual([202, 'requested', null]);
      await t.prisma.$executeRaw`UPDATE refunds SET "nextAttemptAt" = NULL WHERE id = ${res.body.id as string}::uuid`;
      return { reference, bookingId, paymentId: p.id, refundId: res.body.id as string, version: res.body.version as number };
    }

    it('gateway_refunded: found by our key, its reference stored, completed once in the ledger', async () => {
      const r = await unanswered();
      const ref = await g.refundUnheard(r.refundId);
      const run = await t.app.get(PaymentsMaintenanceService).run(new Date(Date.now() + DAY_AND_A_BIT));
      expect(run.refundsRequeried).toContain(r.refundId);
      expect(await t.prisma.refund.findUniqueOrThrow({ where: { id: r.refundId } })).toMatchObject({ status: 'succeeded', providerRefundRef: ref });
      expect((await ledgerOf(t, r.bookingId)).filter((x) => x.kind === 'refund').map((x) => x.idempotencyKey)).toEqual([`refund:${r.refundId}:succeeded`]);
      await t.app.get(PaymentRefundSyncService).requery(r.refundId);
      expect((await ledgerOf(t, r.bookingId)).filter((x) => x.kind === 'refund')).toHaveLength(1);
    });

    it('gateway_refunded_still_pending: the reference is kept, and its event settles it', async () => {
      const r = await unanswered();
      const ref = await g.refundUnheard(r.refundId, 'pending');
      expect(await sync().requery(r.refundId)).toBe('applied');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'pending', providerRefundRef: ref });
      expect(await refundPostings(r.bookingId)).toEqual([]);
      g.settleRefund(ref);
      expect(await g.notifyRefund(ref)).toBe('processed');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'succeeded' });
      expect(await refundPostings(r.bookingId)).toEqual([`refund:${r.refundId}:succeeded`]);
    });

    it('gateway_did_not_refund: nothing changes, one task with what to do, and the way out works', async () => {
      const r = await unanswered();
      expect(await sync().requery(r.refundId)).toBe('unknown_at_gateway');
      expect(await sync().requery(r.refundId)).toBe('unknown_at_gateway');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null });
      const tasks = await tasksOf(r.refundId);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.description).toContain('Mark as refunded');
      const settled = await admin.post(`/admin/payments/refunds/${r.refundId}/resolve`, { version: r.version });
      expect([settled.status, settled.body.status]).toEqual([200, 'failed']);
      expect((await tasksOf(r.refundId)).filter((x) => x.status === 'open')).toEqual([]);
      expect(await refundPostings(r.bookingId)).toEqual([]);
    });

    it('gateway_does_not_answer: nothing changes, staff see it, and the next sweep that gets an answer completes it', async () => {
      const r = await unanswered();
      const ref = await g.refundUnheard(r.refundId);
      const down = await silent();
      await expect(sync().requery(r.refundId)).rejects.toMatchObject({ code: 'provider_unavailable' });
      await expect(sync().requery(r.refundId)).rejects.toMatchObject({ code: 'provider_unavailable' });
      down.mockRestore();
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null });
      expect((await tasksOf(r.refundId)).map((x) => x.status)).toEqual(['open']);
      expect(await sync().requery(r.refundId)).toBe('applied');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'succeeded', providerRefundRef: ref });
      expect((await tasksOf(r.refundId)).map((x) => x.status)).toEqual(['done']);
    });

    it('its_event_and_the_requery_at_once: recorded once', async () => {
      const r = await unanswered();
      const ref = await g.refundUnheard(r.refundId);
      await Promise.all([sync().requery(r.refundId), g.notifyRefund(ref), sync().requery(r.refundId)]);
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'succeeded', providerRefundRef: ref });
      expect(await refundPostings(r.bookingId)).toEqual([`refund:${r.refundId}:succeeded`]);
      expect((await tasksOf(r.refundId)).filter((x) => x.status === 'open')).toEqual([]);
      expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [r.bookingId] })).toEqual([]);
    });

    it('marked_refunded_by_staff: with a reference the gateway confirms, once, audited, and its tasks close', async () => {
      const r = await unanswered();
      await sync().requery(r.refundId);
      const ref = await g.refundUnheard(r.refundId);
      expect((await mark(r.refundId, r.version, 're_nobody_knows')).body.code).toBe('refund_not_at_gateway');
      expect((await mark(r.refundId, r.version + 1, ref)).body.code).toBe('version_conflict');
      const down = await silent();
      expect((await mark(r.refundId, r.version, ref)).status).toBe(502);
      down.mockRestore();
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null, sendingUntil: null });
      const ok = await mark(r.refundId, r.version, ref);
      expect([ok.status, ok.body.status, ok.body.providerRefundRef]).toEqual([200, 'succeeded', ref]);
      expect((await mark(r.refundId, r.version, ref)).status).toBe(200);
      expect(await g.notifyRefund(ref)).toBe('processed');
      expect(await refundPostings(r.bookingId)).toEqual([`refund:${r.refundId}:succeeded`]);
      expect((await tasksOf(r.refundId)).filter((x) => x.status === 'open')).toEqual([]);
      expect(await t.prisma.auditLog.count({ where: { entityId: r.refundId, action: 'payments.refund.marked_refunded' } })).toBe(1);
      expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [r.bookingId] })).toEqual([]);
    });

    it('held_at_the_gateway_for_something_else: another amount or currency is never recorded as this refund', async () => {
      const r = await unanswered();
      const ref = await g.refundUnheard(r.refundId);
      const real = t.app.get(ProviderGateway).call.bind(t.app.get(ProviderGateway));
      for (const over of [{ currency: 'NZD' }, { amountMinor: 1n }]) {
        const spy = vi.spyOn(t.app.get(ProviderGateway), 'call').mockImplementation(async (...args) => {
          const found = (await real(...args)) as { amount?: object } | null;
          return (found?.amount ? { ...found, amount: { ...found.amount, ...over } } : found) as never;
        });
        expect(await sync().requery(r.refundId)).toBe('mismatch');
        expect((await mark(r.refundId, r.version, ref)).body.code).toBe('refund_amount_mismatch');
        spy.mockRestore();
      }
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null });
      expect(await refundPostings(r.bookingId)).toEqual([]);
      expect((await tasksOf(r.refundId)).filter((x) => x.status === 'open')).toHaveLength(1);
    });

    it('marked_with_a_dashboard_refund_of_another_payment: same amount, no id of ours, still not this payment', async () => {
      const r = await unanswered();
      const other = await unanswered();
      const { amountMinor } = await refundRow(r.refundId);
      const theirs = g.dashboardRefund((await t.prisma.payment.findUniqueOrThrow({ where: { id: other.paymentId } })).providerPaymentRef!, amountMinor);
      expect((await mark(r.refundId, r.version, theirs)).body.code).toBe('refund_not_at_gateway');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null });
    });

    it('marked_with_the_reference_of_another_refund: another payment, or one already recorded here, is refused', async () => {
      const r = await unanswered();
      const other = await unanswered();
      const theirs = await g.refundUnheard(other.refundId);
      expect((await mark(r.refundId, r.version, theirs)).body.code).toBe('refund_not_at_gateway');
      // A dashboard refund of the same payment: recorded as made outside the app by its event, so it is not this one.
      const outside = g.dashboardRefund((await t.prisma.payment.findUniqueOrThrow({ where: { id: r.paymentId } })).providerPaymentRef!, 1n);
      expect((await mark(r.refundId, r.version, outside)).body.code).toBe('refund_amount_mismatch');
      expect(await refundRow(r.refundId)).toMatchObject({ status: 'requested', providerRefundRef: null, sendingUntil: null });
      expect(await refundPostings(r.bookingId)).toEqual([]);
    });
  });
}

describe('mark as refunded: who may (22.2 D)', () => {
  it('permission_and_step_up, and a reference of a sane shape', async () => {
    const id = randomUUID();
    const without = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_PAYMENT_PERMISSIONS.filter((k) => k !== 'payments.refund.request')]);
    expect((await mark(id, 0, 're_1234', without)).status).toBe(403);
    const stale = await staffClient(t, ['payments.refund.request']);
    await t.prisma.session.updateMany({ where: { userId: stale.staff.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
    expect((await mark(id, 0, 're_1234', stale)).body.code).toBe('step_up_required');
    expect((await mark(id, 0, '../v1/balance')).status).toBe(422);
    expect((await mark(id, 0, 're_1234')).status).toBe(404);
  });
});
