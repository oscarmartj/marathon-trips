// Task 23.4: what the API says about the rows of a booking does not depend on where PostgreSQL happens to keep them.
// The app of this file may not use an index scan, so a query without ORDER BY returns rows in their physical order, and
// each case rewrites the tables with the rows in reverse (same values) before it reads them. Both are things the database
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
import { ALL_PAYMENT_PERMISSIONS, SimAccount, cleanPayments, ensureTerms, onlyAccount, payingCustomer, simulatorAccount, deliver, eventFor, sim } from '../../support/payments';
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
 * Rewrites a table so a sequential scan finds the rows of `bookingId` in the reverse of `order`, without changing a value:
 * CLUSTER on a temporary index in the opposite direction, which leaves the order exactly known (moving rows by updating
 * them does not: PostgreSQL may put a new row version back into an earlier free place). Checked before it is relied on.
 */
async function reverse(table: string, bookingId: string, order: string[]): Promise<void> {
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    const columns = order.map((c) => `"${c}" DESC`).join(', ');
    await owner.query('SET enable_indexscan = off; SET enable_indexonlyscan = off; SET enable_bitmapscan = off');
    await owner.query('BEGIN');
    await owner.query(`CREATE INDEX mt_test_reverse ON ${table} ("bookingId", ${columns})`);
    await owner.query(`CLUSTER ${table} USING mt_test_reverse`);
    await owner.query('DROP INDEX mt_test_reverse');
    await owner.query('COMMIT');
    const found = await owner.query<{ id: string }>(`SELECT id FROM ${table} WHERE "bookingId" = $1`, [bookingId]);
    const wanted = await owner.query<{ id: string }>(`SELECT id FROM ${table} WHERE "bookingId" = $1 ORDER BY ${columns}`, [bookingId]);
    expect(wanted.rows.length, `${table}: nothing to reorder`).toBeGreaterThan(1);
    expect(found.rows, `${table}: the set-up did not reorder the rows`).toEqual(wanted.rows);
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
    await reverse('booking_travellers', b.bookingId, ['slot']);

    const applied = await admin.post(`/admin/bookings/${b.bookingId}/amendments`, { ...body, previewDigest: preview.body.previewDigest }).set('Idempotency-Key', randomUUID());
    expect([applied.status, applied.body.code]).toEqual([201, undefined]);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: b.bookingId, action: 'bookings.booking.amended' } });
    expect((audit.changes as { retiredPlaces: { after: number[] } }).retiredPlaces.after).toEqual([2, 3, 4]);
  });

  it('the panel lists rooms, extras and stock holds in the same order', async () => {
    const b = await twoRooms();
    await staffAmend(t, admin, b.bookingId, { rooms: rooms({ keepSlot: 2 }, { keepSlot: 4 }), extras: extras(2) });
    await reverse('booking_rooms', b.bookingId, ['id']);
    await reverse('booking_extras', b.bookingId, ['id']);
    await reverse('inventory_claims', b.bookingId, ['poolId', 'id']);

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
    for (const b of [first, second]) await reverse('booking_amendments', b.bookingId, ['toVersion']);

    const res = await t.http().get('/account/privacy/export').set('Cookie', who.cookie);
    expect(res.status).toBe(200);
    const sections = (res.body as { sections: Record<string, Array<{ bookingReference: string; toVersion?: number }>> }).sections;
    expect(sections.BookingAmendment!.map((r) => [r.bookingReference, r.toVersion])).toEqual([[first.reference, 2], [first.reference, 3], [second.reference, 2], [second.reference, 3]]);
    expect(sections.Cancellation!.map((r) => r.bookingReference)).toEqual([first.reference, second.reference]);
  });

  it('the data export lists blocked cancellation requests by booking and day', async () => {
    const who = await payingCustomer(t);
    const booked = async () => {
      const b = await requestIn(t, who.cookie, w, { rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }] });
      await payDeposit(t, admin, acc, who, b);
      // The balance is on its way at the bank, which blocks a cancellation and records that it was asked.
      expect((await who.pay(b.reference, { method: 'card' })).status).toBe(201);
      const p = (await t.prisma.payment.findMany({ where: { bookingId: b.bookingId }, orderBy: { attemptNumber: 'asc' } })).at(-1)!;
      sim.settle(acc.id, p.providerPaymentRef!, 'pending');
      expect((await deliver(t, acc, await eventFor(t, acc, p.id, { status: 'pending' }))).outcome).toBe('processed');
      return b;
    };
    const first = await booked();
    const second = await booked();
    // Asked in the other order, so the order they were written is not the order of the bookings.
    for (const b of [second, first]) {
      const { version } = await t.prisma.booking.findUniqueOrThrow({ where: { id: b.bookingId }, select: { version: true } });
      expect((await staffCancel(admin, b.bookingId, { version, reason: 'test' })).body.code).toBe('cancellation_blocked_by_pending_payment');
    }
    // And one from an earlier day, written last: the API cannot be asked on a past day.
    await t.prisma.$executeRawUnsafe(
      `INSERT INTO cancellation_requests (id, "bookingId", "requestedBy", "requestedById", "businessDate", "blockedReason", "quoteDigest") VALUES (gen_random_uuid(), $1::uuid, 'customer', gen_random_uuid(), DATE '2026-01-05', 'cancellation_blocked_by_pending_payment', repeat('a', 64))`, first.bookingId);

    const res = await t.http().get('/account/privacy/export').set('Cookie', who.cookie);
    expect(res.status).toBe(200);
    const rows = (res.body as { sections: Record<string, Array<{ bookingReference: string; businessDate: string }>> }).sections.CancellationRequest!;
    expect(rows.map((r) => [r.bookingReference, r.businessDate.slice(0, 10) === '2026-01-05'])).toEqual([[first.reference, true], [first.reference, false], [second.reference, false]]);
  });
});
