// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, sections 1 and 3): "Can customers pay?", pure and table-tested
// (pay-readiness.unit.test.ts). The facts come from routing itself (`coverageAccounts`: what `route` offers, health ignored,
// no amount), the accounts' public columns, the booking terms and the manual methods' booleans. Nothing here adds a rule of
// its own about who may pay: in production `route` offers nothing while every account is in test mode, so neither does this.
import type { PayReadinessMissing, PayReadinessVerdict, PayReadinessView, PaymentMethod } from '@mt/shared';
import { payReadinessKind } from '@mt/shared';
import type { PaymentModeName } from './provider';

export type AccountStatusName = 'active' | 'paused' | 'retired' | 'archived';

export interface ReadinessAccount {
  id: string;
  adapterKey: string;
  displayName: string;
  mode: PaymentModeName;
  status: AccountStatusName;
  /** At least one of its routing rules is switched on. */
  hasEnabledRule: boolean;
  /** Task 22.2: the gateway refuses its credentials, so customers are not offered it. */
  credentialsRejected?: boolean;
  /** A test payment succeeded on it since its credentials last changed (only asked for accounts customers are offered). */
  testPaymentSucceeded: boolean;
}

export interface ReadinessFacts {
  currency: string;
  environmentMode: PaymentModeName;
  salesCountries: readonly string[];
  /** `PaymentRouting.coverageAccounts` for the currency. */
  coverage: ReadonlyArray<{ method: PaymentMethod; country: string; accountIds: readonly string[] }>;
  accounts: readonly ReadinessAccount[];
  manualKey: string;
  termsPublished: boolean;
  manual: { detailsReady: boolean; switchedOn: boolean };
}

const LIVE_STATUSES: readonly AccountStatusName[] = ['active', 'paused'];

/** The accounts a person still works with (retired and archived ones never take a payment again). */
const inUse = (a: ReadinessAccount) => LIVE_STATUSES.includes(a.status);

export function payReadiness(f: ReadinessFacts): PayReadinessView {
  const byId = new Map(f.accounts.map((a) => [a.id, a]));
  const methods = [...new Set(f.coverage.map((c) => c.method))].sort();
  const ways = methods.map((method) => {
    const pairs = f.coverage.filter((c) => c.method === method);
    const ids = [...new Set(pairs.flatMap((p) => p.accountIds))];
    return {
      method,
      kind: payReadinessKind(method),
      countries: [...new Set(pairs.map((p) => p.country))].sort(),
      accounts: ids.flatMap((id) => {
        const a = byId.get(id);
        return a ? [{ accountId: a.id, adapterKey: a.adapterKey, displayName: a.displayName, mode: a.mode }] : [];
      }),
    };
  });
  const covered = new Set(f.coverage.map((c) => c.country));
  const uncoveredCountries = [...f.salesCountries].sort().filter((c) => !covered.has(c));
  const offeredIds = new Set(f.coverage.flatMap((c) => c.accountIds));
  const offeredAccounts = [...offeredIds].map((id) => byId.get(id)).filter((a): a is ReadinessAccount => !!a);
  const verdict: PayReadinessVerdict = ways.length === 0 ? 'nobody' : offeredAccounts.every((a) => a.mode === 'test') ? 'test_only' : 'real';

  const missing: PayReadinessMissing[] = [];
  if (!f.termsPublished) missing.push({ code: 'terms_unpublished' });
  if (f.environmentMode === 'live' && verdict !== 'real') missing.push({ code: 'live_not_available' });
  const gateways = f.accounts.filter((a) => a.adapterKey !== f.manualKey && inUse(a));
  const ref = (a: ReadinessAccount) => ({ accountId: a.id, adapterKey: a.adapterKey, displayName: a.displayName });
  // Account-level advice only where the environment can charge these accounts: in production `route` offers none of them.
  const transfers = f.accounts.filter((a) => a.adapterKey === f.manualKey && inUse(a));
  // Task 22.2: said in any environment, for an account that would otherwise take payments.
  for (const a of gateways) if (a.credentialsRejected && a.status === 'active' && a.hasEnabledRule) missing.push({ code: 'credentials_rejected', ...ref(a) });
  if (f.environmentMode === 'test') {
    // "Connect a gateway" only when there is no account to work with at all: a paused bank transfer account is activated,
    // not replaced (review of the code, point 2).
    if (verdict === 'nobody' && gateways.length === 0 && transfers.length === 0) missing.push({ code: 'no_gateway_account' });
    if (verdict === 'nobody') for (const a of transfers) if (a.status === 'paused') missing.push({ code: 'account_paused', ...ref(a) });
    for (const a of gateways) {
      // A paused account is advice only when nobody can pay: one kept paused beside a working one is a choice.
      if (a.status === 'paused' && verdict === 'nobody') missing.push({ code: 'account_paused', ...ref(a) });
      if (a.status === 'active' && !a.hasEnabledRule) missing.push({ code: 'methods_off', ...ref(a) });
      if (offeredIds.has(a.id) && !a.testPaymentSucceeded) missing.push({ code: 'no_test_payment', ...ref(a) });
    }
  }
  if (transfers.length > 0) {
    if (!f.manual.detailsReady) missing.push({ code: 'bank_details_missing' });
    else if (!f.manual.switchedOn) missing.push({ code: 'transfer_switched_off' });
  }
  return {
    currency: f.currency,
    environmentMode: f.environmentMode,
    allAccountsTest: f.accounts.every((a) => a.mode === 'test'),
    salesCountries: [...f.salesCountries].sort(),
    uncoveredCountries,
    ways,
    missing,
    verdict,
  };
}
