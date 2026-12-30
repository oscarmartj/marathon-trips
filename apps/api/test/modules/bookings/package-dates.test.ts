// Task 22.1 (plan docs/plans/22.1-move-package-dates.md): the dates of a package with live bookings. The ordinary change
// is refused; the explicit move takes the package and every booking with it, and all that hangs on the dates follows.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKAGE_MOVE_SETTINGS } from '../../../src/modules/bookings';
import { SettingsService } from '../../../src/platform/flags/flags.service';
import { PermissionRegistry } from '../../../src/platform/access/permissions';
import { planItems } from '../../../src/modules/payments/core/schedule';
import { PaymentRemindersService } from '../../../src/modules/payments/core/reminders.service';
import { TestApp, makeApp } from '../../support/auth';
import { AmendWorld, amendWorld, retireAmendWorlds } from '../../support/amendments';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, staffCancel } from '../../support/bookings';
import { activePolicy, assignPolicy, pct, setCustomerCancellations } from '../../support/cancellations';
import { CATALOGUE_AND_PRICING, P, closeCatalogue, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff, setEdition } from '../../support/closed-edition';
import {
  LiveState, SOLD, addDays, amend, cancelOwn, daysUntil, editPackage, footprint, moveConfirmed, moveDates, packageOf, planOf, requested, shifted, snapshotOf, soldIn, todayHere, ymd,
} from '../../support/package-dates';
import { SimAccount, cleanPayments, deliver, ensureTerms, eventFor, onlyAccount, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';
import { must } from '../../support/pricing';
import { daysFromToday, longDate, trip } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const MOVE = 'bookings.booking.moveDates';
const LIVE: LiveState[] = ['requested', 'approved', 'deposit_paid', 'confirmed', 'balance_paid'];
/** deposit_paid only stays that way when staff confirm by hand. */
const worldFor = (state: LiveState): Promise<AmendWorld> => amendWorld(admin, { autoConfirm: state !== 'deposit_paid' });

let t: TestApp;
let admin: Client;
let f: SalesFlows;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  admin = await salesStaff(t);
  f = new SalesFlows(t, admin, await ownerClient(t), acc);
  await ensureTerms(t);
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

const datesOf = async (bookingId: string) => {
  const b = await f.booking(bookingId);
  return { departure: ymd(b.departureDate), return: ymd(b.returnDate), balance: ymd(b.balanceDueDate) };
};
const tasksOf = (packageId: string) => t.prisma.task.findMany({ where: { entityType: 'Package', entityId: packageId, source: 'system' } });

describe('changing the package by its own route', () => {
  it.each(LIVE)('is refused while a booking is %s, and says how many bookings', async (state) => {
    const w = await worldFor(state);
    const s = await soldIn(f, w, state);
    const before = await footprint(t, w.pkgId);
    const res = await editPackage(admin, w.pkgId, shifted(21));
    expect([res.status, res.body.code, res.body.bookings]).toEqual([409, 'package_has_live_bookings', 1]);
    expect(res.body.fields).toEqual(['checkInDate', 'checkOutDate', 'balanceDueDate']);
    expect(await footprint(t, w.pkgId)).toBe(before);
    expect(await datesOf(s.bookingId)).toEqual({ departure: trip.start, return: trip.end, balance: trip.balanceDue });
  });

  it('refuses each date on its own, counts every live booking, and takes the same date as no change', async () => {
    const w = await amendWorld(admin);
    await requested(t, w);
    await requested(t, w);
    for (const [field, value] of [['checkInDate', daysFromToday(169)], ['checkOutDate', daysFromToday(174)], ['balanceDueDate', daysFromToday(92)]] as const) {
      const res = await editPackage(admin, w.pkgId, { [field]: value });
      expect([field, res.status, res.body.code, res.body.bookings, res.body.fields]).toEqual([field, 409, 'package_has_live_bookings', 2, [field]]);
    }
    const same = await editPackage(admin, w.pkgId, { ...SOLD, name: { 'en-AU': 'A better name' } });
    expect([same.status, same.body.name]).toEqual([200, { 'en-AU': 'A better name' }]);
  });

  it('works as before with no bookings, and once every booking is declined or cancelled', async () => {
    const w = await amendWorld(admin);
    expect((await editPackage(admin, w.pkgId, shifted(1))).status).toBe(200);
    expect((await editPackage(admin, w.pkgId, SOLD)).status).toBe(200);
    const declined = await requested(t, w);
    const cancelled = await soldIn(f, w, 'approved');
    expect((await editPackage(admin, w.pkgId, shifted(1))).body.bookings).toBe(2);
    await must(admin.post(`/admin/bookings/${declined.bookingId}/decline`, { version: 0, reason: 'Full' }), 'decline');
    expect((await editPackage(admin, w.pkgId, shifted(1))).body.bookings).toBe(1);
    await must(staffCancel(admin, cancelled.bookingId, { version: (await f.booking(cancelled.bookingId)).version, reason: 'Asked' }), 'cancel');
    expect((await editPackage(admin, w.pkgId, shifted(1))).status).toBe(200);
    expect(await datesOf(cancelled.bookingId)).toMatchObject({ departure: trip.start });
  });
});

describe('a later change of the package never reaches a booking already sold', () => {
  it('the deposit can change for new sales: the booking, its approval and its next change keep the deposit it was sold with', async () => {
    const w = await amendWorld(admin);
    const waiting = await requested(t, w);
    const paid = await soldIn(f, w, 'confirmed');
    await must(editPackage(admin, w.pkgId, { deposit: { mode: 'percent', bps: 9000 } }), 'deposit');

    await must(f.approve(waiting.bookingId), 'approve');
    expect((await planOf(t, waiting.bookingId)).map(([kind, amount]) => [kind, amount])).toEqual([['deposit', 100_000n], ['balance', 32_500n]]);

    // A$1,325 → A$1,700 with a second supporter: A$500 a person is A$1,500, never 90 % of the new total (A$1,530).
    const p = await amend(t, admin, paid.bookingId, { rooms: [{ roomOptionId: w.quadId, travellers: [{ keepSlot: 1 }, { keepSlot: 2 }, { participationType: 'supporter' }] }] });
    expect(p.price.depositMinor).toBe('150000');
    expect((await f.booking(paid.bookingId)).depositMinor).toBe(150_000n);
    // A new sale takes the new deposit: 90 % of A$1,325.
    expect((await f.booking((await requested(t, w)).bookingId)).depositMinor).toBe(119_250n);
  });

  it('dates: after a package was moved some other way, a change of the booking keeps the dates it was sold with', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    await editPackage(admin, w.pkgId, shifted(21));
    // A package moved before this rule existed: its dates and those of the booking differ.
    await t.prisma.$executeRawUnsafe(`UPDATE packages SET "checkInDate" = '${daysFromToday(191)}', "checkOutDate" = '${daysFromToday(194)}', "balanceDueDate" = '${daysFromToday(130)}' WHERE id = $1::uuid`, w.pkgId);
    const p = await amend(t, admin, s.bookingId, { extraNightsAfter: 1 });
    expect([p.departureDate, p.returnDate, p.price.balanceDueDate]).toEqual([trip.start, daysFromToday(174), trip.balanceDue]);
    expect(await datesOf(s.bookingId)).toEqual({ departure: trip.start, return: daysFromToday(174), balance: trip.balanceDue });
  });

  it('a booking sold before the deposit terms were stored keeps the amount of its deposit', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    await stripTerms(s.bookingId);
    await must(editPackage(admin, w.pkgId, { deposit: { mode: 'percent', bps: 9000 } }), 'deposit');
    const p = await amend(t, admin, s.bookingId, { extraNightsAfter: 1 });
    expect([p.newTotalMinor, p.price.depositMinor]).toEqual(['162500', '100000']);
  });
});

