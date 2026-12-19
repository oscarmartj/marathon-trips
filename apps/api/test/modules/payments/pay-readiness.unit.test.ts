// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, sections 1 and 2): "Can customers pay?", without a database.
// Table-driven, failure paths first: nobody can pay, production, paused or switched-off accounts, no test payment, bank
// details missing; and the promise it must never make: a real way to pay while every account is in test mode.
import { describe, expect, it } from 'vitest';
import { PAY_READINESS_MISSING_CODES, payReadinessViewSchema, payReadinessWithoutNames } from '@mt/shared';
import type { PaymentMethod } from '@mt/shared';
import { payReadiness } from '../../../src/modules/payments/core/pay-readiness';
import type { ReadinessAccount, ReadinessFacts } from '../../../src/modules/payments/core/pay-readiness';

const SIM = '00000000-0000-4000-8000-000000000001';
const STRIPE = '00000000-0000-4000-8000-000000000002';
const MANUAL = '00000000-0000-4000-8000-000000000003';

const account = (id: string, adapterKey: string, over: Partial<ReadinessAccount> = {}): ReadinessAccount => ({
  id, adapterKey, displayName: `${adapterKey} account`, mode: 'test', status: 'active', hasEnabledRule: true, testPaymentSucceeded: false, ...over,
});
const pairs = (method: PaymentMethod, ids: string[], countries = ['AU']) => countries.map((country) => ({ method, country, accountIds: ids }));
const facts = (over: Partial<ReadinessFacts> = {}): ReadinessFacts => ({
  currency: 'AUD', environmentMode: 'test', salesCountries: ['AU'], coverage: [], accounts: [], manualKey: 'manual', termsPublished: true,
  manual: { detailsReady: false, switchedOn: false }, ...over,
});
const codes = (f: ReadinessFacts) => payReadiness(f).missing.map((m) => m.code);

