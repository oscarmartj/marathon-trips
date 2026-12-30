// Task 23.4: what the API says about the rows of a booking does not depend on where PostgreSQL happens to keep them.
// The app of this file may not use an index scan, so a query without ORDER BY returns rows in their physical order, and
// each case moves the rows (same values, one at a time, in reverse) before it reads them. Both are things the database
// is free to do on its own (a sequential scan, an updated row taking another place).
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { amendWorld, payDeposit, requestIn, retireAmendWorlds, runner, setCustomerAmendments, staffAmend, supporter } from '../../support/amendments';
import type { AmendWorld } from '../../support/amendments';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, staffCancel } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { ALL_PAYMENT_PERMISSIONS, SimAccount, cleanPayments, ensureTerms, onlyAccount, payingCustomer, simulatorAccount } from '../../support/payments';
import type { PayingCustomer } from '../../support/payments';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let acc: SimAccount;
let c: PayingCustomer;
let w: AmendWorld;
beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set('options', '-c enable_indexscan=off -c enable_indexonlyscan=off -c enable_bitmapscan=off');
  t = await makeApp({ DATABASE_URL: url.toString() });
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  await ensureTerms(t);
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

/**
 * Moves the rows to the end of their table, one by one in the reverse of `order`, without changing a value: afterwards a
 * sequential scan finds them in the opposite order. `guard` names the trigger that refuses even such an update; it is
 * off only inside this one transaction, which holds the table meanwhile.
 */