/** Runs SQL as the owner of the tables, in one transaction, for what no route can do. */
async function asOwner(run: (db: pg.Client) => Promise<unknown>): Promise<void> {
  const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await run(db);
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}

/** Makes a booking look as those sold before task 22.1 (snapshots never change, so the owner does it with the trigger off). */
const stripTerms = (bookingId: string): Promise<void> => asOwner(async (db) => {
  await db.query('ALTER TABLE booking_snapshots DISABLE TRIGGER booking_snapshots_append_only');
  const r = await db.query(`UPDATE booking_snapshots SET "priceBreakdown" = "priceBreakdown" - 'depositTerms' WHERE "bookingId" = $1::uuid AND "priceBreakdown" ? 'depositTerms'`, [bookingId]);
  await db.query('ALTER TABLE booking_snapshots ENABLE TRIGGER booking_snapshots_append_only');
  expect(r.rowCount).toBe(1);
});

describe('moving the package and its bookings', () => {
  // The booking is A$1,325 with A$1,000 paid. Days are counted from today; the trip was sold for `daysUntil(trip.start)`.
  it.each([
    ['later, out of the 100 % tier', 21, [[10, 1000], [null, 10_000]], '100000', '13250', '86750'],
    ['later, from 50 % to 10 %', 21, [[10, 1000], [-10, 5000], [null, 10_000]], '66250', '13250', '86750'],
    ['earlier, from 50 % to 100 %, once confirmed', -21, [[10, 1000], [-10, 5000], [null, 10_000]], '66250', '100000', '0'],
    ['later, within the same tier', 5, [[10, 1000], [-10, 5000], [null, 10_000]], '66250', '66250', '33750'],
  ] as Array<[string, number, Array<[number | null, number]>, string, string, string]>)('the customer who then cancels owes the tier of the new date: %s', async (_name, days, tiers, before, after, refundable) => {
    const w = await amendWorld(admin);
    const sold = daysUntil(SOLD.checkInDate);
    await assignPolicy(admin, w.pkgId, (await activePolicy(admin, tiers.map(([from, bps]) => pct(from === null ? 0 : sold + from, bps)))).id);
    const s = await soldIn(f, w, 'confirmed');
    expect((await admin.get(`/admin/bookings/${s.bookingId}/cancellation-quote`)).body.penaltyMinor).toBe(before);

    const { asked } = await moveConfirmed(admin, w.pkgId, shifted(days));
    expect(asked.body.worseOff.map((x: Record<string, unknown>) => [x.reference, x.penaltyBeforeMinor, x.penaltyAfterMinor])).toEqual([[s.reference, before, after]]);
    await setCustomerCancellations(t, true);
    const { quote, cancelled } = await cancelOwn(t, s);
    expect([quote.body.daysBeforeDeparture, quote.body.penaltyMinor, quote.body.refundableMinor]).toEqual([sold + days, after, refundable]);
    expect(cancelled.status, String(cancelled.body.code)).toBe(201);
    const record = await t.prisma.cancellation.findUniqueOrThrow({ where: { bookingId: s.bookingId } });
    expect([record.daysBeforeDeparture, record.penaltyMinor, record.refundableMinor, record.snapshotVersion]).toEqual([sold + days, BigInt(after), BigInt(refundable), 2]);
  });

  it('writes a new snapshot for every booking in every state it can move, with the same price, and leaves the old one', async () => {
    const w = await amendWorld(admin, { autoConfirm: false });
    const nights = { extraNightsBefore: 1, extraNightsAfter: 2 };
    const sold = [await soldIn(f, w, 'requested', nights), await soldIn(f, w, 'approved'), await soldIn(f, w, 'deposit_paid', nights)];
    const last = await soldIn(f, w, 'deposit_paid');
    await must(f.confirm(last.bookingId), 'confirm');
    sold.push(last);
    const other = await soldIn(f, await amendWorld(admin), 'approved');
    const before = await Promise.all(sold.map(async (s) => ({ b: await f.booking(s.bookingId), v1: await snapshotOf(t, s.bookingId, 1) })));
    const mails = await t.prisma.outboundEmail.count();

    const res = (await moveConfirmed(admin, w.pkgId, shifted(21))).moved;
    expect([res.status, res.body.created, res.body.movedBookings]).toEqual([201, true, 4]);
    expect(await packageOf(admin, w.pkgId)).toMatchObject({ checkInDate: daysFromToday(191), checkOutDate: daysFromToday(194), balanceDueDate: daysFromToday(130) });

    for (const [i, s] of sold.entries()) {
      const { b, v1 } = before[i]!;
      const now = await f.booking(s.bookingId);
      const v2 = await snapshotOf(t, s.bookingId, 2);
      const withNights = i === 0 || i === 2;
      expect([now.status, now.currentSnapshotVersion, now.totalMinor, now.depositMinor, now.version]).toEqual([b.status, 2, b.totalMinor, b.depositMinor, b.version + 1]);
      expect(await datesOf(s.bookingId)).toEqual({ departure: withNights ? daysFromToday(190) : daysFromToday(191), return: withNights ? daysFromToday(196) : daysFromToday(194), balance: daysFromToday(130) });
      // Version 1 is as it was; version 2 is the same but for its dates.
      expect(await snapshotOf(t, s.bookingId, 1)).toEqual(v1);
      expect([v2.kind, v2.configuration, v2.priceVersionId, v2.cancellationPolicyId]).toEqual(['amendment', v1.configuration, v1.priceVersionId, v1.cancellationPolicyId]);
      expect(v2.priceBreakdown).toEqual({ ...(v1.priceBreakdown as object), departureDate: ymd(now.departureDate), returnDate: ymd(now.returnDate), balanceDueDate: daysFromToday(130) });
      const a = await t.prisma.bookingAmendment.findFirstOrThrow({ where: { bookingId: s.bookingId } });
      expect([a.fromVersion, a.toVersion, a.initiatedBy, a.changes, a.priceDifferenceMinor, a.packageDateMoveId]).toEqual([1, 2, 'staff', ['dates'], 0n, res.body.moveId]);
      const audit = await t.prisma.auditLog.findMany({ where: { entityId: s.bookingId, action: 'bookings.booking.dates_moved' } });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]!.changes)).toContain(daysFromToday(191).slice(0, 8));
      expect((await t.prisma.auditPiiValue.findFirstOrThrow({ where: { auditLogId: audit[0]!.id, field: '_reason' } })).after).toBe('The organiser moved the race');
      expect(await t.prisma.outboxEvent.count({ where: { aggregateId: s.bookingId, type: 'bookings.booking.dates_moved' } })).toBe(1);
      expect(await t.prisma.outboxEvent.count({ where: { aggregateId: s.bookingId, type: 'bookings.booking.amended' } })).toBe(0);
    }
    expect((await f.booking(other.bookingId)).currentSnapshotVersion).toBe(1);

    // One task for staff, with every booking and no personal data; nobody was written to.
    const tasks = await tasksOf(w.pkgId);
    expect(tasks).toHaveLength(1);
    for (const s of sold) expect(tasks[0]!.description).toContain(s.reference);
    expect(tasks[0]!.title).toContain('4 bookings');
    expect(tasks[0]!.description).toMatch(/nobody was told/i);
    expect(`${tasks[0]!.title} ${tasks[0]!.description}`).not.toMatch(/Ada|example\.test|organiser moved/);
    expect(await t.prisma.outboundEmail.count()).toBe(mails);
    const move = await t.prisma.packageDateMove.findUniqueOrThrow({ where: { id: res.body.moveId } });
    expect([ymd(move.fromCheckInDate), ymd(move.toCheckInDate), ymd(move.fromBalanceDueDate), ymd(move.toBalanceDueDate), move.bookings]).toEqual([trip.start, daysFromToday(191), trip.balanceDue, daysFromToday(130), 4]);
  });

  it('the balance, its reminder, the documents and the trip lists follow the new dates', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed', { extras: [{ extraId: w.transferId, quantity: 1 }] });
    // A link sent for the old plan stops working, as with any other change.
    const link = (await must(f.sendLink(s.bookingId), 'link', 201)).body.id as string;
    const deposit = (await planOf(t, s.bookingId))[0]!;
    await moveConfirmed(admin, w.pkgId, shifted(21));
    expect(await planOf(t, s.bookingId)).toEqual([deposit, ['balance', 40_500n, daysFromToday(130)]]);
    expect((await t.prisma.paymentLink.findUniqueOrThrow({ where: { id: link } })).status).toBe('revoked');

    const reminders = t.app.get(PaymentRemindersService);
    const sweep = async (day: string) => (await reminders.run(new Date(`${day}T10:00:00+10:00`), { bookingId: s.bookingId })).queued;
    expect(await sweep(addDays(trip.balanceDue, -14))).toBe(0);
    expect(await sweep(addDays(daysFromToday(130), -14))).toBe(1);

    const doc = async (kind: string) => {
      const res = await t.http().get(`/account/bookings/${s.reference}/documents/${kind}`).set('Cookie', s.c.cookie).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (x: Buffer) => chunks.push(x));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      return (res.body as Buffer).toString('latin1');
    };
    for (const kind of ['confirmation', 'itinerary']) {
      const text = await doc(kind);
      expect([kind, text.includes(longDate(daysFromToday(191))), text.includes(longDate(daysFromToday(194))), text.includes(longDate(trip.start))]).toEqual([kind, true, true, false]);
    }
    await f.payNext(s);
    expect((await f.booking(s.bookingId)).status).toBe('balance_paid');
    expect(await doc('voucher')).toContain(longDate(daysFromToday(191)));

    const request = (await t.http().get(`/booking-requests/${s.reference}`).set('Cookie', s.c.cookie)).body;
    expect([request.departureDate, request.price.returnDate, 'depositTerms' in request.price]).toEqual([daysFromToday(191), daysFromToday(194), false]);
    const account = (await t.http().get(`/account/bookings/${s.reference}`).set('Cookie', s.c.cookie)).body;
    expect(JSON.stringify(account)).not.toContain(trip.start);
    const lists = await staffClient(t, ['tripops.lists.read', P.packageRead]);
    const rooming = (await must(lists.get(`/admin/trip-ops/trips/${w.pkgId}/rooming-list`), 'rooming')).body;
    expect([rooming.trip.checkInDate, rooming.hotels[0].rooms[0].checkIn, rooming.hotels[0].rooms[0].checkOut]).toEqual([daysFromToday(191), daysFromToday(191), daysFromToday(194)]);
    const transfers = JSON.stringify((await must(lists.get(`/admin/trip-ops/trips/${w.pkgId}/transfers`), 'transfers')).body);
    expect([transfers.includes(s.reference), transfers.includes(daysFromToday(191)), transfers.includes(trip.start)]).toEqual([true, true, false]);
  });

  it('a change of the booking after the move keeps the new dates and the price it was sold at, even when a price rule counts the days before the trip', async () => {
    const w = await amendWorld(admin);
    // 10 % off when booked early enough for the date it was sold with, not for the new one.
    await must(admin.post('/admin/pricing/rules', {
      label: 'Early', scopeType: 'package', packageId: w.pkgId, kind: 'early_bird', direction: 'discount', effectMode: 'percent', valueBps: 1000, per: 'booking', appliesTo: 'subtotal',
      priority: 1, stackable: true, enabled: true, conditions: { minDaysBeforeCheckIn: daysUntil(SOLD.checkInDate) - 5 },
    }), 'rule', 201);
    const s = await soldIn(f, w, 'confirmed');
    expect((await f.booking(s.bookingId)).totalMinor).toBe(119_250n);
    await moveConfirmed(admin, w.pkgId, shifted(-21));
    expect((await f.booking(s.bookingId)).totalMinor).toBe(119_250n);
    const p = await amend(t, admin, s.bookingId, { extraNightsAfter: 1 });
    expect([p.basisDriftMinor, p.newTotalMinor, p.departureDate, p.returnDate, p.price.balanceDueDate]).toEqual(['0', '146250', daysFromToday(149), daysFromToday(153), daysFromToday(88)]);
    // And a second move of a booking already changed: only the dates again.
    await moveConfirmed(admin, w.pkgId, SOLD);
    expect(await datesOf(s.bookingId)).toEqual({ departure: trip.start, return: daysFromToday(174), balance: trip.balanceDue });
    expect([(await f.booking(s.bookingId)).totalMinor, (await f.booking(s.bookingId)).currentSnapshotVersion]).toEqual([146_250n, 4]);
  });

  it('a request nobody reviewed never outlives the new departure', async () => {
    const w = await amendWorld(admin);
    const s = await requested(t, w);
    const soon = addDays(todayHere(), 1);
    await moveConfirmed(admin, w.pkgId, { checkInDate: soon, checkOutDate: addDays(soon, 3), balanceDueDate: soon });
    expect((await f.booking(s.bookingId)).requestExpiresAt).toEqual(new Date(`${soon}T00:00:00+10:00`));
  });

  it('with no bookings it moves the package, records it and opens no task', async () => {
    const w = await amendWorld(admin);
    const res = await moveDates(admin, w.pkgId, shifted(7));
    expect([res.status, res.body.movedBookings]).toEqual([201, 0]);
    expect((await packageOf(admin, w.pkgId)).checkInDate).toBe(daysFromToday(177));
    expect(await tasksOf(w.pkgId)).toEqual([]);
  });
});

