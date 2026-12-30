// Task 22.7: a changed booking keeps the rows the change replaced, so the customer's data export says which are current.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { amendWorld, payDeposit, requestIn, retireAmendWorlds, runner, setCustomerAmendments, staffAmend, supporter } from '../../support/amendments';
import type { AmendWorld } from '../../support/amendments';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { ALL_PAYMENT_PERMISSIONS, cleanPayments, ensureTerms, onlyAccount, payingCustomer, simulatorAccount } from '../../support/payments';
import type { PayingCustomer } from '../../support/payments';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

type Row = { bookingReference: string; current: boolean; removedInBookingVersion?: number | null; removedAt: string | null; slot?: number };

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let w: AmendWorld;
let booking: { bookingId: string; reference: string };
let about: string;
let sections: Record<string, Row[]>;
/** When each booking version was made. */
const madeAt = new Map<number, string>();

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  await ensureTerms(t);
  c = await payingCustomer(t);
  w = await amendWorld(admin);
  await setCustomerAmendments(t, false);
  const room = (second: unknown) => [{ roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }, second] }];
  const extras = [{ extraId: w.extraId, travellerSlots: [1] }];
  booking = await requestIn(t, c.cookie, w, { rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }], extras });
  await payDeposit(t, admin, acc, c, booking);
  await staffAmend(t, admin, booking.bookingId, { rooms: room({ keepSlot: 2 }), extraNightsAfter: 1, extras });
  await staffAmend(t, admin, booking.bookingId, { rooms: room({ ...runner(w), replacesSlot: 2 }), extraNightsAfter: 1, extras });
  for (const s of await t.prisma.bookingSnapshot.findMany({ where: { bookingId: booking.bookingId } })) madeAt.set(s.version, s.createdAt.toISOString());

  const res = await t.http().get('/account/privacy/export').set('Cookie', c.cookie);
  expect(res.status).toBe(200);
  ({ about, sections } = res.body as { about: string; sections: Record<string, Row[]> });
});
afterAll(async () => {
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const labels = (name: string) => sections[name]!.map((r) => [r.current, r.removedInBookingVersion, r.removedAt]);
const current = [true, null, null];
const removedIn = (v: number) => [false, v, madeAt.get(v)];

describe('the data export of a booking changed twice', () => {
  it('has all three room rows, the current one first, the others with the version that removed them and when', () => {
    expect(madeAt.size).toBe(3);
    expect(labels('BookingRoom')).toEqual([current, removedIn(2), removedIn(3)]);
    expect(sections.BookingRoom!.every((r) => r.bookingReference === booking.reference)).toBe(true);
  });

  it('labels extras, places and price snapshots the same way', () => {
    expect(labels('BookingExtra')).toEqual([current, removedIn(2), removedIn(3)]);
    expect(labels('BookingSnapshot')).toEqual([current, removedIn(2), removedIn(3)]);
    expect(labels('BookingTraveller')).toEqual([current, current, removedIn(3)]);
    expect(sections.BookingTraveller!.map((r) => r.slot)).toEqual([1, 3, 2]);
  });

  it('says of each stock hold whether it is still held and when it was released, keeping every one', async () => {
    const claims = await t.prisma.inventoryClaim.findMany({ where: { bookingId: booking.bookingId } });
    const released = claims.filter((x) => x.status === 'released').map((x) => x.releasedAt!.toISOString()).sort();
    expect(released.length).toBeGreaterThan(0);
    const rows = sections.InventoryClaim!;
    expect(rows).toHaveLength(claims.length);
    expect(rows.map((r) => r.current)).toEqual([...rows.map((r) => r.current)].sort((a, b) => Number(b) - Number(a)));
    expect(rows.filter((r) => !r.current).map((r) => r.removedAt).sort()).toEqual(released);
    expect(rows.filter((r) => r.current).every((r) => r.removedAt === null)).toBe(true);
  });

  it('explains the labels in its header', () => {
    for (const word of ['current', 'removedInBookingVersion', 'removedAt']) expect(about).toContain(word);
  });
});
