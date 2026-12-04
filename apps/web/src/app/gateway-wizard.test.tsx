import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GATEWAY_SETUP_GUIDES, LIVE_BLOCKER_CODES, SETUP_NOTE_CODES, SETUP_STEP_IDS } from '@mt/shared';
import type { GatewaySetupGuide } from '@mt/shared';
import { WizardView } from '@/components/admin/gateway-wizard/connect-wizard';
import type { WizardState } from '@/components/admin/gateway-wizard/connect-wizard';
import { ConnectIndexView } from '@/components/admin/gateway-wizard/connect-index';
import { STEP_CODES, credentialProblem } from '@/lib/gateway-wizard-panel';
import type { AccountSetupView, SetupGuideItem } from '@/lib/gateway-wizard-panel';
import type { AccountView, AdapterView } from '@/lib/gateways-panel';
import { messageCatalogue, t } from '@/lib/i18n-admin';

// Task 13.1b: the gateway setup assistant as rendered, its copy, and the rules that keep it away from real money.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const guideOf = (key: string): GatewaySetupGuide => GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === key)!;
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const stripeItem = (over: Partial<SetupGuideItem> = {}): SetupGuideItem => {
  const g = guideOf('stripe');
  return {
    adapterKey: 'stripe', displayName: 'Stripe', status: 'experimental', testOnly: false, creatable: true, creatableReason: null,
    credentialFields: [{ key: 'secretKey', label: 'Secret key (test mode, sk_test_… or rk_test_…)' }], webhookSecret: 'entered',
    guide: { providerSteps: g.providerSteps, links: g.links, notes: g.notes, webhook: g.webhook, sandboxEnv: g.sandboxEnv, keyPermissions: [] },
    methods: [
      { method: 'card', declared: true, notes: ['enabled_at_provider_unknown'], enabledAtProvider: 'unknown' },
      { method: 'apple_pay', declared: true, notes: ['wallets_offered_by_checkout_card', 'enabled_at_provider_unknown'], enabledAtProvider: 'unknown' },
      { method: 'google_pay', declared: true, notes: ['wallets_offered_by_checkout_card', 'enabled_at_provider_unknown'], enabledAtProvider: 'unknown' },
      { method: 'link', declared: false, status: 'not_offered', notes: ['link_not_offered_needs_code_task', 'enabled_at_provider_unknown'], enabledAtProvider: 'unknown' },
    ],
    liveBlockers: ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded'],
    ...over,
  };
};
const stripeAdapter: AdapterView = {
  key: 'stripe', displayName: 'Stripe', status: 'experimental', testOnly: false, methods: ['card', 'apple_pay', 'google_pay'], currencies: ['AUD'],
  credentialFields: [{ key: 'secretKey', label: 'Secret key (test mode, sk_test_… or rk_test_…)' }], webhookSecret: { source: 'entered', label: 'Webhook signing secret (whsec_…)' },
  creatable: true, creatableReason: null,
};
const account = (over: Partial<AccountView> = {}): AccountView => ({
  id: ID, adapterKey: 'stripe', displayName: 'Stripe test', mode: 'test', status: 'paused', version: 3, pauseReasonCode: 'staff', lastConnectionTestAt: null,
  lastConnectionTestResult: 'ok', connectionTestCurrent: true, webhookSecretSet: true, lastWebhookReceivedAt: null, lastWebhookRejection: null, adapterStatus: 'experimental',
  allowedTransitions: ['active', 'retired'], ...over,
});
const setup = (over: Partial<AccountSetupView> = {}): AccountSetupView => ({
  accountId: ID, adapterKey: 'stripe', displayName: 'Stripe test', status: 'paused', version: 3, adapterStatus: 'experimental', guideAvailable: true,
  connectionTest: { result: 'ok', at: null, current: true },
  steps: [
    { id: 'credentials_saved', state: 'done' }, { id: 'connection_tested', state: 'done' },
    { id: 'signed_event_received', state: 'blocked', code: 'bad_signature_after_last_event' }, { id: 'active_test_mode', state: 'todo', code: 'staff' },
    { id: 'sandbox_evidence', state: 'todo', code: 'run_test_sandbox' }, { id: 'adapter_verified', state: 'todo', code: 'reviewed_pr_with_sandbox_evidence' },
    { id: 'live_eligible', state: 'blocked', code: 'live_mode_not_built' }, { id: 'live', state: 'blocked', code: 'live_mode_not_built' },
  ],
  signedEvents: { state: 'blocked', code: 'bad_signature_after_last_event', required: guideOf('stripe').webhook.kind === 'entered' ? (guideOf('stripe').webhook as { events: readonly string[] }).events.map((event) => ({ event, seenAt: null })) : [], lastEventAt: null, lastBadSignatureAt: null },
  methods: [
    { method: 'card', declared: true, notes: ['enabled_at_provider_unknown'], routingRule: 'enabled', enabledAtProvider: 'unknown' },
    { method: 'link', declared: false, status: 'not_offered', notes: ['link_not_offered_needs_code_task', 'enabled_at_provider_unknown'], enabledAtProvider: 'unknown' },
  ],
  live: { eligible: false, blockers: ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded'] },
  sandboxEnv: ['STRIPE_SANDBOX_SECRET_KEY', 'STRIPE_SANDBOX_WEBHOOK_SECRET'],
  ...over,
});
const state = (over: Partial<WizardState> = {}): WizardState => ({
  guide: stripeItem(), adapter: stripeAdapter, accounts: [account()], setup: setup(), url: null, problems: { create: null, credentials: null, webhookSecret: null }, ...over,
});
const render = (s: WizardState) => renderToStaticMarkup(<WizardView state={s} />);

describe('no way to real money (13.1b criterion 5; plan 13.1, section 0)', () => {
  it('offers no mode control and no "go live" action, with or without an account', () => {
    for (const html of [render(state()), render(state({ setup: null })), render(state({ setup: null, accounts: [] }))]) {
      expect(html).not.toMatch(/name="[^"]*mode[^"]*"|id="[^"]*mode[^"]*"/i);
      expect(html).not.toMatch(/<option[^>]*value="live"/);
      const buttons = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]!).trim());
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) expect(b).not.toMatch(/live|real|production/i);
      const links = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
      for (const l of links) expect(l).not.toMatch(/live|mode=/i);
    }
  });

  it('the only status change offered is activation in test mode, and only when the API allows it', () => {
    expect(text(render(state()))).toContain(t('admin.gatewaySetup.account.activate'));
    expect(text(render(state({ accounts: [account({ allowedTransitions: ['paused'] })] })))).not.toContain(t('admin.gatewaySetup.account.activate'));
  });

  it('explains why the account cannot take real payments, with the sandbox variables', () => {
    const page = text(render(state()));
    expect(page).toContain(t('admin.gatewaySetup.live.title'));
    for (const c of ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded']) expect(page).toContain(t(`admin.gatewaySetup.live.blockers.${c}`));
    expect(page).toContain('STRIPE_SANDBOX_SECRET_KEY');
    expect(page).toContain(t('admin.gatewaySetup.stepStates.blocked'));
  });

  it('in production says no accounts are added and shows no form to add one', () => {
    const html = render(state({ guide: stripeItem({ creatable: false, creatableReason: 'account_mode_not_for_environment' }), setup: null, accounts: [] }));
    expect(text(html)).toContain(t('admin.gatewaySetup.production'));
    expect(html).not.toContain('id="create-name"');
    expect(html).not.toContain(t('admin.gatewaySetup.create.submit'));
    const index = text(renderToStaticMarkup(<ConnectIndexView guides={[stripeItem({ creatable: false, creatableReason: 'account_mode_not_for_environment' })]} accounts={[]} />));
    expect(index).toContain(t('admin.gatewaySetup.production'));
  });
});