describe('what a person has to confirm by name', () => {
  /** Ten per cent until ten days before the date sold, everything after. */
  const steep = async (w: AmendWorld) => assignPolicy(admin, w.pkgId, (await activePolicy(admin, [pct(daysUntil(SOLD.checkInDate) - 10, 1000), pct(0, 10_000)])).id);

  it('a trip brought forward: each customer worse off, with the money and the dates, and nothing moves without a yes to that list', async () => {
    const w = await amendWorld(admin);
    await steep(w);
    const paid = await soldIn(f, w, 'confirmed');
    const waiting = await requested(t, w, { extraNightsBefore: 1 });
    const before = await footprint(t, w.pkgId);
    const asked = await moveDates(admin, w.pkgId, shifted(-21));
    expect([asked.status, asked.body.code, asked.body.bookings, asked.body.stale, asked.body.paidInFull]).toEqual([409, 'package_move_needs_confirmation', 2, false, []]);
    expect(asked.body.worseOff).toEqual([
      { bookingId: paid.bookingId, reference: paid.reference, why: ['penalty_higher_today', 'penalty_rises_sooner', 'other_nights', 'payment_due_sooner'], currency: 'AUD', penaltyBeforeMinor: '13250', penaltyAfterMinor: '100000', departureBefore: trip.start, departureAfter: daysFromToday(149),
        returnBefore: trip.end, returnAfter: daysFromToday(152), nightsBefore: 3, nightsAfter: 3, dueSooner: [{ amountMinor: '32500', before: trip.balanceDue, after: daysFromToday(88) }] },
      // Nothing paid yet, but every step of the penalty will come sooner for them too.
      { bookingId: waiting.bookingId, reference: waiting.reference, why: ['penalty_rises_sooner', 'other_nights', 'payment_due_sooner'], currency: 'AUD', penaltyBeforeMinor: '0', penaltyAfterMinor: '0', departureBefore: daysFromToday(169), departureAfter: daysFromToday(148),
        returnBefore: trip.end, returnAfter: daysFromToday(152), nightsBefore: 4, nightsAfter: 4, dueSooner: [{ amountMinor: '62500', before: trip.balanceDue, after: daysFromToday(88) }] },
    ]);
    const digest = asked.body.confirmationDigest as string;

    // A yes to another list, to other dates, or from before another customer joined it, is no yes.
    for (const res of [await moveDates(admin, w.pkgId, shifted(-21), { confirm: 'a'.repeat(64) }), await moveDates(admin, w.pkgId, shifted(-22), { confirm: digest })]) expect([res.status, res.body.code, res.body.stale]).toEqual([409, 'package_move_needs_confirmation', true]);
    expect(await footprint(t, w.pkgId)).toBe(before);
    const late = await requested(t, w);
    const stale = await moveDates(admin, w.pkgId, shifted(-21), { confirm: digest });
    expect([stale.status, stale.body.stale, stale.body.worseOff.length]).toEqual([409, true, 3]);
    expect((await f.booking(paid.bookingId)).currentSnapshotVersion).toBe(1);
    expect(await tasksOf(w.pkgId)).toEqual([]);

    const fresh = stale.body.confirmationDigest as string;
    await must(moveDates(admin, w.pkgId, shifted(-21), { confirm: fresh }), 'move', 201);
    const confirmedOf = async (id: string) => {
      const changes = (await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: 'bookings.booking.dates_moved' } })).changes as { _context: Record<string, unknown>; confirmedWorseOff: { after: string[] } };
      return { ...changes._context, confirmedWorseOff: changes.confirmedWorseOff.after };
    };
    expect(await confirmedOf(paid.bookingId)).toMatchObject({ confirmedWorseOff: ['penalty_higher_today', 'penalty_rises_sooner', 'other_nights', 'payment_due_sooner'], penaltyBeforeMinor: '13250', penaltyAfterMinor: '100000', confirmationDigest: fresh });
    expect(await confirmedOf(late.bookingId)).toMatchObject({ confirmedWorseOff: ['penalty_rises_sooner', 'other_nights', 'payment_due_sooner'], confirmationDigest: fresh });
    const [task] = await tasksOf(w.pkgId);
    expect(task!.description!.split('\n')[0]).toBe(`These customers are worse off (other or fewer nights, a payment due sooner or a dearer cancellation): contact them first (3): ${[paid, waiting, late].map((s) => s.reference).join(', ')}`);
  });

  it('a trip that only grows at its end asks nothing, and a yes nobody asked for is refused', async () => {
    const w = await amendWorld(admin);
    await steep(w);
    await soldIn(f, w, 'confirmed');
    const longer = { ...SOLD, checkOutDate: daysFromToday(176), balanceDueDate: daysFromToday(130) };
    const res = await moveDates(admin, w.pkgId, longer, { confirm: 'a'.repeat(64) });
    expect([res.status, res.body.stale, res.body.worseOff, res.body.paidInFull]).toEqual([409, true, [], []]);
    expect((await moveDates(admin, w.pkgId, longer)).status).toBe(201);
  });

  it('a booking paid in full moves once confirmed: still paid, no ledger entry, a voucher to send again; and the next customer cancels on the new date', async () => {
    const w = await amendWorld(admin);
    await assignPolicy(admin, w.pkgId, (await activePolicy(admin, [pct(daysUntil(SOLD.checkInDate) + 10, 1000), pct(0, 10_000)])).id);
    const full = await soldIn(f, w, 'balance_paid');
    const other = await soldIn(f, w, 'confirmed');
    const ledger = () => t.prisma.ledgerTransaction.count({ where: { bookingId: { in: [full.bookingId, other.bookingId] } } });
    const entries = await ledger();
    const { asked } = await moveConfirmed(admin, w.pkgId, shifted(21));
    expect(asked.body.worseOff.map((x: { reference: string; why: string[] }) => [x.reference, x.why]).sort()).toEqual([[full.reference, ['other_nights']], [other.reference, ['other_nights']]].sort());
    expect(asked.body.paidInFull).toEqual([{ bookingId: full.bookingId, reference: full.reference }]);
    const now = await f.booking(full.bookingId);
    expect([now.status, now.currentSnapshotVersion, ymd(now.departureDate)]).toEqual(['balance_paid', 2, daysFromToday(191)]);
    expect(await ledger()).toBe(entries);
    const [task] = await tasksOf(w.pkgId);
    expect(task!.description!.split('\n')[1]).toBe(`Paid in full, now or before a change: send the voucher again, the one already issued shows the old dates (1): ${full.reference}`);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: full.bookingId, action: 'bookings.booking.dates_moved' } });
    expect((audit.changes as { _context: unknown })._context).toMatchObject({ confirmedPaidInFull: true, confirmationDigest: asked.body.confirmationDigest });
    await setCustomerCancellations(t, true);
    expect((await cancelOwn(t, other)).quote.body.penaltyMinor).toBe('13250');
    expect((await cancelOwn(t, full)).quote.body.penaltyMinor).toBe('13250');
  });
});

