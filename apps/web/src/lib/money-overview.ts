import type { StaffSession } from './server-session';

// Task 19.8: which parts of Money › Overview a session is shown. The parts are the existing reports and each needs the
// permission its API read needs; the page only decides what to draw, the API checks again on every call.

export const MONEY_OVERVIEW_PARTS = {
  customerMoney: ['payments.report.clientMoney'],
  tripResults: ['payments.report.tripResult'],
  forecast: ['payments.report.cashForecast'],
  export: ['payments.export.accountant'],
} as const;

/** Every permission that opens something on the overview: the menu shows the entry to a session that holds any of them. */
export const MONEY_OVERVIEW_PERMISSIONS: readonly string[] = Object.values(MONEY_OVERVIEW_PARTS).flat();

export function canSeeMoneyPart(part: keyof typeof MONEY_OVERVIEW_PARTS, session: Pick<StaffSession, 'isOwner' | 'permissions'> | null): boolean {
  if (!session) return false;
  return session.isOwner || MONEY_OVERVIEW_PARTS[part].some((p) => session.permissions.includes(p));
}
