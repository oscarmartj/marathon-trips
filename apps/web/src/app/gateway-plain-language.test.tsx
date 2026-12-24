import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GATEWAY_SETUP_GUIDES } from '@mt/shared';
import type { GatewaySetupGuide } from '@mt/shared';
import { WizardView } from '@/components/admin/gateway-wizard/connect-wizard';
import type { WizardState } from '@/components/admin/gateway-wizard/connect-wizard';
import { ConnectIndexView } from '@/components/admin/gateway-wizard/connect-index';
import { BankDetailsView, bankProblem } from '@/components/admin/gateway-wizard/bank-details';
import type { ManualMethodView } from '@/components/admin/gateway-wizard/bank-details';
import { OfferSection, TestPaymentSection } from '@/components/admin/gateway-wizard/wizard-parts';
import { PayLineView } from '@/components/admin/pay-readiness-panel';
import { fieldLabel, offerPoint } from '@/lib/gateway-wizard-panel';
import type { AccountSetupView, SetupGuideItem } from '@/lib/gateway-wizard-panel';
import type { AccountView, AdapterView } from '@/lib/gateways-panel';
import { messageCatalogue, t } from '@/lib/i18n-admin';
import { payReadinessLine } from '@/lib/pay-readiness-panel';
import { nobodyCanPay, readiness } from '@/lib/pay-readiness.fixtures';

// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, section 5; criterion 4): the gateway pages in plain words. The
// main text of every gateway's assistant, with and without an account, has none of the developer words below; they live
// only under "Technical details" (`<details data-technical>`), or in a provider's own name for what to click, quoted and
// marked `data-provider-term`, whose text is always one of `admin.gatewaySetup.providerTerms`.

/** Developer words that the main text never uses. */
const BANNED = /webhook|idempoten|adapter|endpoint|sandbox|api key|payload|hmac/i;

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (html: string) => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
/** The page without its technical details and the providers' quoted names: what a person reads first. */
const mainText = (html: string) => text(html
  .replace(/<details[^>]*data-technical[^>]*>[\s\S]*?<\/details>/g, ' ')
  .replace(/<q data-provider-term="true">[\s\S]*?<\/q>/g, ' '));
const providerTerms = (html: string) => [...html.matchAll(/<q data-provider-term="true">([\s\S]*?)<\/q>/g)].map((m) => decode(m[1]!));

type Json = { [k: string]: Json } | string;
const leaves = (node: Json, path: string): Array<[string, string]> =>
  typeof node === 'string' ? [[path, node]] : Object.entries(node).flatMap(([k, v]) => leaves(v, `${path}.${k}`));
const catalogue = messageCatalogue() as { admin: Record<string, Json> };
const TERMS = new Set(leaves((catalogue.admin.gatewaySetup as Record<string, Json>).providerTerms!, 'p').map(([, v]) => v));
const TECHNICAL = leaves((catalogue.admin.gatewaySetup as Record<string, Json>).technical!, 't').map(([, v]) => v).filter((v) => v.length > 20);

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
/** Each gateway's credential fields, with developer-worded manifest labels that must never reach the page. */
const FIELDS: Record<string, string[]> = {
  simulator: [], manual: [], stripe: ['secretKey'], stripe_bnpl: ['secretKey'], paypal: ['clientId', 'clientSecret'],
  pin_payments: ['secretKey', 'publishableKey'], eway: ['apiKey', 'apiPassword', 'publicApiKey'], airwallex: ['clientId', 'apiKey'],
};
const MANIFEST_LABEL = 'Webhook signing secret from the sandbox API key endpoint (adapter label)';

