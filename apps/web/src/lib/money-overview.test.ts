import { describe, expect, it } from 'vitest';
import { MONEY_OVERVIEW_PARTS, MONEY_OVERVIEW_PERMISSIONS, canSeeMoneyPart } from './money-overview';
import { adminNavGroups } from './admin-nav';

const session = (permissions: string[], isOwner = false) => ({ isOwner, permissions });

describe('Money › Overview', () => {
  it('shows each report only to a session that may read it; an owner sees all, no session sees none', () => {
    expect(canSeeMoneyPart('customerMoney', session(['payments.report.clientMoney']))).toBe(true);
    expect(canSeeMoneyPart('tripResults', session(['payments.report.clientMoney']))).toBe(false);
    expect(canSeeMoneyPart('forecast', session(['payments.report.cashForecast']))).toBe(true);
    expect(canSeeMoneyPart('export', session(['payments.export.accountant']))).toBe(true);
    for (const part of Object.keys(MONEY_OVERVIEW_PARTS) as Array<keyof typeof MONEY_OVERVIEW_PARTS>) {
      expect(canSeeMoneyPart(part, session([], true))).toBe(true);
      expect(canSeeMoneyPart(part, null)).toBe(false);
      expect(canSeeMoneyPart(part, session([]))).toBe(false);
    }
  });

  it('the menu entry opens for a session that can read any one of the reports', () => {
    const entry = adminNavGroups.flatMap((g) => g.items).find((i) => i.path === '/admin/money')!;
    expect([...entry.anyOf].sort()).toEqual([...MONEY_OVERVIEW_PERMISSIONS].sort());
    expect(MONEY_OVERVIEW_PERMISSIONS).toHaveLength(4);
  });
});
