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
    const dates = { checkInDate: '2027-06-18', checkOutDate: '2027-06-19', balanceDueDate: soon() };
    const asked = await moveDates(admin, w.pkgId, dates);
    expect([asked.status, asked.body.code, asked.body.paidInFull]).toEqual([409, 'package_move_needs_confirmation', []]);
    expect(asked.body.worseOff).toEqual([{
      bookingId: s.bookingId, reference: s.reference, why: ['fewer_nights', 'payment_due_sooner'], currency: 'AUD', penaltyBeforeMinor: '0', penaltyAfterMinor: '0',
      departureBefore: '2027-06-18', departureAfter: '2027-06-18', returnBefore: '2027-06-21', returnAfter: '2027-06-19', nightsBefore: 3, nightsAfter: 1,
      dueSooner: [{ amountMinor: '32500', before: '2027-04-18', after: soon() }],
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
    ['more nights, but not the first one booked', 'confirmed', () => D('2027-06-19', '2027-06-25'), ['other_nights']],
    ['one night less at the start', 'confirmed', () => D('2027-06-19', '2027-06-21'), ['fewer_nights']],
    ['the same days, the balance a day earlier', 'confirmed', () => D('2027-06-18', '2027-06-21', '2027-04-17'), ['payment_due_sooner']],
    ['the balance a day earlier, before the deposit is paid', 'approved', () => D('2027-06-18', '2027-06-21', '2027-04-17'), ['payment_due_sooner']],
    ['the balance a day earlier, for a request', 'requested', () => D('2027-06-18', '2027-06-21', '2027-04-17'), ['payment_due_sooner']],
    ['a longer stay that starts a day earlier: the penalty still comes sooner', 'confirmed', () => D('2027-06-17', '2027-06-21'), ['penalty_rises_sooner']],
    ['nights added at the end', 'confirmed', () => D('2027-06-18', '2027-06-24'), null],
    ['the same days, the balance later', 'confirmed', () => D('2027-06-18', '2027-06-21', '2027-05-18'), null],
    ['nights added at the end and the balance later', 'approved', () => D('2027-06-18', '2027-06-24', '2027-05-18'), null],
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
    const res = await moveDates(admin, w.pkgId, D('2027-06-18', '2027-06-21', '2027-04-01'));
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
    const dates = { checkInDate: '2027-06-18', checkOutDate: '2027-06-22', balanceDueDate: '2027-05-18' };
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
  const old = [item(1, 'deposit', 1000n, '2027-01-10'), item(2, 'balance', 300n, '2027-04-18'), item(3, 'adjustment', 50n, '2027-05-01')];
  it.each([
    ['nothing moved', old, 0n, []],
    ['all of it later', old.map((i) => ({ ...i, dueDate: '2027-06-01' })), 0n, []],
    ['only what is left to pay counts', [item(1, 'deposit', 1000n, '2027-01-05'), old[1]!, old[2]!], 1000n, []],
    ['part of an item is already paid', [old[0]!, item(2, 'balance', 300n, '2027-02-01'), old[2]!], 1100n, [{ amountMinor: 200n, before: '2027-04-18', after: '2027-02-01' }]],
    ['items in another order', [old[0]!, item(2, 'adjustment', 50n, '2027-04-01'), item(3, 'balance', 300n, '2027-05-01')], 1000n, [{ amountMinor: 50n, before: '2027-04-18', after: '2027-04-01' }]],
    ['a debt to us beyond the plan changes nothing', [item(1, 'deposit', 1000n, '2027-01-09'), old[1]!, old[2]!], -500n, [{ amountMinor: 1000n, before: '2027-01-10', after: '2027-01-09' }]],
  ])('%s', (_what, after, collected, expected) => {
    expect(dueSooner(old, after, collected)).toEqual(expected);
  });
});
