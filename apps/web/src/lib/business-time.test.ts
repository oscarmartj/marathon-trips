import { describe, expect, it } from 'vitest';
import { formatMoment } from './business-time';

// Task 19.2: panel dates were UTC on some screens, the browser's zone on others, and in three formats.
describe('formatMoment', () => {
  it('writes an instant in Brisbane time (no daylight saving), one format', () => {
    // 2026-12-16 23:30 UTC is 9:30 am on 17 December in Brisbane.
    expect(formatMoment('2026-12-16T23:30:00.000Z')).toBe('17 Dec 2026, 9:30 am');
  });
  it('is not the UTC date near midnight (the content list showed the UTC day)', () => {
    expect(formatMoment('2026-06-30T20:00:00Z')).toMatch(/^1 July? 2026/);
  });
  it('is empty for nothing or nonsense', () => {
    expect(formatMoment(null)).toBe('');
    expect(formatMoment(undefined)).toBe('');
    expect(formatMoment('not a date')).toBe('');
  });
});
