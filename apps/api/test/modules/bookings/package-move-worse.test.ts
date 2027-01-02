// Task 22.8, part B (plan docs/plans/22.8-deadlines-moves-digest-audit.md): who has to be named and confirmed before a
// package moves. Everything is sold, paid, changed and moved through the API. The customer pays A$1,325 for 18 to 21 June,
// A$1,000 as a deposit and A$325 by 18 April.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dueSooner } from '../../../src/modules/payments/move-due';
import { TestApp, makeApp } from '../../support/auth';
import { AmendWorld, amendWorld, retireAmendWorlds } from '../../support/amendments';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff } from '../../support/closed-edition';
import { LiveState, PackageDates, SOLD, addDays, amend, footprint, moveDates, planOf, shifted, soldIn, todayHere } from '../../support/package-dates';
import { cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { must } from '../../support/pricing';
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
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

const soon = () => addDays(todayHere(), 3);
const confirmed = (w: AmendWorld) => soldIn(f, w, 'confirmed');

describe('a customer worse off without a dearer cancellation or an earlier departure', () => {
  it('three nights become one and the balance is due months earlier, at the same price: asked first, with before and after', async () => {
    const w = await amendWorld(admin);
    const s = await confirmed(w);
    const before = await footprint(t, w.pkgId);
    const dates = { checkInDate: trip.start, checkOutDate: daysFromToday(171), balanceDueDate: soon() };
    const asked = await moveDates(admin, w.pkgId, dates);
    expect([asked.status, asked.body.code, asked.body.paidInFull]).toEqual([409, 'package_move_needs_confirmation', []]);
    expect(asked.body.worseOff).toEqual([{
      bookingId: s.bookingId, reference: s.reference, why: ['fewer_nights', 'payment_due_sooner'], currency: 'AUD', penaltyBeforeMinor: '0', penaltyAfterMinor: '0',
      departureBefore: trip.start, departureAfter: trip.start, returnBefore: trip.end, returnAfter: daysFromToday(171), nightsBefore: 3, nightsAfter: 1,
      dueSooner: [{ amountMinor: '32500', before: trip.balanceDue, after: soon() }],
    }]);
    expect(await footprint(t, w.pkgId)).toBe(before);

    // A yes to this list is no yes to a day less of warning.
    const digest = asked.body.confirmationDigest as string;
    const other = await moveDates(admin, w.pkgId, { ...dates, balanceDueDate: addDays(soon(), -1) }, { confirm: digest });
    expect([other.status, other.body.stale]).toEqual([409, true]);
    await must(moveDates(admin, w.pkgId, dates, { confirm: digest }), 'move', 201);
    expect((await planOf(t, s.bookingId)).at(-1)).toEqual(['balance', 32_500n, soon()]);
    expect((await f.booking(s.bookingId)).totalMinor).toBe(132_500n);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: s.bookingId, action: 'bookings.booking.dates_moved' } });
    expect(audit.changes).toMatchObject({ confirmedWorseOff: { after: ['fewer_nights', 'payment_due_sooner'] }, _context: { confirmationDigest: digest } });
  });

  const D = (checkInDate: string, checkOutDate: string, balanceDueDate = SOLD.balanceDueDate): PackageDates => ({ checkInDate, checkOutDate, balanceDueDate });
  it.each<[string, LiveState, () => PackageDates, string[] | null]>([
    ['the same nights a week later', 'confirmed', () => shifted(7), ['other_nights']],
    ['more nights, but not the first one booked', 'confirmed', () => D(daysFromToday(171), daysFromToday(177)), ['other_nights']],
    ['one night less at the start', 'confirmed', () => D(daysFromToday(171), trip.end), ['fewer_nights']],
    ['the same days, the balance a day earlier', 'confirmed', () => D(trip.start, trip.end, daysFromToday(108)), ['payment_due_sooner']],
    ['the balance a day earlier, before the deposit is paid', 'approved', () => D(trip.start, trip.end, daysFromToday(108)), ['payment_due_sooner']],
    ['the balance a day earlier, for a request', 'requested', () => D(trip.start, trip.end, daysFromToday(108)), ['payment_due_sooner']],
    ['a longer stay that starts a day earlier: the penalty still comes sooner', 'confirmed', () => D(daysFromToday(169), trip.end), ['penalty_rises_sooner']],
    ['nights added at the end', 'confirmed', () => D(trip.start, daysFromToday(176)), null],
    ['the same days, the balance later', 'confirmed', () => D(trip.start, trip.end, daysFromToday(139)), null],
    ['nights added at the end and the balance later', 'approved', () => D(trip.start, daysFromToday(176), daysFromToday(139)), null],
  ])('%s (%s)', async (_what, state, dates, why) => {
    const w = await amendWorld(admin);
    const s = await soldIn(f, w, state);
    const res = await moveDates(admin, w.pkgId, dates());
    if (why === null) return void expect([res.status, res.body.movedBookings]).toEqual([201, 1]);
    expect([res.status, res.body.worseOff?.map((x: { reference: string; why: string[] }) => [x.reference, x.why])]).toEqual([409, [[s.reference, why]]]);
  });

  it('who owes nothing is not asked about an earlier balance date, only about their voucher', async () => {
    const w = await amendWorld(admin);
    const full = await soldIn(f, w, 'balance_paid');
    const res = await moveDates(admin, w.pkgId, D(trip.start, trip.end, daysFromToday(92)));
    expect([res.status, res.body.worseOff, res.body.paidInFull]).toEqual([409, [], [{ bookingId: full.bookingId, reference: full.reference }]]);
  });
});