const itemOf = (g: GatewaySetupGuide): SetupGuideItem => ({
  adapterKey: g.adapterKey, displayName: g.adapterKey === 'manual' ? 'Bank transfer (manual)' : `Gateway ${g.adapterKey}`, status: 'experimental', testOnly: g.adapterKey === 'simulator',
  creatable: true, creatableReason: null, credentialFields: FIELDS[g.adapterKey]!.map((key) => ({ key, label: MANIFEST_LABEL })),
  webhookSecret: g.webhook.kind === 'entered' ? 'entered' : 'generated',
  guide: { providerSteps: g.providerSteps, links: g.links, notes: g.notes, webhook: g.webhook, sandboxEnv: g.sandboxEnv, keyPermissions: g.keyPermissions ?? [] },
  methods: g.methods.map((m) => ({ method: m.method, declared: !m.status, ...(m.status ? { status: m.status } : {}), notes: [...m.notes], enabledAtProvider: 'unknown' as const })),
  liveBlockers: ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'adapter_test_only', 'adapter_cannot_be_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded'],
});
const adapterOf = (g: GatewaySetupGuide): AdapterView => ({
  key: g.adapterKey, displayName: g.adapterKey, status: 'experimental', testOnly: false, methods: g.methods.filter((m) => !m.status).map((m) => m.method), currencies: ['AUD'],
  credentialFields: FIELDS[g.adapterKey]!.map((key) => ({ key, label: MANIFEST_LABEL })),
  webhookSecret: g.webhook.kind === 'entered' ? { source: 'entered', label: MANIFEST_LABEL } : { source: 'generated' },
  creatable: true, creatableReason: null,
} as AdapterView);
const accountOf = (g: GatewaySetupGuide, status: AccountView['status']): AccountView => ({
  id: ID, adapterKey: g.adapterKey, displayName: 'My account', mode: 'test', status, version: 1, pauseReasonCode: status === 'paused' ? 'staff' : null, lastConnectionTestAt: null,
  lastConnectionTestResult: 'ok', connectionTestCurrent: true, webhookSecretSet: true, lastWebhookReceivedAt: null, lastWebhookRejection: null, adapterStatus: 'experimental',
  allowedTransitions: status === 'paused' ? ['active', 'retired'] : ['paused', 'retired'],
});
const setupOf = (g: GatewaySetupGuide, status: AccountView['status'], codes: { offered: string; test: string }): AccountSetupView => ({
  accountId: ID, adapterKey: g.adapterKey, displayName: 'My account', status, version: 1, adapterStatus: 'experimental', guideAvailable: true,
  connectionTest: { result: 'ok', at: null, current: true },
  steps: [
    { id: 'credentials_saved', state: 'done' }, { id: 'connection_tested', state: 'done' },
    { id: 'signed_event_received', state: 'waiting', code: 'no_signed_event_yet' },
    { id: 'active_test_mode', state: status === 'active' ? 'done' : 'todo', ...(status === 'active' ? {} : { code: 'staff' }) },
    { id: 'offered_to_customers', ...(codes.offered === 'done' ? { state: 'done' } : { state: codes.offered === 'activate_first' ? 'blocked' : 'todo', code: codes.offered }) },
    { id: 'test_payment_succeeded', ...(codes.test === 'done' ? { state: 'done' } : codes.test === 'offer_first' ? { state: 'blocked', code: 'offer_first' } : { state: 'waiting', code: codes.test }) },
    { id: 'sandbox_evidence', state: 'todo', code: 'run_test_sandbox' }, { id: 'adapter_verified', state: 'todo', code: 'reviewed_pr_with_sandbox_evidence' },
    { id: 'live_eligible', state: 'blocked', code: 'live_mode_not_built' }, { id: 'live', state: 'blocked', code: 'live_mode_not_built' },
  ],
  signedEvents: g.webhook.kind === 'entered' ? { state: 'waiting', code: 'no_signed_event_yet', required: g.webhook.events.map((event) => ({ event, seenAt: null })), lastEventAt: null, lastBadSignatureAt: null } : null,
  methods: g.methods.map((m) => ({ method: m.method, declared: !m.status, notes: [...m.notes], routingRule: codes.offered === 'methods_off' || codes.offered === 'activate_first' ? 'none' as const : 'enabled' as const, enabledAtProvider: 'unknown' as const })),
  live: { eligible: false, blockers: ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'adapter_test_only', 'adapter_cannot_be_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded'] },
  sandboxEnv: [...g.sandboxEnv],
});
const POINTS: Array<{ status: AccountView['status']; offered: string; test: string }> = [
  { status: 'paused', offered: 'activate_first', test: 'offer_first' },
  { status: 'paused', offered: 'offered_when_activated', test: 'offer_first' },
  { status: 'active', offered: 'methods_off', test: 'offer_first' },
  { status: 'active', offered: 'done', test: 'no_test_payment_yet' },
  { status: 'active', offered: 'done', test: 'credentials_changed_since_last_payment' },
  { status: 'active', offered: 'done', test: 'done' },
];
const pages = (g: GatewaySetupGuide): Array<[string, string]> => {
  const base = (over: Partial<WizardState>): WizardState => ({
    guide: itemOf(g), adapter: adapterOf(g), accounts: [], setup: null, url: null, problems: { create: null, credentials: null, webhookSecret: null }, canManageRules: true, ...over,
  });
  return [
    [`${g.adapterKey}: no account`, renderToStaticMarkup(<WizardView state={base({})} />)],
    ...POINTS.map((p): [string, string] => [`${g.adapterKey}: ${p.status}, ${p.offered}, ${p.test}`,
      renderToStaticMarkup(<WizardView state={base({ accounts: [accountOf(g, p.status)], setup: setupOf(g, p.status, p) })} />)]),
  ];
};
const ALL = GATEWAY_SETUP_GUIDES.flatMap(pages);

