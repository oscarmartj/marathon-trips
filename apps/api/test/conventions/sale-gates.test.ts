// Task 21.4: whether something can be sold is decided in one place (catalogue/sellability.ts) and asked by the steps every
// sale goes through. These checks fail when new code sells beside them. Text-based, like module-boundaries.ts.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSources } from './module-boundaries';

const files = readSources(join(__dirname, '../../src'));
const modules = files.filter((f) => f.name.startsWith('modules/'));
const text = (name: string): string => files.find((f) => f.name === name)!.text;
const where = (pattern: RegExp, among = modules): string[] => among.filter((f) => pattern.test(f.text)).map((f) => f.name).sort();

/** Files outside the catalogue that read a package's own sale status, and why they may: none of them sells. */
const READS_SALE_STATUS: Record<string, string> = {
  'modules/bookings/instant.ts': 'passes it through effectiveSaleStatus',
  'modules/panel-search/search.service.ts': 'the panel shows staff the status the package itself has',
};

describe('one place decides whether something can be sold', () => {
  it('no other module reads packages."saleStatus" from the database: it takes the effective one from the catalogue', () => {
    const reads = where(/"saleStatus"::text/).filter((n) => !n.startsWith('modules/catalogue/'));
    expect(reads).toEqual(Object.keys(READS_SALE_STATUS).sort());
    expect(text('modules/bookings/instant.ts')).toContain('effectiveSaleStatus(f.editionStatus, f.saleStatus)');
  });

  it('bookings are created in one method, which refuses a closed edition first', () => {
    expect(where(/\bbooking\.(create|createMany|createManyAndReturn|upsert)\(|INSERT\s+INTO\s+"?bookings"?\b/i)).toEqual(['modules/bookings/request.service.ts']);
    const source = text('modules/bookings/request.service.ts');
    expect(source.match(/\bbooking\.(create|createMany|createManyAndReturn|upsert)\(/g)).toHaveLength(1);
    const body = source.slice(source.indexOf('async insertBooking('));
    expect(body.indexOf('assertEditionTakesSales(')).toBeGreaterThan(0);
    expect(body.indexOf('assertEditionTakesSales(')).toBeLessThan(body.indexOf('createManyAndReturn('));
  });

  it('waiting list offers are made in one place, with the edition locked', () => {
    expect(where(/\.offerIn\(/)).toEqual(['modules/bookings/waitlist-offers.service.ts']);
    const source = text('modules/bookings/waitlist-offers.service.ts');
    const body = source.slice(source.indexOf('async promoteIn('));
    expect(body.indexOf('lockEditionTakesSales(')).toBeGreaterThan(0);
    expect(body.indexOf('lockEditionTakesSales(')).toBeLessThan(body.indexOf('.offerIn('));
  });

  it('only the catalogue compares an edition with cancelled or completed to know if it sells', () => {
    // Other modules may name those statuses for something else; these are the ones that do, and none of them sells.
    const names = where(/edition[^\n]{0,60}(!==?|===?|IN|not)[^\n]{0,20}'(cancelled|completed)'/i).filter((n) => !n.startsWith('modules/catalogue/'));
    expect(names).toEqual([]);
  });
});