describe('what does not move on its own', () => {
  it('the race day: it changes, and says how many bookings keep their dates, once in a task', async () => {
    const w = await amendWorld(admin);
    const change = async (body: object) => must(admin.patch(`/admin/catalogue/editions/${w.editionId}`, { version: (await must(admin.get(`/admin/catalogue/editions/${w.editionId}`), 'edition')).body.version, ...body }), 'edition');
    const open = () => t.prisma.task.findMany({ where: { entityId: w.editionId, source: 'system', status: 'open' } });
    // Nobody has booked: nothing to say.
    expect((await change({ startDate: daysFromToday(179), endDate: daysFromToday(179) })).body.dateWarning).toBeUndefined();
    await soldIn(f, w, 'confirmed');
    await requested(t, w);
    const res = await change({ startDate: daysFromToday(192), endDate: daysFromToday(192) });
    expect([res.body.startDate, res.body.dateWarning]).toEqual([daysFromToday(192), { code: 'edition_has_live_bookings', bookings: 2, packages: [{ packageId: w.pkgId, bookings: 2 }] }]);
    expect((await open()).map((x) => [x.title.includes('2 bookings keep their dates'), /move it together with its bookings/.test(x.description!), x.description!.includes('Race weekend: 2 bookings')])).toEqual([[true, true, true]]);
    // The same day again is no change; another day replaces the task.
    expect((await change({ startDate: daysFromToday(192) })).body.dateWarning).toBeUndefined();
    await change({ startDate: daysFromToday(193), endDate: daysFromToday(193) });
    expect((await open()).map((x) => x.description!.includes(`to ${longDate(daysFromToday(193))}`))).toEqual([true]);
  });

  it('the time of a transfer, written by hand: the task names it, with or without bookings', async () => {
    const w = await amendWorld(admin);
    const extra = (await must(admin.get(`/admin/catalogue/packages/${w.pkgId}`), 'package')).body.extras.find((x: { id: string }) => x.id === w.transferId);
    await must(admin.patch(`/admin/catalogue/packages/${w.pkgId}/extras/${w.transferId}`, { version: extra.version, schedule: { departure: `${trip.start} 14:00`, origin: 'Airport' } }), 'schedule');
    await must(moveDates(admin, w.pkgId, shifted(7)), 'move', 201);
    await soldIn(f, w, 'confirmed', { extras: [{ extraId: w.transferId, quantity: 1 }] });
    await moveConfirmed(admin, w.pkgId, shifted(21));
    const tasks = await tasksOf(w.pkgId);
    expect(tasks).toHaveLength(2);
    expect(tasks.some((x) => x.title.endsWith('correct the times of its extras'))).toBe(true);
    for (const x of tasks) expect(x.description).toContain(`Correct it on the package: Airport transfer (${trip.start} 14:00).`);
  });
});

