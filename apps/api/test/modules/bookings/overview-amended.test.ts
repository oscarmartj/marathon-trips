// The booking summary of a changed booking (task 19.fix-5, review 19.7 note 6): the overview shows the snapshot in force
// (version 2), with the places a change removed gone, through HTTP, the simulator and a real PostgreSQL.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents } from '../../support/bookings';
import { ALL_CUSTOMER_PERMISSIONS } from '../../support/crm';
import { AmendWorld, amendWorld, requestIn, retireAmendWorlds, runner, setCustomerAmendments, supporter } from '../../support/amendments';
import {
  ALL_PAYMENT_PERMISSIONS, PayingCustomer, SimAccount, acceptCurrentTerms, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, sim, simulatorAccount,
} from '../../support/payments';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let acc: SimAccount;
let c: PayingCustomer;
let w: AmendWorld;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS, ...ALL_CUSTOMER_PERMISSIONS]);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
  w = await amendWorld(admin);
  await setCustomerAmendments(t, false);
});
afterAll(async () => {
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const row = (id: string) => t.prisma.booking.findUniqueOrThrow({ where: { id } });

/** A runner and a supporter in the double, approved, terms accepted and the deposit paid with the simulator. */
async function paidBooking() {
  const b = await requestIn(t, c.cookie, w, { rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }] });
  expect((await admin.post(`/admin/bookings/${b.bookingId}/approve`, { version: (await row(b.bookingId)).version })).status).toBe(200);
  await acceptCurrentTerms(t, c, b.reference);
  expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
  const p = (await t.prisma.payment.findMany({ where: { bookingId: b.bookingId }, orderBy: { attemptNumber: 'asc' } })).at(-1)!;
  sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
  expect((await deliver(t, acc, await eventFor(t, acc, p.id))).outcome).toBe('processed');
  return b;
}

/** Previews and applies a staff change, as the panel does. */
async function amend(bookingId: string, rooms: unknown[]) {
  const body = { expectedSnapshotVersion: (await row(bookingId)).currentSnapshotVersion, rooms, extraNightsBefore: 0, extraNightsAfter: 0, extras: [], reasonCode: 'customer_request' };
  const p = await admin.post(`/admin/bookings/${bookingId}/amendments/preview`, body);
  expect(p.status).toBe(200);
  const r = await admin.post(`/admin/bookings/${bookingId}/amendments`, { ...body, previewDigest: p.body.previewDigest }).set('Idempotency-Key', randomUUID());
  expect(r.status).toBe(201);
}

const snapshot = async (bookingId: string, version: number) =>
  (await t.prisma.bookingSnapshot.findUniqueOrThrow({ where: { bookingId_version: { bookingId, version } } })).priceBreakdown as { totalMinor: string; depositMinor: string; subtotals: Record<string, string> };

describe('overview_of_an_amended_booking', () => {
  it('a place removed by a change: version 2, one traveller, the room for one, the v2 price', async () => {
    const b = await paidBooking();
    const v1 = (await admin.get(`/admin/bookings/${b.bookingId}/overview`)).body;
    expect(v1.price.snapshotVersion).toBe(1);
    expect(v1.travellers.map((x: { slot: number }) => x.slot)).toEqual([1, 2]);

    await amend(b.bookingId, [{ roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }] }]);
    const o = (await admin.get(`/admin/bookings/${b.bookingId}/overview`)).body;
    const s2 = await snapshot(b.bookingId, 2);
    expect(o.price.snapshotVersion).toBe(2);
    expect(o.price.totalMinor).toBe(s2.totalMinor);
    expect(o.price.totalMinor).not.toBe(v1.price.totalMinor);
    expect(o.price.subtotals).toEqual({ accommodation: s2.subtotals.accommodation, participation: s2.subtotals.participation, extras: s2.subtotals.extras });
    expect(o.travellers).toEqual([expect.objectContaining({ slot: 1, kind: 'runner_with_entry', isLead: true })]);
    expect(o.rooms).toEqual([expect.objectContaining({ occupancy: 1, travellerSlots: [1] })]);
  });

  it('a place replaced by a change: the new place is the lead, with the details carried to it; the old place is gone', async () => {
    const b = await paidBooking();
    const save = await t.http().put(`/account/bookings/${b.reference}/travellers/1`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ givenName: 'Lena', familyName: 'Swift' });
    expect(save.status).toBe(200);
    await amend(b.bookingId, [{ roomOptionId: w.doubleId, travellers: [{ participationType: 'supporter', replacesSlot: 1 }, { keepSlot: 2 }] }]);
    const o = (await admin.get(`/admin/bookings/${b.bookingId}/overview`)).body;
    expect(o.price.snapshotVersion).toBe(2);
    expect(o.price.totalMinor).toBe((await snapshot(b.bookingId, 2)).totalMinor);
    expect(o.travellers.map((x: { slot: number; kind: string; isLead: boolean; name: string | null }) => [x.slot, x.kind, x.isLead, x.name])).toEqual([
      [2, 'supporter', false, null], [3, 'supporter', true, 'Lena Swift'],
    ]);
  });
});
