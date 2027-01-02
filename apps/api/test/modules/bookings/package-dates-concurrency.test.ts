// Task 22.1 (plan docs/plans/22.1-move-package-dates.md, sections 3 and 4): the dates of a package change while somebody is
// buying it, changing or cancelling a booking of it, on a real PostgreSQL. Each order is forced with real locks.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { AmendWorld, amendWorld, retireAmendWorlds } from '../../support/amendments';
import { cleanBookingEvents } from '../../support/bookings';
import { activePolicy, assignPolicy, pct, setCustomerCancellations } from '../../support/cancellations';
import { closeCatalogue } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff } from '../../support/closed-edition';
import { PackageDates, SOLD, amend, cancelOwn, daysUntil, editPackage, footprint, moveDates, packageOf, requested, shifted, soldIn, ymd } from '../../support/package-dates';
import { cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { daysFromToday, trip } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let f: SalesFlows;
beforeAll(async () => {
  t = await makeApp();
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  admin = await salesStaff(t);
  f = new SalesFlows(t, admin, await ownerClient(t), acc);
  await ensureTerms(t);
  await setCustomerCancellations(t, true);
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await setCustomerCancellations(t, false);
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

type Short = { status: number; code: unknown };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Sends the request now (a supertest request waits for its `then`). */
const start = (p: PromiseLike<{ status: number; body: { code?: string } }>): Promise<Short> => Promise.resolve(p).then((r) => ({ status: r.status, code: r.body.code }));

/** Holds what `sql` locks, in a session of its own, while `during` runs; then lets go. */
async function holding(sql: string, params: unknown[], during: () => Promise<void>): Promise<void> {
  const holder = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(sql, params);
    await during();
    await holder.query('COMMIT');
  } finally {
    await holder.end();
  }
}

/** Waits until `n` sessions of the API wait for a lock: the steps under test have got as far as they can. */
async function untilBlocked(n: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await t.prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= n) return;
    await pause(25);
  }
  throw new Error(`fewer than ${n} sessions are waiting`);
}

const bookingsOf = (w: AmendWorld) => t.prisma.booking.findMany({ where: { packageId: w.pkgId }, orderBy: { createdAt: 'asc' } });
/** The dates of the package and of every live booking of it are the same dates. */
async function expectTogether(w: AmendWorld, dates: PackageDates): Promise<void> {
  expect(await packageOf(admin, w.pkgId)).toMatchObject(dates);
  for (const b of await bookingsOf(w)) {
    if (['cancelled', 'declined', 'expired'].includes(b.status)) continue;
    expect([ymd(b.departureDate), ymd(b.returnDate), ymd(b.balanceDueDate)]).toEqual([dates.checkInDate, dates.checkOutDate, dates.balanceDueDate]);
  }
}
/** Nights added at the end and more time to pay: a move nobody has to be asked about, so it can race with a sale. */
const longer = (days: number): PackageDates => ({ ...shifted(days), checkInDate: SOLD.checkInDate });
const POOL = 'SELECT 1 FROM inventory_pools WHERE id = $1::uuid FOR UPDATE';

describe('a request that is being saved', () => {
  it('first: the move waits for it, starts again and takes it along', async () => {
    const w = await amendWorld(admin);
    await soldIn(f, w, 'approved');
    let request!: Promise<unknown>;
    let move!: Promise<Short>;
    await holding(POOL, [w.roomPoolId], async () => {
      request = requested(t, w);
      await untilBlocked(1);
      move = start(moveDates(admin, w.pkgId, longer(21)));
      await untilBlocked(2);
    });
    await request;
    expect((await move).status).toBe(201);
    expect((await bookingsOf(w)).map((b) => b.currentSnapshotVersion)).toEqual([2, 2]);
    await expectTogether(w, longer(21));
    const [task] = await t.prisma.task.findMany({ where: { entityId: w.pkgId } });
    for (const b of await bookingsOf(w)) expect(task!.description).toContain(b.reference);
  });

  it('first: the ordinary change of the package waits for it and is refused', async () => {
    const w = await amendWorld(admin);
    let request!: Promise<unknown>;
    let edit!: Promise<Short>;
    await holding(POOL, [w.roomPoolId], async () => {
      request = requested(t, w);
      await untilBlocked(1);
      edit = start(editPackage(admin, w.pkgId, longer(21)));
      await untilBlocked(2);
    });
    await request;
    expect(await edit).toEqual({ status: 409, code: 'package_has_live_bookings' });
    await expectTogether(w, SOLD);
  });

  it('second: it waits for the move, or for the ordinary change, and is sold with the new dates', async () => {
    for (const how of ['move', 'edit'] as const) {
      const w = await amendWorld(admin);
      if (how === 'move') await soldIn(f, w, 'approved');
      // Read before: the page's own read of the package would wait for the lock below, instead of the change.
      const { version } = await packageOf(admin, w.pkgId);
      let moved!: Promise<Short>;
      let request!: Promise<unknown>;
      // What the package offers is read after the package is locked: holding it stops both changes with the package in their hands.
      await holding('LOCK TABLE package_entry_options IN ACCESS EXCLUSIVE MODE', [], async () => {
        moved = start(how === 'move' ? moveDates(admin, w.pkgId, longer(21), { version }) : admin.patch(`/admin/catalogue/packages/${w.pkgId}`, { version, ...longer(21) }));
        await untilBlocked(1);
        request = requested(t, w);
        await untilBlocked(2);
      });
      expect((await moved).status).toBe(how === 'move' ? 201 : 200);
      await request;
      expect((await bookingsOf(w)).at(-1)!.currentSnapshotVersion).toBe(1);
      await expectTogether(w, longer(21));
    }
  });

  it('all at once, again and again: never one with the old dates', async () => {
    const w = await amendWorld(admin);
    for (const days of [3, 6, 9]) {
      const results = await Promise.allSettled([requested(t, w), requested(t, w), start(moveDates(admin, w.pkgId, longer(days))), requested(t, w)]);
      for (const r of results) if (r.status === 'rejected') expect(String(r.reason)).toMatch(/busy_try_again/);
      const { checkOutDate } = await packageOf(admin, w.pkgId);
      await expectTogether(w, checkOutDate === longer(days).checkOutDate ? longer(days) : longer(daysUntil(checkOutDate) - daysUntil(SOLD.checkOutDate)));
    }
  });
});