async function reverse(table: string, where: string, value: string, order: string, guard?: string): Promise<void> {
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query('BEGIN');
    if (guard) await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
    const { rows } = await owner.query<{ id: string }>(`SELECT id FROM ${table} WHERE "${where}" = $1 ORDER BY ${order} DESC`, [value]);
    expect(rows.length, `${table}: nothing to reorder`).toBeGreaterThan(1);
    for (const r of rows) await owner.query(`UPDATE ${table} SET id = id WHERE id = $1`, [r.id]);
    if (guard) await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${guard}`);
    await owner.query('COMMIT');
  } finally {
    await owner.end();
  }
}

const sorted = <T>(xs: T[]): T[] => [...xs].sort((a, b) => (String(a) < String(b) ? -1 : 1));

/** Two doubles, four travellers, two per-person extras and one for the booking; the deposit paid. */
async function twoRooms() {
  const b = await requestIn(t, c.cookie, w, {
    rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }, { roomOptionId: w.doubleId, travellers: [runner(w), supporter] }],
    extras: [{ extraId: w.extraId, travellerSlots: [1, 3] }, { extraId: w.transferId, quantity: 1 }],
  });
  await payDeposit(t, admin, acc, c, b);
  return b;
}
const rooms = (second: unknown, fourth: unknown) => [{ roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }, second] }, { roomOptionId: w.doubleId, travellers: [{ keepSlot: 3 }, fourth] }];
const extras = (transfers: number) => [{ extraId: w.extraId, travellerSlots: [1, 3] }, { extraId: w.transferId, quantity: transfers }];

describe('booking rows kept in another order', () => {
  it('a change previews and applies the same, and the audit lists the places in order', async () => {
    const b = await requestIn(t, c.cookie, w, { rooms: [{ roomOptionId: w.quadId, travellers: [runner(w), runner(w), runner(w), runner(w)] }] });
    await payDeposit(t, admin, acc, c, b);
    const half = (slot: number) => ({ participationType: 'runner_with_entry', raceDistanceId: w.halfId, replacesSlot: slot });
    const body = { expectedSnapshotVersion: 1, rooms: [{ roomOptionId: w.quadId, travellers: [{ keepSlot: 1 }, half(2), half(3), half(4)] }], extraNightsBefore: 0, extraNightsAfter: 0, extras: [], reasonCode: 'customer_request' };
    const preview = await admin.post(`/admin/bookings/${b.bookingId}/amendments/preview`, body);
    expect(preview.status).toBe(200);

    // Between the preview and the apply the rows move. Nothing about the booking changes.
    await reverse('booking_travellers', 'bookingId', b.bookingId, 'slot');
    const asKept = await t.prisma.$queryRaw<Array<{ slot: number }>>`SELECT slot FROM booking_travellers WHERE "bookingId" = ${b.bookingId}::uuid`;
    expect(asKept.map((r) => r.slot), 'the set-up did not reorder the rows').toEqual([4, 3, 2, 1]);

    const applied = await admin.post(`/admin/bookings/${b.bookingId}/amendments`, { ...body, previewDigest: preview.body.previewDigest }).set('Idempotency-Key', randomUUID());
    expect([applied.status, applied.body.code]).toEqual([201, undefined]);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: b.bookingId, action: 'bookings.booking.amended' } });
    expect((audit.changes as { retiredPlaces: { after: number[] } }).retiredPlaces.after).toEqual([2, 3, 4]);
  });

  it('the panel lists rooms, extras and stock holds in the same order', async () => {
    const b = await twoRooms();
    await staffAmend(t, admin, b.bookingId, { rooms: rooms({ keepSlot: 2 }, { keepSlot: 4 }), extras: extras(2) });
    await reverse('booking_rooms', 'bookingId', b.bookingId, 'id', 'booking_rooms_guard');
    await reverse('booking_extras', 'bookingId', b.bookingId, 'id', 'booking_extras_guard');
    await reverse('inventory_claims', 'bookingId', b.bookingId, '"poolId", id', 'inventory_claims_guard');

    const res = await admin.get(`/admin/bookings/${b.bookingId}`);
    expect(res.status).toBe(200);
    const view = res.body as { rooms: Array<{ id: string }>; extras: Array<{ id: string }>; claims: Array<{ id: string; poolId: string }> };
    expect([view.rooms.length, view.extras.length]).toEqual([2, 3]);
    expect(view.rooms.map((r) => r.id)).toEqual(sorted(view.rooms.map((r) => r.id)));
    expect(view.extras.map((r) => r.id)).toEqual(sorted(view.extras.map((r) => r.id)));
    const held = view.claims.map((x) => `${x.poolId} ${x.id}`);
    expect(new Set(view.claims.map((x) => x.poolId)).size, 'a pool with a released and a held claim').toBeLessThan(held.length);
    expect(held).toEqual(sorted(held));
  });

  it('the data export lists changes by booking and version, and cancellations by booking', async () => {
    const who = await payingCustomer(t);
    const mine = c;
    c = who;
    const first = await twoRooms();
    const second = await twoRooms();
    c = mine;
    for (const b of [first, second]) {
      await staffAmend(t, admin, b.bookingId, { rooms: rooms({ keepSlot: 2 }, { keepSlot: 4 }), extraNightsAfter: 1, extras: extras(1) });
      await staffAmend(t, admin, b.bookingId, { rooms: rooms({ keepSlot: 2 }, { keepSlot: 4 }), extraNightsAfter: 2, extras: extras(1) });
    }
    // Cancelled in the other order, so the order they were written is not the order of the bookings.
    for (const b of [second, first]) {
      const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: b.bookingId }, select: { version: true } });
      expect((await staffCancel(admin, b.bookingId, { version, reason: 'test' })).status).toBe(200);
    }
    for (const b of [first, second]) await reverse('booking_amendments', 'bookingId', b.bookingId, '"toVersion"', 'booking_amendments_append_only');

    const res = await t.http().get('/account/privacy/export').set('Cookie', who.cookie);
    expect(res.status).toBe(200);
    const sections = (res.body as { sections: Record<string, Array<{ bookingReference: string; toVersion?: number }>> }).sections;
    expect(sections.BookingAmendment!.map((r) => [r.bookingReference, r.toVersion])).toEqual([[first.reference, 2], [first.reference, 3], [second.reference, 2], [second.reference, 3]]);
    expect(sections.Cancellation!.map((r) => r.bookingReference)).toEqual([first.reference, second.reference]);
  });
});
