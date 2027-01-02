// Task 23.3: a test must not start failing because the calendar moves. Dates of the sample trip come from
// test/support/trip.ts; a file that keeps date literals is named in calendar-literals.allow.ts with its reason.
import { describe, expect, it } from 'vitest';
import { addDays, today } from '../support/trip';
import { atRisk, dateLiterals, readTestFile, testFiles } from './calendar-literals';
import { ALLOWED } from './calendar-literals.allow';

describe('date literals in test files', () => {
  it('finds each way a test writes a date', () => {
    const year = Number(today().slice(0, 4)) + 1;
    const samples = [`'${year}-06-18'`, `18 June ${year}`, `June 18, ${year}`, `June ${year}`, `18/06/${year}`, `new Date(${year}, 5, 18)`, `{ year: ${year} }`, `year={${year}}`, `'/races/a/${year}/b'`];
    for (const sample of samples) expect(atRisk(dateLiterals(sample), today()), sample).not.toHaveLength(0);
  });

  it('leaves alone comments, the past and the far future', () => {
    const now = Number(today().slice(0, 4));
    expect(atRisk(dateLiterals(`// due ${now + 1}-04-18`), today())).toEqual([]);
    expect(atRisk(dateLiterals(`'${now - 1}-04-18' '${now + 3}-04-18'`), today())).toEqual([]);
    expect(atRisk(dateLiterals(`'${addDays(today(), 540)}'`), today())).toHaveLength(1);
  });

  it('are not about to be overtaken, outside the allow-list', () => {
    const found = testFiles()
      .filter((file) => !(file in ALLOWED))
      .flatMap((file) => atRisk(dateLiterals(readTestFile(file)), today()).map((l) => `${file}:${l.line} ${l.text}`));
    expect(found, 'Use the dates of test/support/trip.ts, or list the file in calendar-literals.allow.ts with its reason').toEqual([]);
  });

  it('have no stale entry in the allow-list', () => {
    const files = new Set(testFiles());
    const stale = Object.keys(ALLOWED).filter((file) => !files.has(file) || dateLiterals(readTestFile(file)).length === 0);
    expect(stale).toEqual([]);
  });
});