describe('two moves at once', () => {
  it('to different dates: one wins, the other is told to reload, and the bookings move once', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    const { version } = await packageOf(admin, w.pkgId);
    const results = await Promise.all([7, 14].map(async (days) => ({ days, ...(await start(moveDates(admin, w.pkgId, longer(days), { version }))) })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.code).toBe('version_conflict');
    expect((await f.booking(s.bookingId)).currentSnapshotVersion).toBe(2);
    await expectTogether(w, longer(results.find((r) => r.status === 201)!.days));
    expect(await t.prisma.packageDateMove.count({ where: { packageId: w.pkgId } })).toBe(1);
  });

  it.each([1, 0])('with the same key (%i bookings): one move, and the same answer twice', async (bookings) => {
    const w = await amendWorld(admin);
    if (bookings > 0) await soldIn(f, w, 'confirmed');
    const { version } = await packageOf(admin, w.pkgId);
    const key = randomUUID();
    const results = await Promise.all([1, 2].map(() => moveDates(admin, w.pkgId, longer(7), { key, version })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(new Set(results.map((r) => r.body.moveId)).size).toBe(1);
    expect(await t.prisma.packageDateMove.count({ where: { packageId: w.pkgId } })).toBe(1);
    await expectTogether(w, longer(7));
  });
});

describe('a booking that is changing', () => {
  it('a customer cancels while the package moves: the penalty is the one shown, or the page is out of date', async () => {
    for (let i = 0; i < 3; i++) {
      const w = await amendWorld(admin);
      await assignPolicy(admin, w.pkgId, (await activePolicy(admin, [pct(daysUntil(SOLD.checkInDate) + 10, 1000), pct(0, 10_000)])).id);
      const s = await soldIn(f, w, 'confirmed');
      const confirm = (await moveDates(admin, w.pkgId, shifted(21))).body.confirmationDigest as string;
      const [own, move] = await Promise.all([cancelOwn(t, s), start(moveDates(admin, w.pkgId, shifted(21), { confirm }))]);
      // Cancelled first, the booking is no longer on the list somebody said yes to: they are asked again, about nobody.
      if (move.status === 409) {
        expect([move.code, own.cancelled.status]).toEqual(['package_move_needs_confirmation', 201]);
        expect((await moveDates(admin, w.pkgId, shifted(21))).status).toBe(201);
      } else expect(move.status).toBe(201);
      const record = await t.prisma.cancellation.findUnique({ where: { bookingId: s.bookingId } });
      if (own.cancelled.status === 201) expect(record!.penaltyMinor.toString()).toBe(own.quote.body.penaltyMinor);
      else expect([own.cancelled.status, own.cancelled.body.code, record]).toEqual([409, 'cancellation_quote_changed', null]);
      await expectTogether(w, shifted(21));
    }
  });

  it('staff change a booking while the package moves: the dates of the move stay, whichever comes first', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    const [change, move] = await Promise.allSettled([amend(t, admin, s.bookingId, { extraNightsAfter: 1 }), start(moveDates(admin, w.pkgId, longer(21)))]);
    expect(move).toMatchObject({ status: 'fulfilled', value: { status: 201 } });
    const b = await f.booking(s.bookingId);
    if (change.status === 'rejected') expect(String(change.reason)).toMatch(/version_conflict/);
    expect([ymd(b.departureDate), ymd(b.returnDate)]).toEqual([trip.start, change.status === 'fulfilled' ? daysFromToday(195) : daysFromToday(194)]);
  });

  it('a payment that starts while the package moves is waited for, and stops the move', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    const before = await packageOf(admin, w.pkgId);
    const [paid, move] = await Promise.all([start(s.c.pay(s.reference, { method: 'card' })), start(moveDates(admin, w.pkgId, longer(21)))]);
    if (move.status === 201) {
      await expectTogether(w, longer(21));
      // The payment that came second is for the new plan.
      expect([201, 409]).toContain(paid.status);
    } else {
      expect([paid.status, move]).toEqual([201, { status: 409, code: 'package_move_blocked' }]);
      expect(await packageOf(admin, w.pkgId)).toEqual(before);
      expect(await footprint(t, w.pkgId)).toContain('"currentSnapshotVersion":1');
    }
  });
});
