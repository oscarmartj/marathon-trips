// What the panel shows as paid and owed (task 19.7, plan docs/plans/19.7.md, sections 3.2, 3.3 and 5): the summary on
// GET /admin/payments/bookings/:id and the customer's balances, through HTTP, the simulator and a real PostgreSQL.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, makeBookingFor, staffCancel } from '../../support/bookings';
import { ProviderAccountsService } from '../../../src/modules/payments/core/accounts.service';
import { randomUUID } from 'node:crypto';
import { BALANCE_CONCURRENCY, mapBounded } from '../../../src/modules/payments/admin.service';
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

  it('review 4: many bookings (more than read at once) give the same summaries as each booking\'s own view', async () => {
    const w = await pricedWorld(admin);
    const made: string[] = [];
    for (let i = 0; i < BALANCE_CONCURRENCY * 2 + 1; i++) {
      const { bookingId } = await makeBookingFor(t, w, customerId, undefined, { totalMinor: BigInt(10000 + i * 100), depositMinor: BigInt(i % 2 === 0 ? 2000 : 0) });
      if (i % 3 !== 0) {
        const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
        const ok = await admin.post(`/admin/bookings/${bookingId}/approve`, { version: b.version });
        expect(ok.status).toBe(200);
      }
      made.push(bookingId);
    }
    const r = await admin.get(`/admin/payments/customers/${customerId}/balances`);
    expect(r.status).toBe(200);
    const mine = await t.prisma.booking.findMany({ where: { customerId }, orderBy: { id: 'desc' }, select: { id: true } });
    expect(r.body.items.map((i: { bookingId: string }) => i.bookingId)).toEqual(mine.map((b) => b.id));
    for (const id of [...made, booking.bookingId]) {
      const own = (await admin.get(`/admin/payments/bookings/${id}`)).body.summary;
      expect(r.body.items.find((i: { bookingId: string }) => i.bookingId === id)).toEqual({ bookingId: id, currency: expect.any(String), ...own });
    }
    // Some are planned and some are not, so both paths were compared.
    expect(new Set(r.body.items.map((i: { planned: boolean }) => i.planned))).toEqual(new Set([true, false]));
  });

  it('review 3: a refund, a voided transfer and a cancelled booking give the same summaries as each booking\'s own view', async () => {
    // A customer of their own: the first one has as many open requests as one may hold.
    const c2 = await payingCustomer(t);
    const pay = async (reference: string, bookingId: string, upTo: number) => {
      expect((await c2.pay(reference, { method: 'card', upToSequence: upTo })).status).toBe(201);
      return (await t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'desc' } }))[0]!;
    };
    const settle = async (p: { id: string; providerPaymentRef: string | null }) => {
      sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
      expect((await deliver(t, acc, await eventFor(t, acc, p.id))).outcome).toBe('processed');
    };

    // A refund: paid twice (the first attempt succeeds late), and the overpayment is asked back.
    const refunded = await approvedBooking(t, admin, await pricedWorld(admin), c2);
    const late = await pay(refunded.reference, refunded.bookingId, 2);
    await deliver(t, acc, await eventFor(t, acc, late.id, { status: 'failed' }));
    await settle(await pay(refunded.reference, refunded.bookingId, 2));
    sim.settle(acc.id, late.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, late.id))).outcome).toBe('processed');
    const lateRow = await t.prisma.payment.findUniqueOrThrow({ where: { id: late.id } });
    const asked = await admin.post(`/admin/payments/payments/${late.id}/refunds`, { paymentVersion: lateRow.version, purpose: 'overpayment_return', reason: 'Paid twice by mistake' }).set('Idempotency-Key', randomUUID());
    expect(asked.status).toBe(201);
    expect(await t.prisma.refund.count({ where: { bookingId: refunded.bookingId } })).toBe(1);

    // A voided transfer: a bank transfer recorded on the wrong booking, then voided.
    const manual = await t.app.get(ProviderAccountsService).createManualAccount({ displayName: `Summary bank transfer ${randomUUID().slice(0, 8)}` });
    const methods = await admin.get('/admin/payments/methods');
    const version = (methods.body.items as Array<{ method: string; version: number }>).find((m) => m.method === 'payid_transfer')!.version;
    const config = { enabled: true, countries: ['AU'], displayOrder: 0, instructions: { 'en-AU': 'Pay with your banking app.' }, payeeName: 'Tabiso Run Pty Ltd', payId: { type: 'email', value: 'payments@example.com' }, bank: null };
    expect((await admin.put('/admin/payments/methods/payid_transfer', { version, ...config })).status).toBe(200);
    let voided: { bookingId: string };
    try {
      // Not confirmed on its own at the deposit, so the transfer can be voided (as manual.test.ts does).
      const vw = await pricedWorld(admin);
      await t.prisma.$executeRawUnsafe(`UPDATE packages SET "autoConfirmOnDeposit" = false WHERE id = $1::uuid`, vw.pkg.id);
      voided = await approvedBooking(t, admin, vw, c2);
      const deposit = (await t.prisma.booking.findUniqueOrThrow({ where: { id: voided.bookingId } })).depositMinor;
      const recorded = await admin.post(`/admin/payments/bookings/${voided.bookingId}/inbound-payments`, { amountMinor: deposit.toString(), reference: `SUM-${randomUUID().slice(0, 8).toUpperCase()}` });
      expect(recorded.status).toBe(200);
      const v = await admin.post(`/admin/payments/payments/${recorded.body.transfer.id}/void`, { version: recorded.body.transfer.version, reason: 'Typed the wrong booking' });
      expect([v.status, v.body.status, v.body.code]).toEqual([200, 'voided', undefined]);
    } finally {
      await t.prisma.providerAccount.update({ where: { id: manual.id }, data: { status: 'paused' } });
      const now = (await admin.get('/admin/payments/methods')).body.items as Array<{ method: string; version: number }>;
      await admin.put('/admin/payments/methods/payid_transfer', { version: now.find((m) => m.method === 'payid_transfer')!.version, ...config, enabled: false });
    }

    // A cancelled booking, with its deposit paid first.
    const cancelled = await approvedBooking(t, admin, await pricedWorld(admin), c2);
    await settle(await pay(cancelled.reference, cancelled.bookingId, 1));
    const row = await t.prisma.booking.findUniqueOrThrow({ where: { id: cancelled.bookingId } });
    expect((await staffCancel(admin, cancelled.bookingId, { version: row.version, reason: 'Customer asked to cancel' })).status).toBe(200);
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: cancelled.bookingId } })).status).toBe('cancelled');

    const owner = (await t.prisma.booking.findUniqueOrThrow({ where: { id: refunded.bookingId } })).customerId;
    const r = await admin.get(`/admin/payments/customers/${owner}/balances`);
    expect(r.status).toBe(200);
    for (const id of [refunded.bookingId, voided!.bookingId, cancelled.bookingId]) {
      const own = (await admin.get(`/admin/payments/bookings/${id}`)).body.summary;
      expect(r.body.items.find((i: { bookingId: string }) => i.bookingId === id), id).toEqual({ bookingId: id, currency: expect.any(String), ...own });
    }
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

describe('mapBounded', () => {
  it('keeps the order of the input and never has more than the limit in flight', async () => {
    let live = 0;
    let peak = 0;
    const out = await mapBounded([5, 1, 4, 2, 3, 0, 6, 2, 1], 3, async (n) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, n * 3));
      live--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0, 60, 20, 10]);
    expect(peak).toBe(3);
    expect(await mapBounded([], 3, async () => 1)).toEqual([]);
    expect(await mapBounded([7], 4, async (n) => n)).toEqual([7]);
  });
});
