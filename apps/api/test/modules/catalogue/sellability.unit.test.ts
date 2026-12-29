// Task 21.4: the rule that decides whether something can be sold, over every state of the edition and of the package.
import { describe, expect, it } from 'vitest';
import { EDITION_STATUSES, SALE_STATUSES } from '@mt/shared';
import type { EditionStatus } from '@mt/shared';
import { editionCalledOff, editionTakesPayment, editionTakesSales, effectiveSaleStatus } from '../../../src/modules/catalogue/sellability';
import type { EditionSaleFacts } from '../../../src/modules/catalogue/sellability';

const AT = new Date('2027-01-01T00:00:00Z');
/** Every state an edition can be in: each status, and a draft that was called off before. */
const EDITIONS: Array<[string, EditionSaleFacts]> = [
  ...EDITION_STATUSES.map((s): [string, EditionSaleFacts] => [s, { status: s, cancelledAt: s === 'cancelled' ? AT : null }]),
  ['draft after being called off', { status: 'draft', cancelledAt: AT }],
];
const CLOSED: readonly string[] = ['cancelled', 'completed', 'draft after being called off'];

describe('sellability', () => {
  it.each(EDITIONS.flatMap(([name, e]) => SALE_STATUSES.map((s) => [name, s, e] as const)))('edition %s, package %s', (name, sale, edition) => {
    const effective = effectiveSaleStatus(edition, sale);
    // A closed edition closes every package that was ever shown; a draft one stays hidden, and an open edition changes nothing.
    expect(effective).toBe(CLOSED.includes(name) && sale !== 'draft' ? 'closed' : sale);
  });

  const payment: Array<[EditionStatus | 'draft after being called off', boolean, boolean, boolean]> = [
    // edition, takes sales, takes a deposit, takes the balance of a trip already sold
    ['draft', true, true, true], ['announced', true, true, true], ['active', true, true, true],
    ['completed', false, false, true], ['cancelled', false, false, false], ['draft after being called off', false, false, false],
  ];
  it.each(payment)('edition %s: sales %s, a deposit %s, a balance %s', (name, sales, deposit, balance) => {
    const edition = EDITIONS.find(([n]) => n === name)![1];
    expect([editionTakesSales(edition), editionTakesPayment(edition, false), editionTakesPayment(edition, true)]).toEqual([sales, deposit, balance]);
    expect(editionCalledOff(edition)).toBe(!balance);
  });

  it('covers every state', () => {
    expect(payment.map(([e]) => e).sort()).toEqual(EDITIONS.map(([n]) => n).sort());
  });
});
