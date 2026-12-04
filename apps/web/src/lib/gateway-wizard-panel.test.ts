import { describe, expect, it } from 'vitest';
import { GATEWAY_SETUP_GUIDES, LIVE_BLOCKER_CODES, SETUP_STEP_IDS } from '@mt/shared';
import type { GatewaySetupGuide } from '@mt/shared';
import {
  CONNECTION_TEST_RESULTS, STEP_CODES, accountFromSearch, actionProblemText, isVersionConflict, copyText, credentialProblem, humanOnlyList, liveBlockerTexts, methodRows, noteText, notCreatableText,
  onlyCurrency, providerStepsView, signedEventRows, stepCodeText, stepperView, webhookView, wizardHref,
} from './gateway-wizard-panel';
import type { GuideView, MethodStatusView } from './gateway-wizard-panel';
import { t } from './i18n-admin';

// Task 13.1b: the setup assistant's view model. Failure paths first: unknown codes, refused credentials, missing steps.

const view = (g: GatewaySetupGuide): GuideView => ({ providerSteps: g.providerSteps, links: g.links, notes: g.notes, webhook: g.webhook, sandboxEnv: g.sandboxEnv, keyPermissions: g.keyPermissions ?? [] });
const guide = (key: string) => view(GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === key)!);
const STRIPE_FIELDS = [{ key: 'secretKey', label: 'Secret key (test mode)' }];
// A value shaped like a live key, made at run time (never a real key; keeps secret scanners quiet).
const LIVE_KEY = ['sk', 'live', 'x'.repeat(24)].join('_');

describe('refused credentials (credentialProblem)', () => {
  it.each([
    ['shape refused', { status: 422, body: { code: 'credentials_invalid', fields: ['secretKey'] } }, { secretKey: { message: t('admin.gatewaySetup.errors.field', { field: 'Secret key (test mode)' }), liveLooking: false } }, null],
    ['live-looking key', { status: 422, body: { code: 'credentials_invalid', fields: ['secretKey'], liveLooking: ['secretKey'] } }, { secretKey: { message: t('admin.gatewaySetup.errors.liveLooking', { field: 'Secret key (test mode)' }), liveLooking: true } }, null],
    ['unknown field', { status: 422, body: { code: 'credentials_invalid', fields: ['(unknown)'] } }, {}, t('admin.gatewaySetup.errors.unknownField')],
    ['field key that is a secret', { status: 422, body: { code: 'credentials_invalid', fields: [LIVE_KEY], liveLooking: [LIVE_KEY] } }, {}, t('admin.gatewaySetup.errors.unknownField')],
    ['no fields listed', { status: 422, body: { code: 'credentials_invalid' } }, {}, t('admin.common.error')],
    ['connection test failed', { status: 422, body: { code: 'connection_test_failed', connectionTest: 'provider_auth_failed' } }, {}, t('admin.gatewaySetup.errors.connection_test_failed', { result: t('admin.gateways.test.provider_auth_failed') })],
    ['connection test with a raw provider message', { status: 422, body: { code: 'connection_test_failed', connectionTest: `Invalid API Key provided: ${LIVE_KEY}` } }, {}, t('admin.gatewaySetup.errors.connection_test_failed', { result: t('admin.gateways.test.provider_rejected') })],
    ['rate limited', { status: 429, body: { code: 'rate_limited' } }, {}, t('admin.gatewaySetup.errors.rateLimited')],
    ['no permission', { status: 403, body: { code: 'forbidden' } }, {}, t('admin.common.forbidden')],
    ['authenticator prompt cancelled', { status: 403, body: { code: 'step_up_required' } }, {}, t('admin.gatewaySetup.errors.stepUpCancelled')],
    ['version conflict', { status: 409, body: { code: 'version_conflict' } }, {}, t('admin.common.conflict')],
    ['server error', { status: 500, body: { code: 'internal', message: LIVE_KEY } }, {}, t('admin.common.error')],
  ])('%s', (_name, r, fields, general) => {
    const p = credentialProblem(r, STRIPE_FIELDS);
    expect(p.fields).toEqual(fields);
    expect(p.general).toBe(general);
    expect(JSON.stringify(p)).not.toContain('sk_live');
  });

  it('the webhook secret is a field of its own and is never called live-looking unless the API says so', () => {
    const p = credentialProblem({ status: 422, body: { code: 'credentials_invalid', fields: ['webhookSecret'] } }, [{ key: 'webhookSecret', label: 'Webhook signing secret' }]);
    expect(p.fields.webhookSecret).toEqual({ message: t('admin.gatewaySetup.errors.field', { field: 'Webhook signing secret' }), liveLooking: false });
  });
});