describe('an unpaid booking brought close to its departure', () => {
  it.each([0, 1])('its approval, deposit and balance never fall after the trip leaves (%i nights before)', async (nights) => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'approved', { extraNightsBefore: nights });
    const departure = addDays(todayHere(), 2);
    const checkIn = addDays(departure, nights);
    await moveConfirmed(admin, w.pkgId, { checkInDate: checkIn, checkOutDate: addDays(checkIn, 3), balanceDueDate: checkIn });
    const b = await f.booking(s.bookingId);
    const eve = addDays(departure, -1);
    expect([ymd(b.departureDate), b.approvalExpiresAt]).toEqual([departure, new Date(`${eve}T23:59:59.999+10:00`)]);
    // As a new sale on those dates would be planned.
    const total = b.totalMinor;
    expect(await planOf(t, s.bookingId)).toEqual([['deposit', b.depositMinor, eve], ['balance', total - b.depositMinor, departure]]);
    if (nights === 0) expect((await planOf(t, s.bookingId)).map(([kind, amountMinor, dueDate]) => ({ kind, amountMinor, dueDate }))).toEqual(planItems({ totalMinor: total, depositMinor: b.depositMinor, balanceDueDate: b.balanceDueDate, approvalExpiresAt: b.approvalExpiresAt! }).map(({ kind, amountMinor, dueDate }) => ({ kind, amountMinor, dueDate })));
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
  });
});

