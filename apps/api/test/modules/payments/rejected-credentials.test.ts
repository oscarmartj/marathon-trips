// Task 22.2, C (plan docs/plans/22.2-stuck-payment-states.md, section 4): a gateway that refuses our credentials. Staff
// are told, "Can customers pay?" says so, another account takes over if the rules allow, and new credentials end it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const READINESS = '/admin/payments/pay-readiness';
const taskRef = (id: string) => `payments:credentials_rejected:${id}`;
let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  await resetGatewayHealth(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
});
afterAll(async () => {
  await resetGatewayHealth(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const openTasks = (id: string) => t.prisma.task.findMany({ where: { sourceRef: taskRef(id), status: 'open' } });

/** A customer tries to pay and the gateway refuses our key, `times` times. */
async function refused(times: number, a = acc) {
  for (let i = 0; i < times; i++) {
    const { reference } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    sim.queue(a.id, 'auth_failed');
    await c.pay(reference, { method: 'card' });
  }
}

describe('a gateway that refuses our credentials (22.2 C)', () => {
  it('rejected_credentials_open_a_task and the readiness answer says why', async () => {
    expect((await admin.get(READINESS)).body.verdict).toBe('test_only');
    await refused(3);
    expect(await openTasks(acc.id)).toHaveLength(1);
    const r = (await admin.get(READINESS)).body;
    expect([r.verdict, r.ways]).toEqual(['nobody', []]);
    expect(r.missing).toContainEqual(expect.objectContaining({ code: 'credentials_rejected', accountId: acc.id }));
  });
});
