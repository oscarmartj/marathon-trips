// Task 22.2, D (plan docs/plans/22.2-stuck-payment-states.md, section 5): the 24-hour requery of a refund whose reference
// we never got, because the gateway's answer was lost. Against the simulator and the Stripe adapter with the fake.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsMaintenanceService } from '../../../src/modules/payments/core/maintenance.service';
import { PaymentRefundSyncService } from '../../../src/modules/payments/core/refund-sync.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, staffCancel } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff } from '../../support/payments';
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
      const { ProviderError } = await import('../../../src/modules/payments/core/provider');
      const { ProviderGateway } = await import('../../../src/modules/payments/core/gateway');
      const spy = vi.spyOn(t.app.get(ProviderGateway), 'call').mockRejectedValue(new ProviderError('provider_unavailable', true));
      const res = await admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: row.version, purpose: 'cancellation', reason: 'Trip cancelled' }).set('Idempotency-Key', randomUUID());
      spy.mockRestore();
      expect([res.status, res.body.status, res.body.providerRefundRef]).toEqual([202, 'requested', null]);
      await t.prisma.$executeRaw`UPDATE refunds SET "nextAttemptAt" = NULL WHERE id = ${res.body.id as string}::uuid`;
      return { reference, bookingId, paymentId: p.id, refundId: res.body.id as string };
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
  });
}
