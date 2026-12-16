/**
 * Task 19.2: the one way the admin panel writes a moment. Staff read times in the business time zone, whatever their
 * browser is set to, and every screen uses the same format ("17 Dec 2026, 3:04 pm"). Dates without a time (a race day, a
 * balance due date) are not moments and stay as they are (see `formatDay`).
 */
export const BUSINESS_TIME_ZONE = 'Australia/Brisbane';

const MOMENT = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: BUSINESS_TIME_ZONE });

/** An ISO instant as staff read it. Empty for null, undefined or a value that is not a date. */
export function formatMoment(iso: string | null | undefined): string {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : MOMENT.format(at);
}