describe('the stepper (stepperView)', () => {
  const all = (state: string) => SETUP_STEP_IDS.map((id) => ({ id, state }));

  it('shows every step in the fixed order, whatever order the API used', () => {
    expect(stepperView([...all('done')].reverse()).map((s) => s.id)).toEqual([...SETUP_STEP_IDS]);
  });

  it.each([
    ['a step the API left out', [], 'credentials_saved', 'blocked'],
    ['an unknown state', [{ id: 'credentials_saved', state: 'finished' }], 'credentials_saved', 'blocked'],
    ['live_eligible said done', [{ id: 'live_eligible', state: 'done' }], 'live_eligible', 'blocked'],
    ['live said done', [{ id: 'live', state: 'done' }], 'live', 'blocked'],
    ['live said not needed', [{ id: 'live', state: 'not_applicable' }], 'live', 'blocked'],
  ])('%s reads as blocked, never as done', (_n, steps, id, state) => {
    const s = stepperView(steps).find((x) => x.id === id)!;
    expect(s.state).toBe(state);
    expect(s.stateText).toBe(t('admin.gatewaySetup.stepStates.blocked'));
  });

  it.each(['done', 'todo', 'waiting', 'blocked', 'not_applicable'])('state %s has its words, not the code', (state) => {
    const s = stepperView([{ id: 'connection_tested', state }]).find((x) => x.id === 'connection_tested')!;
    expect(s.stateText).toBe(t(`admin.gatewaySetup.stepStates.${state}`));
    expect(s.stateText).not.toContain('_');
  });

  it('marks exactly one step as current: the first one still open', () => {
    const steps = [
      { id: 'credentials_saved', state: 'done' }, { id: 'connection_tested', state: 'done' },
      { id: 'signed_event_received', state: 'not_applicable' }, { id: 'active_test_mode', state: 'todo', code: 'staff' },
      { id: 'sandbox_evidence', state: 'todo', code: 'run_test_sandbox' }, { id: 'adapter_verified', state: 'todo' },
      { id: 'live_eligible', state: 'blocked', code: 'live_mode_not_built' }, { id: 'live', state: 'blocked', code: 'live_mode_not_built' },
    ];
    const v = stepperView(steps);
    expect(v.filter((s) => s.current).map((s) => s.id)).toEqual(['active_test_mode']);
    expect(v.find((s) => s.id === 'active_test_mode')!.detail).toBe(t('admin.gatewaySetup.stepCodes.staff'));
  });

  it('every step code and connection test result has words; an unknown code is generic and never echoed', () => {
    for (const c of STEP_CODES) expect(stepCodeText(c)).toBe(t(`admin.gatewaySetup.stepCodes.${c}`));
    for (const c of CONNECTION_TEST_RESULTS) expect(stepCodeText(c)).toBe(t(`admin.gateways.test.${c}`));
    expect(stepCodeText(undefined)).toBeNull();
    expect(stepCodeText(`provider said ${LIVE_KEY}`)).toBe(t('admin.gatewaySetup.stepCodes.unknown'));
  });
});

describe('why not live (liveBlockerTexts)', () => {
  it('each reason has words, in the fixed order', () => {
    expect(liveBlockerTexts([...LIVE_BLOCKER_CODES].reverse())).toEqual(LIVE_BLOCKER_CODES.map((c) => t(`admin.gatewaySetup.live.blockers.${c}`)));
  });
  it('an empty list still says real-money mode is not built: the panel never implies an account could go live', () => {
    expect(liveBlockerTexts([])).toEqual([t('admin.gatewaySetup.live.blockers.live_mode_not_built')]);
  });
  it('an unknown reason is generic and never echoed', () => {
    expect(liveBlockerTexts(['live_mode_not_built', 'zzz_new'])).toEqual([t('admin.gatewaySetup.live.blockers.live_mode_not_built'), t('admin.gatewaySetup.live.blockers.unknown')]);
  });
});

