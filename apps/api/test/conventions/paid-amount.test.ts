// Task 22.2: what a booking has paid towards its plan is worked out in one place, core/payable.ts (payments less refunds,
// chargebacks, refunds on their way and money on hold). A query that adds the payments up by itself says that money on hold,
// or money that went back, is paid. This test finds every sum of payments in the source and fails on one that is not listed.
//
// What it does not see: payments read one by one and added up in code, or a sum built from pieces of SQL held in variables.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../../src');

/** A sum of payment amounts: in SQL (the sum's own FROM is the payments table) or through Prisma. */
const SUMS = [
  /\bsum\(\s*(?:\w+\.)?"amountMinor"\s*\)(?:(?!\b(?:FROM|SELECT)\b)[\s\S])*?\bFROM\s+(?:public\.)?payments\b/gi,
  /\bpayment\.(?:aggregate|groupBy)\((?:(?!_max|_count|_min)[^;])*?_sum\b/g,
];
const sumsIn = (code: string): number => SUMS.reduce((n, re) => n + [...code.matchAll(re)].length, 0);

/** The sums there may be, how many in each file, and why it is not a second answer to "what has been paid?". */
const ALLOWED: Record<string, [number, string]> = {
  'modules/payments/core/payable.ts': [1, 'the definition'],
  'modules/payments/core/ledger-check.service.ts': [2, 'checks the ledger against the rows on purpose: it cannot use what it checks, and it takes money on hold off with heldSql'],
  'modules/bookings/expiry.service.ts': [1, 'whether a request holds any money at all, on hold or not; it asks for money on hold apart'],
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = join(dir, e.name);
  return e.isDirectory() ? (e.name === 'generated' ? [] : files(p)) : p.endsWith('.ts') ? [p] : [];
});

describe('what a booking has paid (task 22.2)', () => {
  it('is added up in one place: every other sum of payments is listed with its reason', () => {
    const found = Object.fromEntries(files(SRC).map((f) => [relative(SRC, f), sumsIn(readFileSync(f, 'utf8'))] as const).filter(([, n]) => n > 0));
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, [n]]) => [f, n])));
  });

  it('the readers of the plan use it', () => {
    for (const f of ['pending', 'cash-forecast', 'refunds']) expect([f, /\b(?:allocatableSql|allocatableByBooking)\(/.test(readFileSync(join(SRC, `modules/payments/core/${f}.service.ts`), 'utf8'))]).toEqual([f, true]);
  });

  it('sees the ways it was written before', () => {
    expect(sumsIn('SELECT "bookingId", sum("amountMinor") AS paid FROM payments WHERE status = \'succeeded\' GROUP BY 1')).toBe(1);
    expect(sumsIn('COALESCE((SELECT SUM(p."amountMinor") FROM payments p WHERE p."bookingId" = b.id), 0)')).toBe(1);
    expect(sumsIn("this.prisma.payment.groupBy({ by: ['bookingId'], where: { status: 'succeeded' }, _sum: { amountMinor: true } })")).toBe(1);
    expect(sumsIn('SELECT sum(r."amountMinor") FROM refunds r WHERE EXISTS (SELECT 1 FROM payments p)')).toBe(0);
    expect(sumsIn('tx.payment.aggregate({ where: { bookingId }, _max: { attemptNumber: true } })')).toBe(0);
  });
});