describe('plain words on the gateway pages (task 20.2, criterion 4)', () => {
  it('the fixtures cover every gateway with a guide', () => {
    expect(Object.keys(FIELDS).sort()).toEqual(GATEWAY_SETUP_GUIDES.map((g) => g.adapterKey).sort());
  });

  it.each(ALL)('%s: no developer word in the main text', (_name, html) => {
    const main = mainText(html);
    expect(main.match(BANNED)?.[0] ?? null).toBeNull();
    // The manifest's own labels never reach the page: the panel's labels stand in for them.
    expect(html).not.toContain(MANIFEST_LABEL);
  });

  it.each(ALL)('%s: a provider\'s own name is one of the closed list, and technical words only under "Technical details"', (_name, html) => {
    for (const term of providerTerms(html)) expect(TERMS.has(term), term).toBe(true);
    const main = mainText(html);
    for (const v of TECHNICAL) expect(main.includes(v), v).toBe(false);
    if (/data-technical/.test(html)) expect(html).toContain(`<summary>${t('admin.gatewaySetup.technical.summary')}</summary>`);
  });

  it('the bank transfer: no notification address to copy, no "register it with the provider", no "test account"', () => {
    const manual = GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === 'manual')!;
    const url = { account: 'Bank', accountId: ID, value: 'https://api.example.test/payments/webhooks/abc' };
    const html = renderToStaticMarkup(<WizardView state={{ guide: itemOf(manual), adapter: adapterOf(manual), accounts: [accountOf(manual, 'active')], setup: setupOf(manual, 'active', { offered: 'done', test: 'done' }), url, problems: { create: null, credentials: null, webhookSecret: null } }} />);
    expect(html).not.toContain('data-testid="webhook-url"');
    expect(text(html)).not.toMatch(/register it with the provider|add it at the gateway|test account/i);
    expect(text(html)).toContain(t('admin.gatewaySetup.webhook.manual'));
    expect(text(html)).toContain(t('admin.gatewaySetup.create.manualTitle'));
    // A gateway that sends notifications still shows its address once, right after it is made.
    const stripe = GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === 'stripe')!;
    expect(renderToStaticMarkup(<WizardView state={{ guide: itemOf(stripe), adapter: adapterOf(stripe), accounts: [], setup: null, url: { ...url, accountId: ID }, problems: { create: null, credentials: null, webhookSecret: null } }} />)).toContain('data-testid="webhook-url"');
  });

  it('every message of the gateway pages outside "Technical details" and the providers\' names is free of developer words', () => {
    const offenders = ['gateways', 'gatewaySetup', 'routing', 'payReadiness', 'common']
      .flatMap((ns) => leaves(catalogue.admin[ns]!, `admin.${ns}`))
      .filter(([path]) => !/\.technical\.|\.providerTerms\.|\.stepTerms\.|\.fieldTerms\./.test(path))
      .filter(([, v]) => BANNED.test(v))
      .map(([path, v]) => `${path} = ${v}`);
    expect(offenders).toEqual([]);
  });

  it('every credential field has the panel\'s own label; an unknown one reads as a generic label', () => {
    for (const [adapter, keys] of Object.entries(FIELDS)) for (const k of keys) expect(fieldLabel(adapter, k)).not.toBe(t('admin.gatewaySetup.fieldLabels.generic'));
    expect(fieldLabel('stripe', 'somethingNew')).toBe(t('admin.gatewaySetup.fieldLabels.generic'));
  });

  it('the bank details form is plain too, empty, saved and refused', () => {
    const empty: ManualMethodView = { method: 'payid_transfer', version: 0, enabled: false, countries: [], displayOrder: 0, instructions: null, payeeName: null, payId: null, bank: null, problems: ['payee_name_missing', 'payee_account_missing', 'countries_missing'] };
    const saved: ManualMethodView = { ...empty, version: 3, enabled: true, countries: ['AU'], payeeName: 'Tabiso Run Test', payId: { type: 'email', value: 'p•••@example.test' }, bank: { bsb: '•••-000', accountNumber: '•••••678' }, problems: [] };
    const refused = bankProblem({ status: 422, body: { code: 'payment_method_invalid', problems: ['bsb_invalid'] } });
    for (const html of [renderToStaticMarkup(<BankDetailsView method={empty} problem={null} />), renderToStaticMarkup(<BankDetailsView method={saved} problem={refused} />)]) {
      expect(mainText(html).match(BANNED)?.[0] ?? null).toBeNull();
      expect(text(html)).not.toMatch(/test account/i);
    }
  });

  it('a change of credentials warns before it is made when it would restart a check that is done (plan 20.2, section 3)', () => {
    const stripe = GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === 'stripe')!;
    const at = (testDone: boolean) => text(renderToStaticMarkup(<WizardView state={{ guide: itemOf(stripe), adapter: adapterOf(stripe), accounts: [accountOf(stripe, 'active')], setup: setupOf(stripe, 'active', { offered: 'done', test: testDone ? 'done' : 'no_test_payment_yet' }), url: null, problems: { create: null, credentials: null, webhookSecret: null } }} />));
    expect(at(true)).toContain(t('admin.gatewaySetup.secrets.restartsChecks'));
    expect(at(false)).not.toContain(t('admin.gatewaySetup.secrets.restartsChecks'));
  });

  it('the index of gateways is plain too', () => {
    const html = renderToStaticMarkup(<ConnectIndexView guides={GATEWAY_SETUP_GUIDES.map(itemOf)} accounts={[]} />);
    expect(mainText(html).match(BANNED)?.[0] ?? null).toBeNull();
  });
});