describe('payReadiness (task 20.2)', () => {
  it('nobody_can_pay: no account at all, terms unpublished; every country uncovered', () => {
    const v = payReadiness(facts({ termsPublished: false, salesCountries: ['NZ', 'AU'] }));
    expect([v.verdict, v.ways, v.uncoveredCountries]).toEqual(['nobody', [], ['AU', 'NZ']]);
    expect(codes(facts({ termsPublished: false }))).toEqual(['terms_unpublished', 'no_gateway_account']);
  });

  it('environment_and_account_table: never "real" while every account is in test mode; production counts nothing', () => {
    const sim = account(SIM, 'simulator');
    const rows: Array<{ name: string; f: ReadinessFacts; verdict: string; missing: string[] }> = [
      { name: 'test env, card offered, no test payment', f: facts({ coverage: pairs('card', [SIM]), accounts: [sim] }), verdict: 'test_only', missing: ['no_test_payment'] },
      { name: 'test env, card offered, test payment done', f: facts({ coverage: pairs('card', [SIM]), accounts: [{ ...sim, testPaymentSucceeded: true }] }), verdict: 'test_only', missing: [] },
      { name: 'test env, account paused, nothing offered', f: facts({ accounts: [{ ...sim, status: 'paused' }] }), verdict: 'nobody', missing: ['account_paused'] },
      { name: 'test env, account active but no rule on', f: facts({ accounts: [{ ...sim, hasEnabledRule: false }] }), verdict: 'nobody', missing: ['methods_off'] },
      { name: 'test env, a paused spare beside a working one is not advice', f: facts({ coverage: pairs('card', [SIM]), accounts: [{ ...sim, testPaymentSucceeded: true }, account(STRIPE, 'stripe', { status: 'paused' })] }), verdict: 'test_only', missing: [] },
      // Review of the code, point 2: the only account is a paused bank transfer: activate it, not "connect a gateway".
      { name: 'test env, paused bank transfer only, details saved and on', f: facts({ accounts: [account(MANUAL, 'manual', { status: 'paused' })], manual: { detailsReady: true, switchedOn: true } }), verdict: 'nobody', missing: ['account_paused'] },
      { name: 'test env, paused bank transfer only, no details', f: facts({ accounts: [account(MANUAL, 'manual', { status: 'paused' })] }), verdict: 'nobody', missing: ['account_paused', 'bank_details_missing'] },
      { name: 'test env, paused bank transfer beside a working card account is not advice', f: facts({ coverage: pairs('card', [SIM]), accounts: [{ ...sim, testPaymentSucceeded: true }, account(MANUAL, 'manual', { status: 'paused' })], manual: { detailsReady: true, switchedOn: true } }), verdict: 'test_only', missing: [] },
      { name: 'test env, retired account only', f: facts({ accounts: [{ ...sim, status: 'retired' }] }), verdict: 'nobody', missing: ['no_gateway_account'] },
      // In production `route` offers no test account (the CHECK keeps every account in test mode): nothing counts, not
      // even the bank transfer, and no account-level advice that production could not act on.
      { name: 'production, active gateway and transfer, routing offers none', f: facts({ environmentMode: 'live', accounts: [sim, account(MANUAL, 'manual')], manual: { detailsReady: true, switchedOn: true } }), verdict: 'nobody', missing: ['live_not_available'] },
      { name: 'production, transfer without bank details', f: facts({ environmentMode: 'live', accounts: [account(MANUAL, 'manual')] }), verdict: 'nobody', missing: ['live_not_available', 'bank_details_missing'] },
      { name: 'production, nothing at all, terms missing', f: facts({ environmentMode: 'live', termsPublished: false }), verdict: 'nobody', missing: ['terms_unpublished', 'live_not_available'] },
    ];
    for (const r of rows) {
      const v = payReadiness(r.f);
      expect([r.name, v.verdict, v.missing.map((m) => m.code)]).toEqual([r.name, r.verdict, r.missing]);
      expect(v.verdict).not.toBe('real');
      expect(v.allAccountsTest).toBe(true);
      expect(payReadinessViewSchema.safeParse(v).success).toBe(true);
    }
  });

  it('ways: by method, with kind, countries and the accounts route chose, in order', () => {
    const v = payReadiness(facts({
      salesCountries: ['AU', 'NZ'],
      coverage: [...pairs('card', [STRIPE, SIM]), ...pairs('payid_transfer', [MANUAL], ['AU']), ...pairs('card', [SIM], ['NZ'])],
      accounts: [account(SIM, 'simulator', { testPaymentSucceeded: true }), account(STRIPE, 'stripe', { testPaymentSucceeded: true }), account(MANUAL, 'manual')],
      manual: { detailsReady: true, switchedOn: true },
    }));
    expect(v.ways.map((w) => [w.method, w.kind, w.countries, w.accounts.map((a) => a.accountId)])).toEqual([
      ['card', 'card', ['AU', 'NZ'], [STRIPE, SIM]],
      ['payid_transfer', 'transfer', ['AU'], [MANUAL]],
    ]);
    expect([v.verdict, v.uncoveredCountries, v.missing]).toEqual(['test_only', [], []]);
  });

  it('a live account offered would be "real" (unreachable today: the type keeps the panel from assuming otherwise)', () => {
    const v = payReadiness(facts({ coverage: pairs('card', [SIM]), accounts: [account(SIM, 'stripe', { mode: 'live', testPaymentSucceeded: true })] }));
    expect([v.verdict, v.allAccountsTest]).toEqual(['real', false]);
  });

  it('bank transfer: details missing, then switched off; nothing said without a transfer account', () => {
    const manual = account(MANUAL, 'manual');
    expect(codes(facts({ accounts: [manual] }))).toContain('bank_details_missing');
    expect(codes(facts({ accounts: [manual], manual: { detailsReady: true, switchedOn: false } }))).toContain('transfer_switched_off');
    expect(codes(facts({ accounts: [manual], manual: { detailsReady: true, switchedOn: true } }))).not.toEqual(expect.arrayContaining(['bank_details_missing']));
    expect(codes(facts({ accounts: [], manual: { detailsReady: false, switchedOn: false } }))).not.toContain('bank_details_missing');
    // A transfer account is not a gateway: with only a transfer offered, no card gateway is asked for.
    expect(codes(facts({ coverage: pairs('payid_transfer', [MANUAL]), accounts: [manual], manual: { detailsReady: true, switchedOn: true } }))).toEqual([]);
  });

  it('the paused bank transfer is named with its own account, so the panel links to its page', () => {
    const v = payReadiness(facts({ accounts: [account(MANUAL, 'manual', { status: 'paused' })], manual: { detailsReady: true, switchedOn: true } }));
    expect(v.missing).toEqual([{ code: 'account_paused', accountId: MANUAL, adapterKey: 'manual', displayName: 'manual account' }]);
  });

  it('every code is in the closed list; the Today copy drops every name', () => {
    const v = payReadiness(facts({ accounts: [account(SIM, 'simulator', { status: 'paused' }), account(STRIPE, 'stripe', { hasEnabledRule: false })], termsPublished: false }));
    for (const m of v.missing) expect(PAY_READINESS_MISSING_CODES).toContain(m.code);
    expect(JSON.stringify(v)).toContain('simulator account');
    const bare = payReadinessWithoutNames(v);
    expect(JSON.stringify(bare)).not.toContain('displayName');
    expect(payReadinessViewSchema.safeParse(bare).success).toBe(true);
  });
});