describe('the guide (providerStepsView and friends)', () => {
  it.each(GATEWAY_SETUP_GUIDES.map((g) => [g.adapterKey]))('%s: every step has words; a step without a documented link never shows one', (key) => {
    const g = guide(key);
    const steps = providerStepsView(key, g, [{ key: 'secretKey', label: 'S' }, { key: 'clientId', label: 'C' }, { key: 'clientSecret', label: 'CS' }, { key: 'publishableKey', label: 'P' }, { key: 'apiKey', label: 'A' }, { key: 'apiPassword', label: 'AP' }, { key: 'publicApiKey', label: 'PA' }]);
    expect(steps).toHaveLength(g.providerSteps.length);
    for (const [i, s] of steps.entries()) {
      const raw = g.providerSteps[i]!;
      expect(s.text).toBe(t(`admin.gatewaySetup.${key}.steps.${raw.id}`));
      if (raw.notes?.includes('link_not_yet_documented')) expect(s.links).toEqual([]);
      for (const l of s.links) expect(g.links.some((x) => x.url === l.url && l.url.startsWith('https://'))).toBe(true);
      expect(s.copies).toHaveLength(raw.copies?.length ?? 0);
    }
  });

  it('drops a link that is not https or not in the guide, and any link on a step marked link_not_yet_documented', () => {
    const g: GuideView = {
      providerSteps: [{ id: 'openAccount', linkIds: ['testing', 'evil', 'missing'] }, { id: 'copyTestSecretKey', linkIds: ['testing'], notes: ['link_not_yet_documented'] }],
      links: [{ id: 'testing', url: 'https://docs.stripe.com/testing' }, { id: 'evil', url: 'javascript:alert(1)' }],
      notes: [], webhook: { kind: 'none' }, sandboxEnv: [], keyPermissions: [],
    };
    const [a, b] = providerStepsView('stripe', g, STRIPE_FIELDS);
    expect(a!.links.map((l) => l.url)).toEqual(['https://docs.stripe.com/testing']);
    expect(b!.links).toEqual([]);
    expect(b!.notes).toEqual([t('admin.gatewaySetup.notes.link_not_yet_documented')]);
  });

  it('says what to copy where, by field label, and ignores a field the adapter does not have', () => {
    expect(copyText('field:secretKey', STRIPE_FIELDS)).toBe(t('admin.gatewaySetup.guide.copyField', { field: 'Secret key (test mode)' }));
    expect(copyText('field:nope', STRIPE_FIELDS)).toBeNull();
    expect(copyText('webhookUrl', [])).toBe(t('admin.gatewaySetup.guide.copyWebhookUrl'));
    expect(copyText('webhookSecret', [])).toBe(t('admin.gatewaySetup.guide.copyWebhookSecret'));
    expect(noteText('not_a_note')).toBeNull();
  });

  it.each([
    ['stripe', true], ['stripe_bnpl', true], ['paypal', true], ['pin_payments', true], ['eway', true], ['airwallex', true], ['simulator', false], ['manual', false],
  ])('%s: the human-only list names account, terms and identity at the provider: %s', (key, provider) => {
    const list = humanOnlyList(guide(key));
    if (provider) expect(list).toEqual(['createAccount', 'acceptTerms', 'identity', 'steps'].map((k) => t(`admin.gatewaySetup.humanOnly.${k}`)));
    else expect(list).toEqual([t('admin.gatewaySetup.humanOnly.noProvider')]);
  });

  it('webhook events: disputes included with their note; Pin takes any signed event; eWAY has none; the simulator makes its own', () => {
    for (const key of ['stripe', 'stripe_bnpl']) {
      const w = webhookView(guide(key));
      expect(w.kind === 'entered' && w.events.includes('charge.dispute.*') && w.disputesNote).toBeTruthy();
    }
    const p = webhookView(guide('paypal'));
    expect(p.kind === 'entered' && p.events.includes('CUSTOMER.DISPUTE.CREATED') && p.events.includes('PAYMENT.CAPTURE.REVERSED')).toBe(true);
    const a = webhookView(guide('airwallex'));
    expect(a.kind === 'entered' && a.disputesNote).toBe(t('admin.gatewaySetup.notes.dispute_events_required'));
    const pin = webhookView(guide('pin_payments'));
    expect(pin.kind === 'entered' && pin.anySigned).toBe(true);
    expect(webhookView(guide('eway'))).toEqual({ kind: 'none', text: t('admin.gatewaySetup.webhook.none') });
    expect(webhookView(guide('simulator'))).toEqual({ kind: 'generated', text: t('admin.gatewaySetup.webhook.generated') });
    expect(webhookView(null).kind).toBe('none');
  });
});

