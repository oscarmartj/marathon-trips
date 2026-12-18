// Paid, still owed and what is due next on one booking (task 19.7, plan docs/plans/19.7.md, section 3.2). Table-driven.
import { describe, expect, it } from 'vitest';
import { moneySummary, summaryJson } from '../../../src/modules/payments/core/summary';
import type { SummaryItem } from '../../../src/modules/payments/core/summary';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const deposit: SummaryItem = { kind: 'deposit', sequence: 1, amountMinor: 40000n, dueDate: d('2027-01-17') };
const balance: SummaryItem = { kind: 'balance', sequence: 2, amountMinor: 127000n, dueDate: d('2027-06-30') };
const plan = [deposit, balance];

describe('moneySummary', () => {
  it.each([
    ['no plan yet, nothing paid', [], 0n, { planned: false, paidMinor: '0', outstandingMinor: '0', overpaidMinor: '0', nextDue: null, lastDueDate: null }],
    ['no plan yet, a payment held', [], 5000n, { planned: false, paidMinor: '5000', outstandingMinor: '0', overpaidMinor: '5000', nextDue: null, lastDueDate: null }],
    ['nothing paid', plan, 0n, { planned: true, paidMinor: '0', outstandingMinor: '167000', overpaidMinor: '0', nextDue: { kind: 'deposit', dueDate: '2027-01-17', amountMinor: '40000' }, lastDueDate: '2027-06-30' }],
    ['deposit part paid', plan, 10000n, { planned: true, paidMinor: '10000', outstandingMinor: '157000', overpaidMinor: '0', nextDue: { kind: 'deposit', dueDate: '2027-01-17', amountMinor: '30000' }, lastDueDate: '2027-06-30' }],
    ['deposit paid', plan, 40000n, { planned: true, paidMinor: '40000', outstandingMinor: '127000', overpaidMinor: '0', nextDue: { kind: 'balance', dueDate: '2027-06-30', amountMinor: '127000' }, lastDueDate: '2027-06-30' }],
    ['balance part paid', plan, 100000n, { planned: true, paidMinor: '100000', outstandingMinor: '67000', overpaidMinor: '0', nextDue: { kind: 'balance', dueDate: '2027-06-30', amountMinor: '67000' }, lastDueDate: '2027-06-30' }],
    ['all paid', plan, 167000n, { planned: true, paidMinor: '167000', outstandingMinor: '0', overpaidMinor: '0', nextDue: null, lastDueDate: null }],
    ['overpaid', plan, 170000n, { planned: true, paidMinor: '170000', outstandingMinor: '0', overpaidMinor: '3000', nextDue: null, lastDueDate: null }],
    ['money out beyond money in (a receivable) reads as nothing paid', plan, -2000n, { planned: true, paidMinor: '0', outstandingMinor: '167000', overpaidMinor: '0', nextDue: { kind: 'deposit', dueDate: '2027-01-17', amountMinor: '40000' }, lastDueDate: '2027-06-30' }],
    ['items out of order are taken by sequence', [balance, deposit], 40000n, { planned: true, paidMinor: '40000', outstandingMinor: '127000', overpaidMinor: '0', nextDue: { kind: 'balance', dueDate: '2027-06-30', amountMinor: '127000' }, lastDueDate: '2027-06-30' }],
    ['a change adds an item due first (sequence 3, earlier date)', [...plan, { kind: 'adjustment', sequence: 3, amountMinor: 30000n, dueDate: d('2027-02-01') }], 167000n,
      { planned: true, paidMinor: '167000', outstandingMinor: '30000', overpaidMinor: '0', nextDue: { kind: 'adjustment', dueDate: '2027-02-01', amountMinor: '30000' }, lastDueDate: '2027-02-01' }],
    ['a free booking (one zero item)', [{ kind: 'balance', sequence: 1, amountMinor: 0n, dueDate: d('2027-06-30') }], 0n, { planned: true, paidMinor: '0', outstandingMinor: '0', overpaidMinor: '0', nextDue: null, lastDueDate: null }],
  ] as const)('%s', (_name, items, collected, expected) => {
    expect(summaryJson(moneySummary(items, collected))).toEqual(expected);
  });

  it('amounts stay integers (bigint) until they are written as strings of digits', () => {
    const s = moneySummary(plan, 12345n);
    for (const v of [s.paidMinor, s.outstandingMinor, s.overpaidMinor, s.nextDue!.amountMinor]) expect(typeof v).toBe('bigint');
  });
});
