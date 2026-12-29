// Task 21.4: the rule that decides whether something can be sold, over every state of the edition and of the package.
import { describe, expect, it } from 'vitest';
import { EDITION_STATUSES, SALE_STATUSES } from '@mt/shared';
import type { EditionStatus } from '@mt/shared';
import { editionTakesPayment, editionTakesSales, effectiveSaleStatus } from '../../../src/modules/catalogue/sellability';

const CLOSED: readonly EditionStatus[] = ['cancelled', 'completed'];

describe('sellability', () => {
  it.each(EDITION_STATUSES.flatMap((e) => SALE_STATUSES.map((s) => [e, s] as const)))('edition %s, package %s', (edition, sale) => {
    const effective = effectiveSaleStatus(edition, sale);
    // A closed edition closes every package that was ever shown; a draft one stays hidden, and an open edition changes nothing.
    expect(effective).toBe(CLOSED.includes(edition) && sale !== 'draft' ? 'closed' : sale);
  });

  const payment: Array<[EditionStatus, boolean, boolean, boolean]> = [
    // edition, takes sales, takes a deposit, takes the balance of a trip already sold
    ['draft', true, true, true], ['announced', true, true, true], ['active', true, true, true],
    ['completed', false, false, true], ['cancelled', false, false, false],
  ];
  it.each(payment)('edition %s: sales %s, a deposit %s, a balance %s', (edition, sales, deposit, balance) => {
    expect([editionTakesSales(edition), editionTakesPayment(edition, false), editionTakesPayment(edition, true)]).toEqual([sales, deposit, balance]);
  });

  it('covers every edition status', () => {
    expect(payment.map(([e]) => e).sort()).toEqual([...EDITION_STATUSES].sort());
  });
});
