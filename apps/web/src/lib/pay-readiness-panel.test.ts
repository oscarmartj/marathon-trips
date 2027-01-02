import { describe, expect, it } from 'vitest';
import type { GoLiveView, PayReadinessView } from '@mt/shared';
import { needsYouLines } from './dashboard-panel';
import { goLiveLines, lineKey } from './go-live';
import { messageCatalogue, t } from './i18n-admin';
import { TERMS_FACT_KEY, canManagePaymentRules, payLineText, payReadinessLine } from './pay-readiness-panel';
import { SIM_ACCOUNT, nobodyCanPay, readiness } from './pay-readiness.fixtures';

// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, sections 1, 2 and 6): "Can customers pay?" in words, from the API's
// facts only. Failure paths first: nobody can pay, production, no permission; and the promise never made: a real way to
// pay while every account is in test mode.

const words = (v: PayReadinessView[] | null, terms = true, currencies: string[] = []) => payLineText(payReadinessLine(v, terms, currencies));

describe('payReadinessLine (task 20.2, criteria 1 and 2)', () => {
  it('nobody can pay: says so, with each fix linked where it is made', () => {
    const l = payReadinessLine([nobodyCanPay()], false);
    expect([l.state, l.key, l.nobody]).toEqual(['todo', 'admin.payReadiness.summary.nobody', true]);
    expect(l.items.map((i) => [i.code, i.href])).toEqual([['terms_unpublished', '/admin/content/pages'], ['no_gateway_account', '/admin/gateways/connect']]);
  });

  it('every account fix links to that account\'s assistant; bank details to the bank transfer page', () => {
    const ref = { accountId: SIM_ACCOUNT, adapterKey: 'simulator', displayName: 'sim-a1' };
    const l = payReadinessLine([readiness({ missing: [{ code: 'account_paused', ...ref }, { code: 'methods_off', ...ref }, { code: 'no_test_payment', ...ref }, { code: 'bank_details_missing' }, { code: 'transfer_switched_off' }] })], true);
    expect(l.items.map((i) => [i.code, i.href])).toEqual([
      ['account_paused', `/admin/gateways/connect/simulator?account=${SIM_ACCOUNT}`],
      ['methods_off', `/admin/gateways/connect/simulator?account=${SIM_ACCOUNT}`],
      ['no_test_payment', `/admin/gateways/connect/simulator?account=${SIM_ACCOUNT}`],
      ['bank_details_missing', '/admin/gateways/connect/manual'],
      ['transfer_switched_off', '/admin/gateways/connect/manual'],
    ]);
    // Without the account's name (the Today list), the sentence still reads.
    const bare = payReadinessLine([readiness({ missing: [{ code: 'no_test_payment', accountId: SIM_ACCOUNT, adapterKey: 'simulator' }] })], true);
    expect(payLineText(bare)).toContain('Make a test payment through a payment account');
  });

  it('credentials the gateway refuses (task 22.2): says so in words, and links to the account', () => {
    const l = payReadinessLine([readiness({ ways: [], verdict: 'nobody', missing: [{ code: 'credentials_rejected', accountId: SIM_ACCOUNT, adapterKey: 'simulator', displayName: 'sim-a1' }] })], true);
    expect([l.nobody, l.items[0]!.href]).toEqual([true, `/admin/gateways/connect/simulator?account=${SIM_ACCOUNT}`]);
    expect(payLineText(l)).toContain('Change the credentials of sim-a1: the gateway refuses them');
  });

  it('no_overpromise_table: environment × state; "can pay" only with "test mode" while the API says test_only', () => {
    const rows: Array<[string, PayReadinessView[] | null, boolean, RegExp, RegExp | null]> = [
      ['test env, card in test mode', [readiness()], true, /^Customers can pay with Card \(through sim-a1\), in test mode only: no real money is taken\.$/, null],
      ['test env, card and transfer', [readiness({ ways: [...readiness().ways, { method: 'payid_transfer', kind: 'transfer', countries: ['AU'], accounts: [] }] })], true, /Card \(through sim-a1\) and PayID or bank transfer, in test mode only/, null],
      ['test env, nobody', [nobodyCanPay()], true, /^Customers cannot pay yet\./, /can pay with/],
      ['production, nothing routes', [readiness({ environmentMode: 'live', ways: [], verdict: 'nobody', uncoveredCountries: ['AU'], missing: [{ code: 'live_not_available' }] })], true, /Customers cannot pay yet\. Every payment account is in test mode/, /can pay with/],
      ['terms unpublished, a way exists', [readiness()], false, /^Customers cannot pay yet\. Your booking terms are not published/, /can pay with/],
      ['no permission', null, true, /not visible to you/, /cannot pay|can pay with/],
    ];
    for (const [name, v, terms, want, never] of rows) {
      const s = words(v, terms);
      expect(s, name).toMatch(want);
      if (never) expect(s, name).not.toMatch(never);
      if (/can pay with/.test(s)) expect(s, name).toMatch(/test mode/);
    }
    // Only an API answer of "real" (impossible while the CHECK exists) drops "test mode".
    expect(words([readiness({ verdict: 'real', allAccountsTest: false })])).toBe('Customers can pay with Card (through sim-a1).');
  });

  it('per currency: the package\'s currency only; another currency\'s gap is not this package\'s', () => {
    const both = [readiness(), nobodyCanPay('NZD', ['NZ'])];
    expect(payReadinessLine(both, true, ['AUD']).state).toBe('done');
    expect(payReadinessLine(both, true, ['NZD']).state).toBe('todo');
    expect(payReadinessLine(both, true).state).toBe('todo');
  });

  it('a way to pay that misses some sales countries names them', () => {
    const l = payReadinessLine([readiness({ salesCountries: ['AU', 'NZ'], uncoveredCountries: ['NZ'] })], true);
    expect(l.items.map((i) => [i.code, i.href])).toEqual([['uncovered', '/admin/gateways']]);
    expect(payLineText(l)).toContain('Customers in NZ have no way to pay.');
  });

  it('who may press "Offer": the owner, or payments.routingRule.manage', () => {
    expect(canManagePaymentRules(null)).toBe(false);
    expect(canManagePaymentRules({ isOwner: false, permissions: ['payments.providerAccount.read'] })).toBe(false);
    expect(canManagePaymentRules({ isOwner: false, permissions: ['payments.routingRule.manage'] })).toBe(true);
    expect(canManagePaymentRules({ isOwner: true, permissions: [] })).toBe(true);
  });
});

