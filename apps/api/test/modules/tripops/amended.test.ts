// The rooming and transfer lists of a booking that was changed: after each real amendment they show the booking as it
// stands (each room, guest and transfer once), on screen and in the CSV, through HTTP, the simulator and PostgreSQL.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RoomingList, TransferList } from '@mt/shared';
import { TRIPOPS_PERMISSIONS } from '../../../src/modules/tripops';
import { parseCsv } from '../../../src/platform/common/csv';
import { TestApp, makeApp } from '../../support/auth';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, staffCancel } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { AmendWorld, amendWorld, payDeposit, requestIn, retireAmendWorlds, runner, staffAmend, supporter } from '../../support/amendments';
import { ALL_PAYMENT_PERMISSIONS, PayingCustomer, SimAccount, cleanPayments, onlyAccount, payingCustomer, simulatorAccount } from '../../support/payments';
import { changeExtra } from '../../support/race-extras';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let acc: SimAccount;
let c: PayingCustomer;
let w: AmendWorld;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS, ...Object.values(TRIPOPS_PERMISSIONS)]);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
  w = await amendWorld(admin);
  // The package's optional tour becomes a second transfer, bought per person.
  await changeExtra(t.prisma, w.extraId, { kind: 'transfer' });
});
afterAll(async () => {
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

type Booking = { bookingId: string; reference: string };
const path = (list: 'rooming-list' | 'transfers') => `/admin/trip-ops/trips/${w.pkgId}/${list}`;
const json = async <T>(list: 'rooming-list' | 'transfers') => (await admin.get(path(list))).body as T;
const csv = async (list: 'rooming-list' | 'transfers') => parseCsv((await admin.get(`${path(list)}?format=csv`)).text).slice(1);

async function paid(): Promise<Booking> {
  const b = await requestIn(t, c.cookie, w, {
    rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }],
    extras: [{ extraId: w.transferId, quantity: 2 }, { extraId: w.extraId, travellerSlots: [1, 2] }],
  });
  await payDeposit(t, admin, acc, c, b);
  return b;
}

/** The CSV must hold, cell for cell, the rows of this booking that the on-screen lists show. */
async function expectCsvToMatch(b: Booking, rooming: RoomingList, transfers: TransferList) {
  const rooms = rooming.hotels.flatMap((h) => h.rooms.filter((r) => r.bookingReference === b.reference).flatMap((r) => {
    const base = [h.hotelName, h.city, r.bookingReference, r.bookingStatus, r.roomType, r.roomName, String(r.occupancy), r.checkIn, r.checkOut];
    return r.guests.map((g) => [...base, String(g.slot), g.givenName ?? '', g.familyName ?? '', g.isLead ? 'yes' : 'no']);
  }));
  const seats = transfers.transfers.flatMap((t) => t.bookings.filter((x) => x.bookingReference === b.reference).flatMap((x) => {
    const base = [t.name, t.departure ?? '', t.origin ?? '', t.destination ?? '', x.bookingReference, x.checkIn, x.checkOut, String(x.quantity)];
    return x.passengers.map((p) => [...base, String(p.slot), p.givenName ?? '', p.familyName ?? '']);
  }));
  expect((await csv('rooming-list')).filter((r) => r[2] === b.reference)).toEqual(rooms);
  expect((await csv('transfers')).filter((r) => r[4] === b.reference)).toEqual(seats);
}

const byFirstGuest = <T extends { guests: number[] }>(rooms: T[]) => rooms.sort((x, y) => x.guests[0]! - y.guests[0]!);

/** What the lists show of one booking, in a comparable shape; the CSV is checked against the same lists. */
async function listed(b: Booking) {
  const rooming = await json<RoomingList>('rooming-list');
  const transfers = await json<TransferList>('transfers');
  const rooms = rooming.hotels.flatMap((h) => h.rooms).filter((r) => r.bookingReference === b.reference);
  const groups = transfers.transfers.flatMap((g) => g.bookings.filter((x) => x.bookingReference === b.reference).map((x) => ({ extraId: g.extraId, ...x })));
  await expectCsvToMatch(b, rooming, transfers);
  return {
    rooms: byFirstGuest(rooms.map((r) => ({ type: r.roomType, occupancy: r.occupancy, guests: r.guests.map((g) => g.slot), checkIn: r.checkIn, checkOut: r.checkOut }))),
    transfers: Object.fromEntries(groups.map((g) => [g.extraId, { quantity: g.quantity, passengers: g.passengers.map((p) => p.slot), checkIn: g.checkIn, checkOut: g.checkOut }])),
  };
}

/** The same shape from the booking's own current view in the panel. */
async function current(b: Booking) {
  const v = (await admin.get(`/admin/bookings/${b.bookingId}`)).body as {
    departureDate: string; returnDate: string;
    travellers: Array<{ slot: number; removedInVersion: number | null }>;
    rooms: Array<{ roomOptionId: string; occupancy: number; travellerSlots: number[] }>;
    extras: Array<{ extraId: string; quantity: number; travellerSlot: number | null }>;
  };
  const dates = { checkIn: v.departureDate.slice(0, 10), checkOut: v.returnDate.slice(0, 10) };
  const places = v.travellers.filter((x) => x.removedInVersion === null).map((x) => x.slot);
  const transfers: Record<string, { quantity: number; passengers: number[]; checkIn: string; checkOut: string }> = {};
  for (const e of [...v.extras].sort((x, y) => (x.travellerSlot ?? 0) - (y.travellerSlot ?? 0))) {
    const row = (transfers[e.extraId] ??= { quantity: 0, passengers: [], ...dates });
    row.quantity += e.quantity;
    row.passengers.push(...(e.travellerSlot === null ? places : [e.travellerSlot]));
  }
  return {
    rooms: byFirstGuest(v.rooms.map((r) => ({ type: r.roomOptionId === w.doubleId ? 'double' : 'quad', occupancy: r.occupancy, guests: [...r.travellerSlots].sort((x, y) => x - y), ...dates }))),
    transfers,
  };
}