describe('a package that moved before its bookings could', () => {
  it('brings the bookings left behind into line, and only those', async () => {
    const w = await amendWorld(admin);
    const behind = await soldIn(f, w, 'confirmed');
    await t.prisma.$executeRawUnsafe(`UPDATE packages SET "checkInDate" = '${daysFromToday(191)}', "checkOutDate" = '${daysFromToday(194)}', "balanceDueDate" = '${daysFromToday(130)}' WHERE id = $1::uuid`, w.pkgId);
    const fine = await requested(t, w);
    const { version } = await packageOf(admin, w.pkgId);
    const dates = async () => (await must(admin.get(`/admin/bookings/packages/${w.pkgId}/dates`), 'dates')).body;
    expect(await dates()).toEqual({ liveBookings: 2, outOfStep: 1 });
    const res = (await moveConfirmed(admin, w.pkgId, shifted(21))).moved;
    expect(res.body.movedBookings).toBe(1);
    expect(await datesOf(behind.bookingId)).toEqual({ departure: daysFromToday(191), return: daysFromToday(194), balance: daysFromToday(130) });
    expect((await planOf(t, behind.bookingId)).at(-1)).toEqual(['balance', 32_500n, daysFromToday(130)]);
    expect((await f.booking(fine.bookingId)).currentSnapshotVersion).toBe(1);
    expect((await packageOf(admin, w.pkgId)).version).toBe(version);
    expect((await tasksOf(w.pkgId))[0]!.description).toContain('These bookings still had other dates.');
    expect(await dates()).toEqual({ liveBookings: 2, outOfStep: 0 });
    const again = await moveDates(admin, w.pkgId, shifted(21));
    expect([again.status, again.body.code]).toEqual([422, 'package_dates_unchanged']);
  });
});