describe('a booking that was once paid in full', () => {
  it('is listed for its voucher after a change makes it owe money again; one that never was is not', async () => {
    const w = await amendWorld(admin);
    const full = await soldIn(f, w, 'balance_paid');
    const never = await confirmed(w);
    await amend(t, admin, full.bookingId, { extraNightsAfter: 1 });
    expect((await f.booking(full.bookingId)).status).toBe('confirmed');
    // Only nights added at the end: nobody is worse off, and still somebody may travel with the old voucher.
    const dates = { checkInDate: trip.start, checkOutDate: daysFromToday(174), balanceDueDate: daysFromToday(139) };
    const asked = await moveDates(admin, w.pkgId, dates);
    expect([asked.status, asked.body.worseOff, asked.body.paidInFull]).toEqual([409, [], [{ bookingId: full.bookingId, reference: full.reference }]]);
    await must(moveDates(admin, w.pkgId, dates, { confirm: asked.body.confirmationDigest as string }), 'move', 201);
    const task = await t.prisma.task.findFirstOrThrow({ where: { entityType: 'Package', entityId: w.pkgId, source: 'system' } });
    expect(task.description!.split('\n')[0]).toBe(`Paid in full, now or before a change: send the voucher again, the one already issued shows the old dates (1): ${full.reference}`);
    expect((await f.booking(never.bookingId)).currentSnapshotVersion).toBe(2);
  });
});

describe('dueSooner', () => {
  const item = (sequence: number, kind: 'deposit' | 'balance' | 'adjustment', amountMinor: bigint, dueDate: string) => ({ sequence, kind, amountMinor, dueDate });
  const old = [item(1, 'deposit', 1000n, daysFromToday(11)), item(2, 'balance', 300n, trip.balanceDue), item(3, 'adjustment', 50n, daysFromToday(122))];
  it.each([
    ['nothing moved', old, 0n, []],
    ['all of it later', old.map((i) => ({ ...i, dueDate: daysFromToday(153) })), 0n, []],
    ['only what is left to pay counts', [item(1, 'deposit', 1000n, daysFromToday(6)), old[1]!, old[2]!], 1000n, []],
    ['part of an item is already paid', [old[0]!, item(2, 'balance', 300n, daysFromToday(33)), old[2]!], 1100n, [{ amountMinor: 200n, before: trip.balanceDue, after: daysFromToday(33) }]],
    ['items in another order', [old[0]!, item(2, 'adjustment', 50n, daysFromToday(92)), item(3, 'balance', 300n, daysFromToday(122))], 1000n, [{ amountMinor: 50n, before: trip.balanceDue, after: daysFromToday(92) }]],
    ['a debt to us beyond the plan changes nothing', [item(1, 'deposit', 1000n, daysFromToday(10)), old[1]!, old[2]!], -500n, [{ amountMinor: 1000n, before: daysFromToday(11), after: daysFromToday(10) }]],
  ])('%s', (_what, after, collected, expected) => {
    expect(dueSooner(old, after, collected)).toEqual(expected);
  });
});