describe('the lists of an amended booking', () => {
  it('after one and after two changes hold the current rooms, guests, nights and transfers, once each', async () => {
    const untouched = await paid();
    const untouchedBefore = await listed(untouched);
    expect(untouchedBefore).toEqual(await current(untouched));

    const b = await paid();
    expect(await listed(b)).toEqual(await current(b));

    // Change 1: to the quad with a third person; one transfer seat less, the per-person transfer moves to places 1 and 3.
    await staffAmend(t, admin, b.bookingId, {
      rooms: [{ roomOptionId: w.quadId, travellers: [{ keepSlot: 1 }, { keepSlot: 2 }, supporter] }],
      extras: [{ extraId: w.transferId, quantity: 1 }, { extraId: w.extraId, travellerSlots: [1, 3] }],
    });
    const one = await listed(b);
    expect(one).toEqual(await current(b));
    expect(one.rooms).toEqual([expect.objectContaining({ type: 'quad', occupancy: 3, guests: [1, 2, 3] })]);
    expect(one.transfers[w.transferId]).toMatchObject({ quantity: 1, passengers: [1, 2, 3] });
    expect(one.transfers[w.extraId]).toMatchObject({ quantity: 2, passengers: [1, 3] });

    // Change 2: place 2 leaves, one night more, the per-booking transfer is dropped.
    await staffAmend(t, admin, b.bookingId, {
      rooms: [{ roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }, { keepSlot: 3 }] }],
      extraNightsAfter: 1,
      extras: [{ extraId: w.extraId, travellerSlots: [1] }],
    });
    const two = await listed(b);
    expect(two).toEqual(await current(b));
    expect(two.rooms).toEqual([expect.objectContaining({ type: 'double', occupancy: 2, guests: [1, 3] })]);
    expect(two.rooms[0]!.checkOut).not.toBe(one.rooms[0]!.checkOut);
    expect(Object.keys(two.transfers)).toEqual([w.extraId]);
    expect(two.transfers[w.extraId]).toMatchObject({ quantity: 1, passengers: [1] });

    // The booking that was never changed reads as before, and the totals are the two bookings added up.
    expect(await listed(untouched)).toEqual(untouchedBefore);
    expect((await json<RoomingList>('rooming-list')).totals).toMatchObject({ rooms: 2, guests: 4 });
    expect((await json<TransferList>('transfers')).totals.passengers).toBe(5);

    // Cancelled after its changes: none of its rows, current or replaced, is listed.
    const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: b.bookingId }, select: { version: true } });
    expect((await staffCancel(admin, b.bookingId, { version, reason: 'test' })).status).toBe(200);
    expect(await listed(b)).toEqual({ rooms: [], transfers: {} });
    expect(await listed(untouched)).toEqual(untouchedBefore);
  });

  it('after guests swap between two rooms and one leaves, lists them where they are now, beside the untouched room', async () => {
    const b = await requestIn(t, c.cookie, w, {
      rooms: [
        { roomOptionId: w.doubleId, travellers: [runner(w), supporter] },
        { roomOptionId: w.doubleId, travellers: [runner(w)] },
        { roomOptionId: w.doubleId, travellers: [runner(w)] },
      ],
      extras: [{ extraId: w.transferId, quantity: 2 }, { extraId: w.extraId, travellerSlots: [1, 4] }],
    });
    await payDeposit(t, admin, acc, c, b);
    const before = await listed(b);
    expect(before).toEqual(await current(b));
    expect(before.rooms.map((r) => r.guests)).toEqual([[1, 2], [3], [4]]);

    // Places 1 and 3 swap rooms, place 2 leaves, the third room stays as it was.
    await staffAmend(t, admin, b.bookingId, {
      rooms: [
        { roomOptionId: w.doubleId, travellers: [{ keepSlot: 3 }] },
        { roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }] },
        { roomOptionId: w.doubleId, travellers: [{ keepSlot: 4 }] },
      ],
      // Positions in the order of this request: places 3 and 1.
      extras: [{ extraId: w.transferId, quantity: 1 }, { extraId: w.extraId, travellerSlots: [1, 2] }],
    });
    const after = await listed(b);
    expect(after).toEqual(await current(b));
    expect(after.rooms.map((r) => [r.guests, r.occupancy])).toEqual([[[1], 1], [[3], 1], [[4], 1]]);
    expect(after.rooms[2]).toEqual(before.rooms[2]);
    expect(after.transfers[w.transferId]).toMatchObject({ quantity: 1, passengers: [1, 3, 4] });
    expect(after.transfers[w.extraId]).toMatchObject({ quantity: 2, passengers: [1, 3] });
  });
});
