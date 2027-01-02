// Task 25.1: a booking can have disputes in another currency than its own, about money a gateway collected in that one. Added
// up with the rest they would take NZD from AUD. So whoever adds disputes up by booking asks the database which count
// (public.mt_disputes_count_for_booking, migration 0072). This test finds every sum of disputes in the source and fails on
// one that neither asks nor is listed with its reason.
//
// What it does not see: disputes read one by one and added up in code, or a sum built from pieces of SQL held in variables.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../../src');
const ASKS = 'mt_disputes_count_for_booking(';

/** Each sum of dispute amounts, with its conditions: up to the end of its own subquery, or of its statement. */
const SUM = /\bsum\(\s*(?:\w+\.)?"amountMinor"\s*\)(?:(?!\b(?:FROM|SELECT)\b)[\s\S])*?\bFROM\s+(?:public\.)?disputes\b/gi;
function sumsIn(code: string): string[] {
  const out = [...code.matchAll(SUM)].map((m) => {
    let depth = 0;
    let end = m.index + m[0].length;
    for (; end < code.length && code[end] !== '`'; end++) {
      if (code[end] === '(') depth++;
      if (code[end] === ')' && --depth < 0) break;
    }
    return code.slice(m.index, end);
  });
  return [...out, ...[...code.matchAll(/\bdispute\.(?:aggregate|groupBy)\([^;]*?_sum\b/g)].map((m) => m[0])];
}

/** The sums that do not ask, how many in each file, and why they never see another currency. */
const ALLOWED: Record<string, [number, string]> = {
  'modules/payments/core/payable.ts': [1, 'heldSql: of one payment, which has succeeded'],
  'modules/payments/core/refundable.ts': [1, 'of one payment, which has succeeded'],
  'modules/payments/core/webhooks.service.ts': [1, 'of one payment, which has succeeded'],
  'modules/payments/core/disputes.service.ts': [1, 'of one payment in the booking\'s currency; in another one its movements are added up'],
  'modules/payments/core/cancellation-money.service.ts': [1, 'leaves out every payment whose money was held, in any currency'],
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = join(dir, e.name);
  return e.isDirectory() ? (e.name === 'generated' ? [] : files(p)) : p.endsWith('.ts') ? [p] : [];
});

describe('the disputes of a booking (task 25.1)', () => {
  const all = files(SRC).map((f) => [relative(SRC, f), sumsIn(readFileSync(f, 'utf8'))] as const);

  it('are added up in its own currency only: every sum asks which count, or is listed with its reason', () => {
    const silent = Object.fromEntries(all.map(([f, sums]) => [f, sums.filter((s) => !s.includes(ASKS)).length] as const).filter(([, n]) => n > 0));
    expect(silent).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, [n]]) => [f, n])));
  });

  it('the readers by booking ask', () => {
    const asking = Object.fromEntries(all.map(([f, sums]) => [f, sums.filter((s) => s.includes(ASKS)).length] as const).filter(([, n]) => n > 0));
    expect(asking).toEqual({ 'modules/bookings/expiry.service.ts': 1, 'modules/payments/core/ledger-check.service.ts': 2, 'modules/payments/core/payable.ts': 1 });
  });

  it('sees a sum and only its own conditions', () => {
    const plain = '(SELECT COALESCE(sum(d."amountMinor"), 0) FROM disputes d WHERE d."bookingId" = b.id)';
    expect(sumsIn(`${plain} - (SELECT 1 WHERE public.mt_disputes_count_for_booking(x))`).map((s) => s.includes(ASKS))).toEqual([false]);
    expect(sumsIn(plain.replace('b.id', 'b.id AND public.mt_disputes_count_for_booking(d."paymentId")')).map((s) => s.includes(ASKS))).toEqual([true]);
    expect(sumsIn('tx.dispute.aggregate({ where: { bookingId }, _sum: { amountMinor: true } })')).toHaveLength(1);
    expect(sumsIn('SELECT sum(r."amountMinor") FROM refunds r WHERE EXISTS (SELECT 1 FROM disputes d)')).toEqual([]);
  });
});