describe('an error that sends staff to a button (task 20.close)', () => {
  it('names the button by its real label', () => {
    expect(t('admin.gateways.errors.publishable_key_missing')).toContain(`“${t('admin.gateways.action.credentials')}”`);
  });
});

describe('the assistant\'s order: activate, offer, then a test payment (task 20.2, criterion 5)', () => {
  const stripe = GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === 'stripe')!;
  const at = (p: (typeof POINTS)[number], canManageRules = true) =>
    renderToStaticMarkup(<WizardView state={{ guide: itemOf(stripe), adapter: adapterOf(stripe), accounts: [accountOf(stripe, p.status)], setup: setupOf(stripe, p.status, p), url: null, problems: { create: null, credentials: null, webhookSecret: null }, canManageRules }} />);

  it('paused, no rule: activate first, no "Offer" button, no test payment yet', () => {
    const html = at(POINTS[0]!);
    expect(html).toContain('data-point="activate_first"');
    expect(text(html)).toContain(t('admin.gatewaySetup.offer.point.activate_first'));
    expect(html).not.toContain(t('admin.gatewaySetup.offer.button', { methods: 'Card, Apple Pay and Google Pay' }));
    expect(html).not.toContain('data-testid="test-payment-section"');
    expect(html).not.toContain('data-testid="offered-when-activated"');
  });

  it('paused with a rule on (an account from before): the "Activate" button says it will be offered at once', () => {
    const html = at(POINTS[1]!);
    expect(html).toContain('data-testid="offered-when-activated"');
    expect(text(html)).toContain(t('admin.gatewaySetup.account.offeredWhenActivated'));
  });

  it('active, no rule: the "Offer" button names the real methods it adds; without the permission, words only', () => {
    const html = at(POINTS[2]!);
    expect(html).toContain('data-point="offer"');
    expect(text(html)).toContain('Offer Card, Apple Pay and Google Pay to customers');
    const without = at(POINTS[2]!, false);
    expect(text(without)).not.toContain('Offer Card, Apple Pay and Google Pay to customers');
    expect(text(without)).toContain(t('admin.gatewaySetup.offer.noPermission'));
  });

  it('offered: the test payment is explained, never automated; a credential change says so; done once it succeeded', () => {
    const waiting = at(POINTS[3]!);
    expect(waiting).toContain('data-point="offered"');
    expect(waiting).toContain('data-testid="test-payment-section" data-state="waiting"');
    for (const k of ['book', 'pay', 'back']) expect(text(waiting)).toContain(t(`admin.gatewaySetup.testPayment.how.${k}`));
    expect(text(waiting)).toContain(t('admin.gatewaySetup.testPayment.noShortcut'));
    expect(text(at(POINTS[4]!))).toContain(t('admin.gatewaySetup.testPayment.changed'));
    expect(text(at(POINTS[5]!))).toContain(t('admin.gatewaySetup.testPayment.done'));
  });

  it('offerPoint: rules that exist but are off go to the payment rules, never switched on here; a transfer has no "Offer"', () => {
    const s = setupOf(stripe, 'active', { offered: 'methods_disabled', test: 'offer_first' });
    expect(offerPoint(s)).toBe('rules_page');
    expect(offerPoint({ ...s, adapterKey: 'manual' })).toBe('not_applicable');
    expect(renderToStaticMarkup(<OfferSection point="not_applicable" methods="" canManageRules />)).toBe('');
    expect(text(renderToStaticMarkup(<TestPaymentSection state="done" code={undefined} />))).toContain(t('admin.gatewaySetup.testPayment.done'));
  });
});

describe('"Can customers pay?" as rendered (task 20.2, criterion 9)', () => {
  it('each thing to fix is a link to where it is fixed; nothing claims more than test mode', () => {
    const html = renderToStaticMarkup(<PayLineView line={payReadinessLine([nobodyCanPay()], false)} />);
    expect(html).toContain('href="/admin/content/pages"');
    expect(html).toContain('href="/admin/gateways/connect"');
    const ok = text(renderToStaticMarkup(<PayLineView line={payReadinessLine([readiness()], true)} />));
    expect(ok).toMatch(/test mode only: no real money is taken/);
  });
});
