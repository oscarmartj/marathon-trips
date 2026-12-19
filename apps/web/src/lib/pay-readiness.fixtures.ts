// Task 20.2: "Can customers pay?" as the API reports it, for the panel's tests (no API, no database).
import type { PayReadinessView } from '@mt/shared';

export const SIM_ACCOUNT = '00000000-0000-4000-8000-0000000000a1';

/** A simulator account offered for card in AUD, in test mode, its test payment made: nothing to fix. */
export const readiness = (over: Partial<PayReadinessView> = {}): PayReadinessView => ({
  currency: 'AUD', environmentMode: 'test', allAccountsTest: true, salesCountries: ['AU'], uncoveredCountries: [],
  ways: [{ method: 'card', kind: 'card', countries: ['AU'], accounts: [{ accountId: SIM_ACCOUNT, adapterKey: 'simulator', displayName: 'sim-a1', mode: 'test' }] }],
  missing: [], verdict: 'test_only', ...over,
});

/** Nobody can pay in `currency`: no gateway account at all. */
export const nobodyCanPay = (currency = 'AUD', countries = ['AU']): PayReadinessView =>
  readiness({ currency, uncoveredCountries: countries, ways: [], verdict: 'nobody', missing: [{ code: 'no_gateway_account' }] });