describe('what stops a move: nothing changes and every booking in the way is listed', () => {
  const refusedWith = async (w: AmendWorld, blockers: Array<[string, string]>, dates = shifted(21)) => {
    const before = await footprint(t, w.pkgId);
    const res = await moveDates(admin, w.pkgId, dates);
    expect([res.status, res.body.code]).toEqual([409, 'package_move_blocked']);
    expect(res.body.blockers.map((b: { reference: string; reason: string }) => [b.reference, b.reason]).sort()).toEqual([...blockers].sort());
    expect(await footprint(t, w.pkgId)).toBe(before);
    expect(await t.prisma.packageDateMove.count({ where: { packageId: w.pkgId } })).toBe(0);
    expect(await tasksOf(w.pkgId)).toEqual([]);
    return res;
  };

  it('a booking paid in full, next to one that could move, only when the business sets it so', async () => {
    const w = await amendWorld(admin);
    await soldIn(f, w, 'confirmed');
    const full = await soldIn(f, w, 'balance_paid');
    const { key } = PACKAGE_MOVE_SETTINGS.paidInFullBlocks;
    await t.app.get(SettingsService).set(key, true);
    try {
      const res = await refusedWith(w, [[full.reference, 'paid_in_full']]);
      expect([res.body.bookings, res.body.blockers[0].bookingId]).toEqual([2, full.bookingId]);
    } finally {
      await t.app.get(SettingsService).set(key, PACKAGE_MOVE_SETTINGS.paidInFullBlocks.fallback);
    }
  });

  it('a payment in progress', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
    await refusedWith(w, [[s.reference, 'payment_in_progress']]);
  });

  it('an open dispute', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    const d = sim.openDispute(acc.id, (await f.payments(s.bookingId))[0]!.providerPaymentRef!);
    expect((await deliver(t, acc, sim.disputeEvent(acc.secret, acc.id, d.ref))).outcome).toBe('processed');
    await refusedWith(w, [[s.reference, 'dispute_open']]);
  });

  it('a refund on its way', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    // One the gateway reports as pending: written by the owner, as the cancellation tests do.
    const deposit = (await f.payments(s.bookingId))[0]!;
    await asOwner((db) => db.query(
      `INSERT INTO refunds (id, "paymentId", "bookingId", "providerAccountId", mode, currency, "amountMinor", origin, reason, status, "idempotencyKey", "providerRefundRef", "updatedAt")
       SELECT $2::uuid, p.id, p."bookingId", p."providerAccountId", p.mode, p.currency, 1, 'external', 'In flight', 'pending', 'refund:test:' || $2, 'ext_' || $2, now() FROM payments p WHERE p.id = $1::uuid`,
      [deposit.id, randomUUID()],
    ));
    await refusedWith(w, [[s.reference, 'refund_in_progress']]);
  });

  it('a cancellation the customer already asked for, whose day is kept', async () => {
    const w = await amendWorld(admin);
    await assignPolicy(admin, w.pkgId, (await activePolicy(admin, [pct(0, 5000)])).id);
    await setCustomerCancellations(t, true);
    const s = await soldIn(f, w, 'confirmed');
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
    const live = (await f.payments(s.bookingId)).at(-1)!;
    sim.settle(acc.id, live.providerPaymentRef!, 'pending');
    await deliver(t, acc, await eventFor(t, acc, live.id, { status: 'pending' }));
    expect((await cancelOwn(t, s)).cancelled.body.code).toBe('cancellation_blocked_by_pending_payment');
    sim.settle(acc.id, live.providerPaymentRef!, 'failed');
    await deliver(t, acc, await eventFor(t, acc, live.id, { status: 'failed' }));
    await refusedWith(w, [[s.reference, 'cancellation_requested']]);
  });

  it('a trip that would leave today or has left; and extra nights count', async () => {
    const w = await amendWorld(admin);
    const plain = await soldIn(f, w, 'approved');
    const nights = await requested(t, w, { extraNightsBefore: 2 });
    const soon = addDays(todayHere(), 2);
    await refusedWith(w, [[nights.reference, 'new_dates_too_soon']], { checkInDate: soon, checkOutDate: addDays(soon, 3), balanceDueDate: soon });
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "departureDate" = $2::date WHERE id = $1::uuid`, plain.bookingId, todayHere());
    await refusedWith(w, [[plain.reference, 'trip_started']]);
  });

  it('a called-off edition, dates that make no sense, a stale version, the same dates and a balance date already gone', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'approved');
    const before = await footprint(t, w.pkgId);
    const { version } = await packageOf(admin, w.pkgId);
    const cases: Array<[object, number, string]> = [
      [{ checkOutDate: shifted(21).checkInDate }, 422, 'package_dates_invalid'], [{ balanceDueDate: daysFromToday(214) }, 422, 'balance_due_after_check_in'],
      [{ version: version + 1 }, 409, 'version_conflict'], [{ ...SOLD }, 422, 'package_dates_unchanged'], [{ balanceDueDate: addDays(todayHere(), -1) }, 422, 'balance_due_in_past'],
      [{ reason: '' }, 422, 'validation_failed'], [{ totalMinor: '1' }, 422, 'validation_failed'],
    ];
    for (const [over, status, code] of cases) {
      const res = await admin.post(`/admin/bookings/packages/${w.pkgId}/move-dates`, { version, ...shifted(21), reason: 'Test', ...over }).set('Idempotency-Key', randomUUID());
      expect([over, res.status, res.body.code]).toEqual([over, status, code]);
    }
    expect(await footprint(t, w.pkgId)).toBe(before);
    await must(setEdition(admin, w.editionId, 'cancelled'), 'call off');
    const closed = await moveDates(admin, w.pkgId, shifted(21));
    expect([closed.status, closed.body.code]).toEqual([409, 'edition_closed']);
    expect((await f.booking(s.bookingId)).currentSnapshotVersion).toBe(1);
  });
});

describe('who may do it, and how often', () => {
  it('needs its own permission, the package permission and a recent TOTP check; never an API key', async () => {
    const def = t.app.get(PermissionRegistry).get(MOVE)!;
    expect([def.requiresStepUp, def.apiKeyScopable ?? false]).toEqual([true, false]);
    const w = await amendWorld(admin);
    const denied = [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS].filter((p) => p !== MOVE);
    for (const permissions of [denied, [MOVE, P.packageRead]]) {
      const res = await moveDates(await staffClient(t, permissions), w.pkgId, shifted(7));
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    }
    const mover = await staffClient(t, [MOVE, P.packageRead, P.packageManage]);
    await t.prisma.session.updateMany({ where: { userId: mover.staff.id, revokedAt: null }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
    const stale = await moveDates(mover, w.pkgId, shifted(7));
    expect([stale.status, stale.body.code]).toEqual([403, 'step_up_required']);
    const noKey = await admin.post(`/admin/bookings/packages/${w.pkgId}/move-dates`, { version: 1, ...shifted(7), reason: 'Test' });
    expect([noKey.status, noKey.body.code]).toEqual([422, 'idempotency_key_required']);
    expect((await packageOf(admin, w.pkgId)).checkInDate).toBe(SOLD.checkInDate);
  });

  it('the same key again gives the same move and changes nothing; another body with it is refused', async () => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, 'confirmed');
    const key = randomUUID();
    const { version } = await packageOf(admin, w.pkgId);
    const confirm = (await moveDates(admin, w.pkgId, shifted(21))).body.confirmationDigest as string;
    const first = await must(moveDates(admin, w.pkgId, shifted(21), { key, version, confirm }), 'move', 201);
    const after = await footprint(t, w.pkgId);
    const again = await moveDates(admin, w.pkgId, shifted(21), { key, version, confirm });
    expect([again.status, again.body.created, again.body.moveId, again.body.movedBookings]).toEqual([200, false, first.body.moveId, 1]);
    const other = await moveDates(admin, w.pkgId, shifted(28), { key, version });
    expect([other.status, other.body.code]).toEqual([422, 'idempotency_key_reused']);
    expect(await footprint(t, w.pkgId)).toBe(after);
    expect((await f.booking(s.bookingId)).currentSnapshotVersion).toBe(2);
    expect(await tasksOf(w.pkgId)).toHaveLength(1);
  });

  it('the database takes no move of one package on a booking of another, and never changes a recorded move', async () => {
    const [a, b] = [await amendWorld(admin), await amendWorld(admin)];
    const s = await soldIn(f, b, 'approved');
    const moveId = (await must(moveDates(admin, a.pkgId, shifted(7)), 'move', 201)).body.moveId as string;
    await expect(t.prisma.packageDateMove.update({ where: { id: moveId }, data: { bookings: 9 } })).rejects.toThrow();
    await expect(t.prisma.packageDateMove.delete({ where: { id: moveId } })).rejects.toThrow();
    const v1 = await snapshotOf(t, s.bookingId, 1);
    const write = t.prisma.$transaction(async (tx) => {
      const { id: _id, createdAt: _at, shownNames: _shown, ...rest } = v1;
      await tx.bookingSnapshot.create({ data: { ...rest, version: 2, kind: 'amendment', configuration: v1.configuration as object, priceBreakdown: v1.priceBreakdown as object } });
      await tx.$executeRawUnsafe(`UPDATE bookings SET "currentSnapshotVersion" = 2, version = version + 1 WHERE id = $1::uuid`, s.bookingId);
      await tx.bookingAmendment.create({
        data: {
          bookingId: s.bookingId, currency: v1.currency, fromVersion: 1, toVersion: 2, initiatedBy: 'staff', actorUserId: randomUUID(), reasonCode: 'other', changes: ['dates'], previousTotalMinor: v1.totalMinor, newTotalMinor: v1.totalMinor,
          priceDifferenceMinor: 0n, collectedMinor: 0n, outstandingMinor: v1.totalMinor, creditPendingMinor: 0n, basisPriceVersionId: v1.priceVersionId, basisAt: v1.createdAt, requestKeyHash: 'a'.repeat(64), requestBodyHash: 'b'.repeat(64), packageDateMoveId: moveId,
        },
      });
    });
    await expect(write).rejects.toThrow(/another package|move of its own package/);
  });
});