describe('payment methods (methodRows)', () => {
  const row = (m: Partial<MethodStatusView> & { method: string }): MethodStatusView => ({ declared: true, notes: [], enabledAtProvider: 'unknown', ...m });

  it.each([
    ['Stripe card', row({ method: 'card', routingRule: 'enabled', notes: ['enabled_at_provider_unknown'] }), { name: 'Card', offered: 'declared', routing: 'enabled', atProvider: 'unknown' }],
    ['Apple Pay under Stripe card', row({ method: 'apple_pay', routingRule: 'disabled', notes: ['wallets_offered_by_checkout_card', 'enabled_at_provider_unknown'] }), { name: 'Apple Pay', offered: 'declared', routing: 'disabled', atProvider: 'unknown' }],
    ['Stripe Link', row({ method: 'link', declared: false, status: 'not_offered', notes: ['link_not_offered_needs_code_task', 'enabled_at_provider_unknown'] }), { name: 'Stripe Link', offered: 'not_offered', routing: null, atProvider: 'unknown' }],
    ['Pin Google Pay', row({ method: 'google_pay', declared: false, status: 'not_available', notes: ['wallets_not_available_through_adapter'] }), { name: 'Google Pay', offered: 'not_available', routing: null, atProvider: 'unknown' }],
    ['manual PayID', row({ method: 'payid_transfer', routingRule: 'none', manualSwitch: 'not_configured', enabledAtProvider: 'not_applicable' }), { name: t('admin.gateways.method.payid_transfer'), offered: 'declared', routing: 'none', atProvider: 'not_applicable' }],
  ])('%s', (_n, m, want) => {
    const [r] = methodRows([m], 'AUD');
    expect(r!.name).toBe(want.name);
    expect(r!.offered).toBe(t(`admin.gatewaySetup.methods.${want.offered}`));
    expect(r!.routing).toBe(want.routing ? t(`admin.gatewaySetup.methods.routingState.${want.routing}`) : null);
    expect(r!.atProvider).toBe(t(`admin.gatewaySetup.methods.providerState.${want.atProvider}`));
    // "Enabled at the provider" is its own column, so its note is not repeated among the notes.
    expect(r!.notes).toEqual(m.notes.filter((n) => n !== 'enabled_at_provider_unknown').map((n) => t(`admin.gatewaySetup.notes.${n}`)));
  });

  it('enabled at the provider always reads "we cannot check this"', () => {
    expect(methodRows([row({ method: 'card' })], 'AUD')[0]!.atProvider).toBe('We cannot check this');
  });

  it('pay-later limits are the API strings formatted, never added up, and always marked unverified', () => {
    const bnpl = row({ method: 'bnpl', notes: ['bnpl_limits_unverified'], subMethods: [{ type: 'afterpay_clearpay', minMinor: '100', maxMinor: '400000', verified: false }, { type: 'zip', minMinor: '100', maxMinor: '500000', verified: false }] });
    expect(methodRows([bnpl], 'AUD')[0]!.subMethods).toEqual(['Afterpay: A$1.00 to A$4,000.00 (unverified)', 'Zip: A$1.00 to A$5,000.00 (unverified)']);
    expect(methodRows([bnpl], null)[0]!.subMethods[0]).toBe('Afterpay: 100 to 400000 in minor units (unverified)');
    expect(onlyCurrency(['AUD'])).toBe('AUD');
    expect(onlyCurrency(['AUD', 'NZD'])).toBeNull();
    expect(onlyCurrency(undefined)).toBeNull();
  });

  it('a method or note our code does not know is never shown as a raw note code', () => {
    const [r] = methodRows([row({ method: 'card', notes: ['made_up_note'] })], 'AUD');
    expect(r!.notes).toEqual([]);
  });

  it('an unknown method or pay-later provider reads as a translated fallback, never the raw code', () => {
    const [r] = methodRows([row({ method: 'crypto_wallet_x', subMethods: [{ type: 'new_bnpl_x', minMinor: '100', maxMinor: '200', verified: false }] })], 'AUD');
    expect(r!.name).toBe(t('admin.gatewaySetup.methods.unknownMethod'));
    expect(r!.subMethods[0]).toBe(t('admin.gatewaySetup.methods.subLimits', { type: t('admin.gatewaySetup.methods.unknownSubType'), min: 'A$1.00', max: 'A$2.00' }));
    // `method` stays the key of the row (data attribute); none of the words shown carry the raw codes.
    const { method: _key, ...shown } = r!;
    expect(JSON.stringify(shown)).not.toMatch(/crypto_wallet_x|new_bnpl_x/);
  });
});