describe('secrets (13.1b criterion 3)', () => {
  it('every secret input is a password field, never pre-filled, never autocompleted or spell-checked', () => {
    const html = render(state({ setup: setup(), accounts: [account()] }));
    const inputs = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    const secrets = inputs.filter((i) => /id="(create|change-credentials|webhook-secret)-(?!name)/.test(i));
    expect(secrets.length).toBe(3); // create-secretKey, change-credentials-secretKey, webhook-secret-webhookSecret
    for (const i of secrets) {
      expect(i).toContain('type="password"');
      expect(i).toContain('autoComplete="off"');
      expect(i).toContain('spellCheck="false"');
      expect(i).not.toMatch(/\svalue=|defaultValue/);
    }
  });

  it('a refused key shows a field error and the live-key warning, linked to the field, without the value', () => {
    const problem = credentialProblem({ status: 422, body: { code: 'credentials_invalid', fields: ['secretKey'], liveLooking: ['secretKey'] } }, stripeItem().credentialFields);
    const html = render(state({ setup: null, problems: { create: problem, credentials: null, webhookSecret: null } }));
    expect(html).toMatch(/<input[^>]*id="create-secretKey"[^>]*aria-invalid="true"[^>]*aria-describedby="create-secretKey-error"/);
    expect(html).toContain('id="create-secretKey-error" data-live-looking="true"');
    expect(html).toMatch(/role="alert"[^>]*data-testid="create-errors"/);
    expect(html).toContain('href="#create-secretKey"');
    expect(text(html)).toContain(t('admin.gatewaySetup.errors.liveLooking', { field: stripeItem().credentialFields[0]!.label }));
    expect(html).not.toContain('sk_live');
    const change = render(state({ problems: { create: null, credentials: problem, webhookSecret: null } }));
    expect(change).toMatch(/<input[^>]*id="change-credentials-secretKey"[^>]*aria-invalid="true"/);
  });

  it('if the setup cannot be loaded right after the account was made, the one-time address stays with a way to try again', () => {
    const url = { account: 'Stripe test', accountId: ID, value: 'https://api.example.test/payments/webhooks/abc' };
    const html = render(state({ setup: null, url, setupFailed: ID }));
    expect(html).toContain(url.value);
    expect(html).toMatch(/role="alert" data-testid="setup-failed"/);
    expect(text(html)).toContain(t('admin.gatewaySetup.account.retry'));
  });

  it('no live region inside another: the one-time address is plain text inside its status card', () => {
    const html = render(state({ url: { account: 'Stripe test', accountId: ID, value: 'https://api.example.test/payments/webhooks/abc' } }));
    expect(html).not.toContain('<output');
    const card = /<div class="card stack" role="status" data-testid="webhook-url-once">([\s\S]*?)<\/div><\/div>/.exec(html)![1]!;
    expect(card).not.toMatch(/role="(status|alert|log)"|aria-live/);
  });

  it('"enabled at the provider" is said once per method, in its column', () => {
    const html = render(state());
    const cardRow = /<tr data-method="card">([\s\S]*?)<\/tr>/.exec(html)![1]!;
    expect(text(cardRow)).toContain(t('admin.gatewaySetup.methods.providerState.unknown'));
    expect(text(cardRow)).not.toContain(t('admin.gatewaySetup.notes.enabled_at_provider_unknown'));
  });

  it('the webhook address appears only right after it was made, for that account', () => {
    const url = { account: 'Stripe test', accountId: ID, value: 'https://api.example.test/payments/webhooks/abc' };
    expect(render(state())).not.toContain('data-testid="webhook-url"');
    expect(render(state({ url: { ...url, accountId: '11111111-1111-4111-8111-111111111111' } }))).not.toContain(url.value);
    const html = render(state({ url }));
    expect(html).toContain(url.value);
    expect(text(html)).toContain(t('admin.gatewaySetup.webhook.urlOnce'));
    expect(text(html)).toContain(t('admin.gatewaySetup.webhook.copy'));
    expect(text(html)).toContain(t('admin.gatewaySetup.webhook.regenerate'));
  });
});

describe('the assistant as rendered (13.1b criteria 1, 5 and 6)', () => {
  it('an ordered list of steps, state in words, exactly one current step', () => {
    const html = render(state());
    const steps = /<ol class="stack" data-testid="setup-steps">([\s\S]*?)<\/ol>/.exec(html)![1]!;
    expect(steps.match(/<li/g)).toHaveLength(SETUP_STEP_IDS.length);
    expect(steps.match(/aria-current="step"/g)).toHaveLength(1);
    expect(steps).toMatch(/aria-current="step" data-step="signed_event_received"/);
    expect(text(steps)).toContain(t('admin.gatewaySetup.stepCodes.bad_signature_after_last_event'));
    for (const id of SETUP_STEP_IDS) expect(text(steps)).toContain(t(`admin.gatewaySetup.stepNames.${id}`));
  });

  it('lists the events to subscribe to, disputes included, and which have arrived', () => {
    const page = text(render(state()));
    expect(page).toContain('charge.dispute.*');
    expect(page).toContain(t('admin.gatewaySetup.notes.dispute_events_required'));
    expect(page).toContain(t('admin.gatewaySetup.signed.notSeen'));
  });

  it('the methods table says what we cannot check, and that Link is not offered', () => {
    const page = text(render(state()));
    expect(page).toContain(t('admin.gatewaySetup.methods.providerState.unknown'));
    expect(page).toContain(t('admin.gatewaySetup.notes.link_not_offered_needs_code_task'));
    expect(page).toContain(t('admin.gatewaySetup.methods.not_offered'));
  });

  it('what is left at the provider is the person\'s to do, and steps without a documented link are plain text', () => {
    const html = render(state());
    expect(text(html)).toContain(t('admin.gatewaySetup.humanOnly.createAccount'));
    expect(text(html)).toContain(t('admin.gatewaySetup.humanOnly.acceptTerms'));
    expect(text(html)).toContain(t('admin.gatewaySetup.humanOnly.identity'));
    const webhookStep = /<li data-provider-step="createWebhookEndpoint">([\s\S]*?)<\/li>\s*<li data-provider-step/.exec(html)![1]!;
    expect(webhookStep).not.toContain('<a ');
    expect(text(webhookStep)).toContain(t('admin.gatewaySetup.notes.link_not_yet_documented'));
  });

  it('external links open in a new tab, say so, and carry neither opener nor referrer', () => {
    const html = render(state());
    const links = [...html.matchAll(/<a [^>]*target="_blank"[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a).toContain('rel="noopener noreferrer"');
      expect(a).toMatch(/href="https:\/\//);
      expect(a).toContain(t('admin.gatewaySetup.guide.newTab'));
    }
  });

  it('every table has a caption and scoped headers; every section a heading', () => {
    const html = render(state());
    expect((html.match(/<table/g) ?? []).length).toBe((html.match(/<caption>/g) ?? []).length);
    expect(html).not.toMatch(/<th>/);
    for (const m of html.matchAll(/<section[^>]*aria-labelledby="([^"]+)"/g)) expect(html).toContain(`id="${m[1]}"`);
  });

  it('the start page links each gateway and account to its setup', () => {
    const html = renderToStaticMarkup(<ConnectIndexView guides={[stripeItem()]} accounts={[account()]} />);
    expect(html).toContain('href="/admin/gateways/connect/stripe"');
    expect(html).toContain(`href="/admin/gateways/connect/stripe?account=${ID}"`);
    expect(html).toMatch(/<caption>/);
  });
});

describe('copy (13.1b criterion 2)', () => {
  it('every step and note of every guide, every link and key permission, every step, state, code and reason has words', () => {
    const keys: string[] = [];
    for (const g of GATEWAY_SETUP_GUIDES) {
      for (const s of g.providerSteps) keys.push(`admin.gatewaySetup.${g.adapterKey}.steps.${s.id}`);
      for (const l of g.links) keys.push(`admin.gatewaySetup.links.${l.id}`);
      for (const p of g.keyPermissions ?? []) keys.push(`admin.gatewaySetup.keyPermissions.${p}`);
    }
    for (const c of SETUP_NOTE_CODES) keys.push(`admin.gatewaySetup.notes.${c}`);
    for (const id of SETUP_STEP_IDS) keys.push(`admin.gatewaySetup.stepNames.${id}`);
    for (const s of ['done', 'todo', 'waiting', 'blocked', 'not_applicable']) keys.push(`admin.gatewaySetup.stepStates.${s}`);
    for (const c of STEP_CODES) keys.push(`admin.gatewaySetup.stepCodes.${c}`);
    for (const c of LIVE_BLOCKER_CODES) keys.push(`admin.gatewaySetup.live.blockers.${c}`);
    expect(keys.length).toBeGreaterThan(80);
    for (const k of keys) expect(t(k).trim().length, k).toBeGreaterThan(0);
  });

  it('claims no provider approval, partnership or accreditation, and spells "cancelled" the Australian way', () => {
    const leaves = (n: unknown, p = ''): Array<[string, string]> => (typeof n === 'string' ? [[p, n]] : Object.entries(n as object).flatMap(([k, v]) => leaves(v, `${p}.${k}`)));
    const copy = leaves((messageCatalogue() as { admin: { gatewaySetup: unknown } }).admin.gatewaySetup);
    expect(copy.length).toBeGreaterThan(100);
    for (const [k, v] of copy) {
      expect(v, k).not.toMatch(/official|partner|accredit|approved by|certified|guarantee|canceled|canceling/i);
    }
  });
});

describe('the assistant code (13.1b criteria 3 and 5)', () => {
  const dir = join(__dirname, '..', 'components', 'admin', 'gateway-wizard');
  // Code only: comments may name what the code must not do.
  const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const sources = readdirSync(dir).filter((f) => f.endsWith('.tsx')).map((f) => [f, code(join(dir, f))] as const);
  const lib = code(join(__dirname, '..', 'lib', 'gateway-wizard-panel.ts'));

  it('never keeps a secret in the browser: no storage, cookies, logging or secrets in the address', () => {
    for (const [f, src] of [...sources, ['gateway-wizard-panel.ts', lib] as const]) {
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|console\.|defaultValue/);
      expect(src, f).not.toMatch(/searchParams\.set\(|[?&](secret|key|credentials)=/i);
    }
  });

  it('sends no mode but "test", no status but "active", and never the string "live"', () => {
    const all = sources.map(([, s]) => s).join('\n');
    expect([...all.matchAll(/\bmode:\s*([^,}\s]+)/g)].map((m) => m[1])).toEqual(["'test'"]);
    expect([...all.matchAll(/\bstatus:\s*'([^']+)'/g)].map((m) => m[1])).toEqual(['active']);
    expect(all).not.toMatch(/['"`]live['"`]/);
    expect(all).not.toMatch(/\/live|go-live|goLive/i);
  });
});
