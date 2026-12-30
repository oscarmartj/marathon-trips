// Task 22.1: the pure parts of moving a package with its bookings: the plan, the terms of the sale and the staff task.
import { describe, expect, it } from 'vitest';
import { LIVE_STATES } from '../../../src/modules/bookings';
import { packageMovedTaskText } from '../../../src/modules/bookings/package-move-task';
import type { SnapshotBreakdown } from '../../../src/modules/bookings/snapshot-schema';
import { onTripDates, packageDatesOf, soldTermsOf } from '../../../src/modules/bookings/sold-terms';
import { movedPlanItems } from '../../../src/modules/payments/core/schedule';
import type { ActivePlanItem } from '../../../src/modules/payments/core/schedule';

const item = (kind: ActivePlanItem['kind'], sequence: number, amountMinor: bigint, dueDate: string): ActivePlanItem => ({ kind, sequence, amountMinor, dueDate });
const deposit = item('deposit', 1, 100_000n, '2027-01-06');

describe('movedPlanItems', () => {
  it.each([
    ['later: only the balance moves', [deposit, item('balance', 2, 32_500n, '2027-04-18')], '2027-05-09', '2027-07-09', [['deposit', 100_000n, '2027-01-06'], ['balance', 32_500n, '2027-05-09']]],
    ['earlier than the deposit: the balance waits for it', [deposit, item('balance', 2, 32_500n, '2027-04-18')], '2027-01-01', '2027-02-02', [['deposit', 100_000n, '2027-01-06'], ['balance', 32_500n, '2027-01-06']]],
    ['an adjustment keeps its date, and the order follows the dates', [deposit, item('balance', 2, 32_500n, '2027-04-18'), item('adjustment', 3, 5_000n, '2027-05-01')], '2027-05-09', '2027-07-09', [['deposit', 100_000n, '2027-01-06'], ['adjustment', 5_000n, '2027-05-01'], ['balance', 32_500n, '2027-05-09']]],
    ['an adjustment never falls due after the trip leaves, and two on one day are one', [deposit, item('balance', 2, 32_500n, '2027-04-18'), item('adjustment', 3, 5_000n, '2027-05-01'), item('adjustment', 4, 700n, '2027-05-20')], '2027-03-01', '2027-04-02', [['deposit', 100_000n, '2027-01-06'], ['balance', 32_500n, '2027-03-01'], ['adjustment', 5_700n, '2027-04-01']]],
    ['close to departure: the deposit by the day before, the balance by the day itself', [deposit, item('balance', 2, 32_500n, '2027-04-18')], '2027-01-05', '2027-01-04', [['deposit', 100_000n, '2027-01-03'], ['balance', 32_500n, '2027-01-04']]],
    ['nothing to change', [deposit, item('balance', 2, 32_500n, '2027-04-18')], '2027-04-18', '2027-07-09', null],
    ['no balance: the deposit was the whole price', [item('deposit', 1, 132_500n, '2027-01-06')], '2027-05-09', '2027-07-09', null],
    ['nothing to pay', [], '2027-05-09', '2027-07-09', null],
  ] as Array<[string, ActivePlanItem[], string, string, Array<[string, bigint, string]> | null]>)('%s', (_name, active, balance, departure, expected) => {
    const out = movedPlanItems(active, balance, departure);
    expect(out && out.map((i) => [i.kind, i.amountMinor, i.dueDate])).toEqual(expected);
    if (!out) return;
    expect(out.map((i) => i.sequence)).toEqual(out.map((_, i) => i + 1));
    expect(out.reduce((s, i) => s + i.amountMinor, 0n)).toBe(active.reduce((s, i) => s + i.amountMinor, 0n));
  });
});

describe('the terms of a sale', () => {
  const sold = { departureDate: '2027-06-17', returnDate: '2027-06-23', balanceDueDate: '2027-04-18', configuration: { extraNightsBefore: 1, extraNightsAfter: 2 } } as SnapshotBreakdown;
  it('come from the first snapshot: the dates without the extra nights, and the deposit terms', () => {
    expect(packageDatesOf(sold)).toEqual({ checkInDate: '2027-06-18', checkOutDate: '2027-06-21', balanceDueDate: '2027-04-18' });
    expect(soldTermsOf({ ...sold, depositTerms: { mode: 'per_person', amountMinor: '50000' } }, 1n).deposit).toEqual({ mode: 'per_person', amountMinor: 50_000n });
    expect(soldTermsOf({ ...sold, depositTerms: { mode: 'percent', bps: 2_500 } }, 1n).deposit).toEqual({ mode: 'percent', bps: 2_500 });
    // Sold before the terms were kept: the amount of the deposit stays.
    expect(soldTermsOf(sold, 100_000n).deposit).toEqual({ mode: 'per_booking', amountMinor: 100_000n });
  });
  it('move with the package, extra nights included, across the end of a month and of a year', () => {
    expect(onTripDates(sold, { checkInDate: '2028-01-01', checkOutDate: '2028-02-28', balanceDueDate: '2027-12-01' })).toEqual({ ...sold, departureDate: '2027-12-31', returnDate: '2028-03-01', balanceDueDate: '2027-12-01' });
  });
});

it('live bookings are the ones that can still be cancelled', () => {
  expect([...LIVE_STATES].sort()).toEqual(['approved', 'balance_paid', 'confirmed', 'deposit_paid', 'requested']);
});

const NONE = { worseOff: [], paidInFull: [], timed: [] };

it('the task lists every booking, however many, by state, with both dates', () => {
  const bookings = Array.from({ length: 250 }, (_, i) => ({ reference: `MT-${String(i).padStart(6, '0')}`, status: i % 2 ? ('confirmed' as const) : ('requested' as const) }));
  const task = packageMovedTaskText('Test Marathon 2027', { checkInDate: '2027-06-18', checkOutDate: '2027-06-21', balanceDueDate: '2027-04-18' }, { checkInDate: '2027-07-09', checkOutDate: '2027-07-12', balanceDueDate: '2027-05-09' }, bookings, NONE);
  expect(task.title).toBe('Test Marathon 2027 moved: tell the customers of 250 bookings');
  for (const b of bookings) expect(task.description).toContain(b.reference);
  expect(task.description).toContain('Confirmed (125): MT-000001');
  expect(task.description).toContain('from 18 June 2027 – 21 June 2027 to 9 July 2027 – 12 July 2027');
  expect(packageMovedTaskText('X', { checkInDate: '2027-06-18', checkOutDate: '2027-06-21', balanceDueDate: '2027-04-18' }, { checkInDate: '2027-07-09', checkOutDate: '2027-07-12', balanceDueDate: '2027-05-09' }, bookings.slice(0, 1), NONE).title).toBe('X moved: tell the customers of 1 booking');
});
