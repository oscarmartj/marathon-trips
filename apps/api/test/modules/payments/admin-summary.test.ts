// What the panel shows as paid and owed (task 19.7, plan docs/plans/19.7.md, sections 3.2, 3.3 and 5): the summary on
// GET /admin/payments/bookings/:id and the customer's balances, through HTTP, the simulator and a real PostgreSQL.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents } from '../../support/bookings';
import { ALL_CUSTOMER_PERMISSIONS } from '../../support/crm';
import { pricedWorld } from '../../support/pricing';
import {
  ALL_PAYMENT_PERMISSIONS, PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, sim, simulatorAccount,
} from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof staffClient>>;
let acc: SimAccount;
let c: PayingCustomer;
let booking: { reference: string; bookingId: string };
let customerId: string;

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS, ...ALL_CUSTOMER_PERMISSIONS]);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
  booking = await approvedBooking(t, admin, await pricedWorld(admin), c);
  customerId = (await t.prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } })).customerId;
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const items = () => t.prisma.paymentScheduleItem.findMany({ where: { bookingId: booking.bookingId, state: 'active' }, orderBy: { sequence: 'asc' } });
const day = (x: Date) => x.toISOString().slice(0, 10);

describe('booking_money_summary', () => {
  it('approved, nothing paid: the whole plan is owed and the deposit is due next', async () => {
    const plan = await items();
    expect(plan.length).toBeGreaterThan(1);
    const owed = plan.reduce((s, i) => s + i.amountMinor, 0n);
    const r = await admin.get(`/admin/payments/bookings/${booking.bookingId}`);
    expect(r.status).toBe(200);
    expect(r.body.summary).toEqual({
      planned: true, paidMinor: '0', outstandingMinor: owed.toString(), overpaidMinor: '0',
      nextDue: { kind: plan[0]!.kind, dueDate: day(plan[0]!.dueDate), amountMinor: plan[0]!.amountMinor.toString() },
      lastDueDate: day(plan.at(-1)!.dueDate),
    });
  });

  it('after the simulator collects the deposit: paid is the deposit, the balance is due on its date', async () => {
    const res = await c.pay(booking.reference, { method: 'card' });
    expect(res.status).toBe(201);
    const p = (await t.prisma.payment.findMany({ where: { bookingId: booking.bookingId }, orderBy: { attemptNumber: 'asc' } })).at(-1)!;
    sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
    await deliver(t, acc, await eventFor(t, acc, p.id));
    const plan = await items();
    const owed = plan.reduce((s, i) => s + i.amountMinor, 0n);
    const r = await admin.get(`/admin/payments/bookings/${booking.bookingId}`);
    expect(r.body.summary.paidMinor).toBe(p.amountMinor.toString());
    expect(r.body.summary.outstandingMinor).toBe((owed - p.amountMinor).toString());
    expect(r.body.summary.nextDue).toEqual({ kind: plan.at(-1)!.kind, dueDate: day(plan.at(-1)!.dueDate), amountMinor: plan.at(-1)!.amountMinor.toString() });
    expect(r.body.summary.lastDueDate).toBe(day(plan.at(-1)!.dueDate));
  });

  it('without payments.payment.read: 403, as for the rest of the payment view', async () => {
    const reader = await staffClient(t, ['bookings.booking.read', 'bookings.customer.read']);
    expect((await reader.get(`/admin/payments/bookings/${booking.bookingId}`)).status).toBe(403);
  });
});

describe('customer_balances', () => {
  it('lists every booking of the customer with ids and amounts only', async () => {
    const r = await admin.get(`/admin/payments/customers/${customerId}/balances`);
    expect(r.status).toBe(200);
    const mine = await t.prisma.booking.findMany({ where: { customerId }, select: { id: true } });
    expect(r.body.items.map((i: { bookingId: string }) => i.bookingId).sort()).toEqual(mine.map((b) => b.id).sort());
    const row = r.body.items.find((i: { bookingId: string }) => i.bookingId === booking.bookingId);
    expect(row).toEqual({ bookingId: booking.bookingId, currency: expect.any(String), ...(await admin.get(`/admin/payments/bookings/${booking.bookingId}`)).body.summary });
    expect(Object.keys(row).sort()).toEqual(['bookingId', 'currency', 'lastDueDate', 'nextDue', 'outstandingMinor', 'overpaidMinor', 'paidMinor', 'planned']);
  });

  it('needs both payments.payment.read and bookings.customer.read', async () => {
    const paymentsOnly = await staffClient(t, ['payments.payment.read']);
    expect((await paymentsOnly.get(`/admin/payments/customers/${customerId}/balances`)).status).toBe(403);
    const customersOnly = await staffClient(t, ['bookings.customer.read', 'bookings.booking.read']);
    expect((await customersOnly.get(`/admin/payments/customers/${customerId}/balances`)).status).toBe(403);
    const both = await staffClient(t, ['payments.payment.read', 'bookings.customer.read']);
    expect((await both.get(`/admin/payments/customers/${customerId}/balances`)).status).toBe(200);
  });

  it('an unknown customer is 404 and an id that is not a uuid 400; another customer gets none of these bookings', async () => {
    expect((await admin.get('/admin/payments/customers/00000000-0000-7000-8000-000000000000/balances')).status).toBe(404);
    expect((await admin.get('/admin/payments/customers/nope/balances')).status).toBe(400);
    const other = await t.prisma.customer.create({ data: { email: `other-${Date.now()}@example.test`, givenName: 'Other', familyName: 'Person', countryOfResidence: 'AU', source: 'panel' } });
    const r = await admin.get(`/admin/payments/customers/${other.id}/balances`);
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
  });
});