describe('one source, one line (task 20.2, criteria 1 and 3)', () => {
  const view = (over: Partial<GoLiveView> = {}): GoLiveView => ({
    race: { id: 'r', slug: 's', name: 'n', status: 'published', version: 1, isDemo: false, distanceCount: 1 }, edition: { id: 'e', year: 2027, status: 'announced', version: 1 },
    termsPublished: true, payReadiness: [nobodyCanPay()], packages: [], packagesTotal: 0, packageLimit: 20,
    visibility: { packages: true, pricing: true, payments: true }, can: { publishRace: true, announceEdition: true, openPackage: true }, ...over,
  });

  it('the checklist and Today say the same sentence from the same readiness', () => {
    const checklist = goLiveLines(view(), null).find((l) => l.key === 'payments')!;
    const today = needsYouLines(null, { today: '2026-12-20', generatedAt: '2026-12-20T00:00:00.000Z', parts: { goLive: { openPackages: 1, openButHidden: 0, firstHiddenEditionId: null, termsPublished: true }, payment: { readiness: nobodyCanPay() } } })
      .find((l) => l.key === 'payment')!;
    expect(t(lineKey(checklist), checklist.values)).toBe(t(today.fullKey!, today.params));
    expect(checklist.pay!.items.map((i) => [i.key, i.href])).toEqual(today.sub!.map((i) => [i.key, i.href]));
  });

  it('Today shows the line only when there is something to fix, and only with a package open', () => {
    const extra = (r: PayReadinessView, open = 1) => ({ today: '2026-12-20', generatedAt: '2026-12-20T00:00:00.000Z', parts: { goLive: { openPackages: open, openButHidden: 0, firstHiddenEditionId: null, termsPublished: true }, payment: { readiness: r } } });
    expect(needsYouLines(null, extra(readiness())).map((l) => l.key)).toEqual([]);
    expect(needsYouLines(null, extra(readiness({ missing: [{ code: 'no_test_payment', accountId: SIM_ACCOUNT, adapterKey: 'simulator' }] }))).find((l) => l.key === 'payment')).toMatchObject({ tone: 'attention' });
    expect(needsYouLines(null, extra(nobodyCanPay())).find((l) => l.key === 'payment')).toMatchObject({ tone: 'bad' });
    expect(needsYouLines(null, extra(nobodyCanPay(), 0)).map((l) => l.key)).toEqual([]);
  });
});

describe('two facts, two texts (task 20.2, criterion 7)', () => {
  type Json = { [k: string]: Json } | string;
  const leaves = (n: Json, p: string): Array<[string, string]> => (typeof n === 'string' ? [[p, n]] : Object.entries(n).flatMap(([k, v]) => leaves(v, `${p}.${k}`)));
  const all = leaves(messageCatalogue() as Json, '');

  it('no message of the panel says "can book it" or "cannot book": booking requests and paying are two facts', () => {
    expect(all.filter(([, v]) => /can book it|cannot book/i.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('unpublished terms: one sentence, used by Today, the checklist and the gateways line', () => {
    expect(t(TERMS_FACT_KEY)).toMatch(/customers can send booking requests, but nobody can pay until you publish them/);
    const today = needsYouLines(null, { today: '2026-12-20', generatedAt: '2026-12-20T00:00:00.000Z', parts: { goLive: { openPackages: 1, openButHidden: 0, firstHiddenEditionId: null, termsPublished: false } } }).find((l) => l.key === 'terms')!;
    expect(today.fullKey).toBe(TERMS_FACT_KEY);
    expect(payReadinessLine([readiness()], false).items[0]!.key).toBe(TERMS_FACT_KEY);
    expect(payReadinessLine(null, false).items[0]!.key).toBe(TERMS_FACT_KEY);
    // No other message says that unpublished terms stop customers booking.
    expect(all.filter(([, v]) => /terms/i.test(v) && /not published/i.test(v) && /book/i.test(v)).map(([p]) => p)).toEqual([`.${TERMS_FACT_KEY}`]);
  });

  it('visible and open: the checklist\'s sentence talks about booking requests, and points to "Can customers pay?" for paying', () => {
    expect(t('admin.catalogue.goLive.text.openVisible')).toMatch(/open for booking requests/);
    expect(t('admin.catalogue.goLive.text.openVisible')).toContain(t('admin.payReadiness.title'));
  });
});