describe('refused actions (actionProblemText): only a version conflict means someone else changed the account', () => {
  it.each([
    [409, 'connection_test_required', t('admin.gatewaySetup.errors.action.connection_test_required')],
    [409, 'status_transition_not_allowed', t('admin.gatewaySetup.errors.action.status_transition_not_allowed')],
    [409, 'live_mode_not_available', t('admin.gatewaySetup.errors.action.live_mode_not_available')],
    [409, 'adapter_unavailable', t('admin.gatewaySetup.errors.action.adapter_unavailable')],
    [409, 'account_mode_not_for_environment', t('admin.gatewaySetup.errors.action.account_mode_not_for_environment')],
    [409, 'test_adapter_blocked_in_environment', t('admin.gatewaySetup.errors.action.test_adapter_blocked_in_environment')],
    [422, 'adapter_unknown', t('admin.gatewaySetup.errors.action.adapter_unknown')],
    [403, 'step_up_required', t('admin.gatewaySetup.errors.stepUpCancelled')],
    [403, 'forbidden', t('admin.common.forbidden')],
    [429, 'rate_limited', t('admin.gatewaySetup.errors.rateLimited')],
    [409, 'something_new', t('admin.common.conflict')],
    [500, LIVE_KEY, t('admin.common.error')],
  ])('%i %s', (status, code, want) => {
    const r = { status, body: { code } };
    expect(actionProblemText(r)).toBe(want);
    expect(actionProblemText(r)).not.toBe(t('admin.gatewaySetup.account.reloaded'));
    expect(isVersionConflict(r)).toBe(false);
  });

  it('version_conflict, and only that, reloads', () => {
    expect(isVersionConflict({ status: 409, body: { code: 'version_conflict' } })).toBe(true);
    expect(isVersionConflict({ status: 409, body: { code: 'coverage_loss_unconfirmed' } })).toBe(false);
    expect(isVersionConflict({ status: 422, body: { code: 'version_conflict' } })).toBe(false);
  });
});

describe('small helpers', () => {
  it('signed events read as seen or not in words', () => {
    const rows = signedEventRows({ state: 'done', required: [{ event: 'refund.*', seenAt: '2026-12-04T01:00:00.000Z' }, { event: 'charge.dispute.*', seenAt: null }], lastEventAt: null, lastBadSignatureAt: null }, () => 'then');
    expect(rows).toEqual([{ event: 'refund.*', seen: true, text: t('admin.gatewaySetup.signed.seenAt', { at: 'then' }) }, { event: 'charge.dispute.*', seen: false, text: t('admin.gatewaySetup.signed.notSeen') }]);
    expect(signedEventRows(null, String)).toEqual([]);
  });

  it('production says plainly that no accounts are added; other reasons are named; unknown ones are generic', () => {
    expect(notCreatableText('account_mode_not_for_environment')).toBe(t('admin.gatewaySetup.production'));
    expect(notCreatableText('live_mode_not_available')).toContain(t('admin.gateways.catalogue.reason.live_mode_not_available'));
    expect(notCreatableText(LIVE_KEY)).not.toContain('sk_live');
  });

  it('the account in the address is an id only: anything but a UUID is ignored', () => {
    expect(accountFromSearch('?account=0F8FAD5B-D9CB-469F-A165-70867728950E')).toBe('0f8fad5b-d9cb-469f-a165-70867728950e');
    expect(accountFromSearch(`?account=${LIVE_KEY}`)).toBeNull();
    expect(accountFromSearch('?account=../../x')).toBeNull();
    expect(wizardHref('stripe_bnpl', 'abc')).toBe('/admin/gateways/connect/stripe_bnpl?account=abc');
    expect(wizardHref('a b')).toBe('/admin/gateways/connect/a%20b');
  });
});
