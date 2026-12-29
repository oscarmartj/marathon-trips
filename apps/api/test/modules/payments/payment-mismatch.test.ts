// Task 22.2, B (plan docs/plans/22.2-stuck-payment-states.md, section 3): the gateway holds another amount or currency
// than ours. The attempt ends, the booking can be charged again, and money really taken is recorded and held for staff.
// Against the simulator and the Stripe adapter with the contract's fake.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentAttemptSyncService } from '../../../src/modules/payments/core/attempt-sync.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, approvedBooking, cleanPayments, expireNow, onlyAccount, payingCustomer, paymentsStaff } from '../../support/payments';
import { TestGateway, simulatorGateway, stripeGateway } from '../../support/payment-gateways';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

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

const paymentOf = (id: string) => t.prisma.payment.findUniqueOrThrow({ where: { id } });
const refresh = (reference: string) => t.http().post(`/booking-requests/${reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});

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

    const sources = {
      webhook: async (a: { reference: string; p: { id: string } }) => void (await g.notify(a.p.id)),
      return_page: async (a: { reference: string; p: { id: string } }) => void (await refresh(a.reference)),
      sweep: async (a: { reference: string; p: { id: string } }) => {
        await expireNow(a.p.id);
        await t.app.get(PaymentAttemptSyncService).run(a.p.id, 'expire');
      },
    };

    for (const [source, run] of Object.entries(sources)) {
      for (const [kind, change] of [['another_amount', (x: bigint) => ({ amountMinor: x + 1n })], ['another_currency', () => ({ currency: 'NZD' })]] as const) {
        it(`${source}_paid_with_${kind}: the attempt ends and the booking can be charged again`, async () => {
          const a = await attempt();
          g.reprice(a.p.providerPaymentRef!, change(a.p.amountMinor));
          g.collect(a.p.providerPaymentRef!);
          await run(a);
          expect((await paymentOf(a.p.id)).liveBookingId).toBeNull();
          expect((await c.pay(a.reference, { method: 'card' })).status).toBe(201);
        });
      }
    }
  });
}
