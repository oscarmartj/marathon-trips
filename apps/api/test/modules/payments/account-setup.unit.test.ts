// The gateway setup wizard's rules and data (task 13.1a, plan docs/plans/13.1-gateway-connect-wizard.md, sections 2 to
// 6), without a database. Table-driven; failure paths first: links that are not documented, notes without a source,
// live keys, and every way an account could look closer to live mode than it is.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ENVS, GATEWAY_SETUP_GUIDES, LIVE_BLOCKER_CODES, PAYMENT_METHODS, SETUP_NOTE_CODES, SETUP_NOTE_SOURCES, SETUP_STEP_IDS, gatewaySetupGuide, setupEventMatches } from '@mt/shared';
import type { AppEnv, GatewaySetupGuide } from '@mt/shared';
import { adapterOptions, createAdapters } from '../../../src/modules/payments/adapters';
import { ManualProvider } from '../../../src/modules/payments/adapters/manual/manual';
import { PLANNED_ADAPTERS } from '../../../src/modules/payments/adapters/planned';
import { REQUIRED_EVENT_TYPES, REVIEW_EVENT_TYPES, parsePayPalEvent } from '../../../src/modules/payments/adapters/paypal/mapping';
import { STRIPE_DISPUTE_EVENTS, STRIPE_WEBHOOK_EVENTS } from '../../../src/modules/payments/adapters/stripe/mapping';
import { BNPL_METHODS } from '../../../src/modules/payments/adapters/stripe/bnpl';
import { stripeManifest } from '../../../src/modules/payments/adapters/stripe/stripe';
import { checkCredentials } from '../../../src/modules/payments/core/account-rules';
import {
  adapterCannotBeVerified, connectionTestedStep, liveBlockers, liveLookingFields, liveLookingPrefixes, methodStatuses, setupSteps, signedEventView,
} from '../../../src/modules/payments/core/account-setup';
import type { SetupFacts } from '../../../src/modules/payments/core/account-setup';
import { CONNECTION_TEST_CODES } from '../../../src/modules/payments/core/gateway';
import type { AdapterManifest } from '../../../src/modules/payments/core/provider';

const ROOT = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
// The registry of the payments module: createAdapters plus the manual adapter (payments.module.ts).
const manifests = [...createAdapters(adapterOptions('test', 'http://localhost:3000')), new ManualProvider()].map((a) => a.manifest);
const byKey = (k: string) => manifests.find((m) => m.key === k)!;
const stripe = stripeManifest();
const verifiedStripe: AdapterManifest = { ...stripe, key: 'real', status: 'verified', evidence: 'docs/done/x.md' };
const DOCUMENTED = read('docs/research/payment-providers.md') + read('docs/adding-a-payment-adapter.md');

describe('setup guides are data the repository already documents (plan 13.1, section 2)', () => {
  it('every_registered_adapter_has_a_setup_guide, one each, and none for a planned or unknown adapter', () => {
    expect(GATEWAY_SETUP_GUIDES.map((g) => g.adapterKey).sort()).toEqual(manifests.map((m) => m.key).sort());
    for (const p of PLANNED_ADAPTERS) expect(gatewaySetupGuide(p.key)).toBeUndefined();
    expect(gatewaySetupGuide('no_such_adapter')).toBeUndefined();
  });

  it('setup_guide_links_are_documented: https only, each URL written in the research or the adapter guide, ids unique and used', () => {
    const wrong: string[] = [];
    for (const g of GATEWAY_SETUP_GUIDES) {
      const ids = g.links.map((l) => l.id);
      if (new Set(ids).size !== ids.length) wrong.push(`${g.adapterKey}: duplicate link id`);
      for (const l of g.links) {
        if (!/^https:\/\/[a-z0-9.-]+\//.test(l.url)) wrong.push(`${g.adapterKey}: ${l.url} is not https`);
        if (!DOCUMENTED.includes(l.url)) wrong.push(`${g.adapterKey}: ${l.url} is not documented`);
      }
      for (const s of g.providerSteps) for (const id of s.linkIds ?? []) if (!ids.includes(id)) wrong.push(`${g.adapterKey}.${s.id}: unknown link ${id}`);
      // A step that says its link is not documented yet carries no link (phase 13, 13.1a criterion 2).
      for (const s of g.providerSteps) if (s.notes?.includes('link_not_yet_documented') && (s.linkIds ?? []).length > 0) wrong.push(`${g.adapterKey}.${s.id}: link and link_not_yet_documented`);
    }
    // Only in plan 9.2, not in the research: never linked (review I1).
    expect(JSON.stringify(GATEWAY_SETUP_GUIDES)).not.toContain('www.sandbox.airwallex.com/app');
    expect(wrong).toEqual([]);
  });

  it('every_note_code_cites_its_source: a file of the repository holding the literal fragment; every used code is known', () => {
    const wrong: string[] = [];
    for (const code of SETUP_NOTE_CODES) {
      const sources = SETUP_NOTE_SOURCES[code];
      if (!sources || sources.length === 0) wrong.push(`${code}: no source`);
      for (const s of sources ?? []) {
        if (!existsSync(join(ROOT, s.file))) wrong.push(`${code}: ${s.file} missing`);
        else if (!read(s.file).includes(s.fragment)) wrong.push(`${code}: fragment not in ${s.file}`);
      }
    }
    const used = GATEWAY_SETUP_GUIDES.flatMap((g) => [...g.notes, ...g.providerSteps.flatMap((s) => s.notes ?? []), ...g.methods.flatMap((m) => m.notes)]);
    for (const u of used) if (!(SETUP_NOTE_CODES as readonly string[]).includes(u)) wrong.push(`unknown note ${u}`);
    expect(wrong).toEqual([]);
  });

  it('setup_guide_events_match_adapters: both Stripe guides cover every event the adapter reads, disputes included; PayPal too (review B1)', () => {
    const events = (k: string) => { const w = gatewaySetupGuide(k)!.webhook; return w.kind === 'entered' ? [...w.events] : []; };
    // Disputes are part of what the Stripe adapters read (task 4.5): without them a chargeback never arrives.
    expect(STRIPE_DISPUTE_EVENTS.length).toBeGreaterThan(0);
    for (const d of STRIPE_DISPUTE_EVENTS) expect(STRIPE_WEBHOOK_EVENTS).toContain(d);
    for (const k of ['stripe', 'stripe_bnpl']) {
      const guide = events(k);
      // Every event the adapter reads is asked for, and the guide asks for nothing the adapter does not read.
      for (const e of STRIPE_WEBHOOK_EVENTS) expect([k, e, guide.some((p) => setupEventMatches(p, e))]).toEqual([k, e, true]);
      for (const p of guide) expect([k, p, STRIPE_WEBHOOK_EVENTS.some((e) => setupEventMatches(p, e))]).toEqual([k, p, true]);
      for (const d of STRIPE_DISPUTE_EVENTS) expect([k, d, guide.some((p) => setupEventMatches(p, d))]).toEqual([k, d, true]);
    }
    // PayPal: what the connection test checks plus the reversal and dispute events the adapter turns into review tasks.
    expect(events('paypal').sort()).toEqual([...REQUIRED_EVENT_TYPES, ...REVIEW_EVENT_TYPES].sort());
    for (const type of REVIEW_EVENT_TYPES) {
      const body = { id: 'WH-1', event_type: type, create_time: '2026-12-04T00:00:00Z', resource: {} };
      expect([type, parsePayPalEvent(body, 'https://api-m.sandbox.paypal.com')?.review]).toEqual([type, type.includes('DISPUTE') ? 'dispute' : 'reversal']);
    }
    // Airwallex's dispute, chargeback and reversal events have no fixed names: the subscription step asks for all of them.
    const subscription = gatewaySetupGuide('airwallex')!.providerSteps.find((s) => s.id === 'createWebhookSubscription')!;
    expect(subscription.notes).toContain('dispute_events_required');
    for (const k of ['stripe', 'stripe_bnpl', 'paypal', 'airwallex']) expect([k, gatewaySetupGuide(k)!.notes.includes('dispute_events_required')]).toEqual([k, true]);
    // The webhook kind follows the manifest: entered secret, generated secret, or no events at all (eWAY).
    for (const m of manifests) {
      const w = gatewaySetupGuide(m.key)!.webhook.kind;
      const expected = m.capabilities.gatewayEvents === 'none' ? 'none' : m.account.webhookSecret.source;
      expect([m.key, w]).toEqual([m.key, expected]);
    }
  });

  it('copies name real fields, and the webhook URL or secret only where the adapter has them', () => {
    const wrong: string[] = [];
    for (const g of GATEWAY_SETUP_GUIDES) {
      const m = byKey(g.adapterKey);
      for (const s of g.providerSteps) for (const c of s.copies ?? []) {
        if (c.startsWith('field:') && !m.account.fields.some((f) => `field:${f.key}` === c)) wrong.push(`${g.adapterKey}.${s.id}: ${c}`);
        if (c === 'webhookSecret' && m.account.webhookSecret.source !== 'entered') wrong.push(`${g.adapterKey}.${s.id}: no entered secret`);
        if (c === 'webhookUrl' && g.webhook.kind === 'none') wrong.push(`${g.adapterKey}.${s.id}: no webhook`);
      }
      // Every typed field is copied somewhere, so the person is never left to guess.
      for (const f of m.account.fields) if (!g.providerSteps.some((s) => s.copies?.includes(`field:${f.key}`))) wrong.push(`${g.adapterKey}: ${f.key} never copied`);
      const ids = g.providerSteps.map((s) => s.id);
      if (new Set(ids).size !== ids.length) wrong.push(`${g.adapterKey}: duplicate step id`);
      for (const id of ids) if (!/^[a-z][A-Za-z0-9]{1,40}$/.test(id)) wrong.push(`${g.adapterKey}: step id ${id}`);
    }
    expect(wrong).toEqual([]);
  });

  it('sandbox variables are the documented ones; adapters without a sandbox subject have none', () => {
    for (const g of GATEWAY_SETUP_GUIDES) for (const v of g.sandboxEnv) expect([g.adapterKey, v, DOCUMENTED.includes(v)]).toEqual([g.adapterKey, v, true]);
    expect(gatewaySetupGuide('simulator')!.sandboxEnv).toEqual([]);
    expect(gatewaySetupGuide('manual')!.sandboxEnv).toEqual([]);
  });

  it('method rows: declared rows are exactly the manifest methods; others say why they are not offered (review B3)', () => {
    for (const g of GATEWAY_SETUP_GUIDES) {
      const m = byKey(g.adapterKey);
      const declared = g.methods.filter((r) => r.status === undefined).map((r) => r.method).sort();
      expect([g.adapterKey, declared]).toEqual([g.adapterKey, [...m.methods].sort()]);
      for (const r of g.methods.filter((x) => x.status !== undefined)) {
        expect((m.methods as readonly string[]).includes(r.method)).toBe(false);
        expect(r.notes.length).toBeGreaterThan(0);
      }
    }
    // Link is not one of our methods and Stripe's session sends only `card` (stripe.ts): not offered.
    expect((PAYMENT_METHODS as readonly string[]).includes('link')).toBe(false);
    expect(gatewaySetupGuide('stripe')!.methods.find((r) => r.method === 'link')).toEqual({ method: 'link', status: 'not_offered', notes: ['link_not_offered_needs_code_task'] });
    for (const k of ['pin_payments', 'eway']) for (const w of ['apple_pay', 'google_pay']) expect(gatewaySetupGuide(k)!.methods.find((r) => r.method === w)?.status).toBe('not_available');
    // No Apple Pay domain step: the repository does not document one.
    expect(JSON.stringify(gatewaySetupGuide('stripe'))).not.toMatch(/domain/i);
  });
});

describe('live-looking keys (plan 13.1, section 4; review I4)', () => {
  it('live_looking_prefixes_come_from_samples: only from each field\'s rejected samples, pk_live_ included', () => {
    expect(liveLookingPrefixes(stripe.account.fields[0]!)).toEqual(['pk_live_', 'rk_live_', 'sk_live_']);
    expect(liveLookingPrefixes(byKey('stripe_bnpl').account.fields[0]!)).toEqual(['pk_live_', 'rk_live_', 'sk_live_']);
    for (const m of manifests) for (const f of m.account.fields) for (const p of liveLookingPrefixes(f)) {
      expect(f.samples.rejected.some((s) => s.startsWith(p))).toBe(true);
    }
  });

  it('reports field keys only, only for refused fields, never the webhook secret', () => {
    const setup = stripe.account;
    const live = `sk_live_${'a'.repeat(24)}`;
    const checked = checkCredentials(setup, { secretKey: live }, { partial: false });
    expect(checked.ok).toBe(false);
    const fields = liveLookingFields(setup, { secretKey: live }, checked.ok ? [] : checked.fields);
    expect(fields).toEqual(['secretKey']);
    expect(JSON.stringify(fields)).not.toContain('sk_live');
    expect(liveLookingFields(setup, { secretKey: `rk_live_${'b'.repeat(24)}` }, ['secretKey'])).toEqual(['secretKey']);
    expect(liveLookingFields(setup, { secretKey: `pk_live_${'b'.repeat(24)}` }, ['secretKey'])).toEqual(['secretKey']);
    expect(liveLookingFields(setup, { secretKey: `pk_test_${'b'.repeat(24)}` }, ['secretKey'])).toEqual([]);
    // A field that passed is never reported; a webhook secret is not a credential field.
    expect(liveLookingFields(setup, { secretKey: live }, [])).toEqual([]);
    expect(liveLookingFields(setup, { webhookSecret: live }, ['webhookSecret'])).toEqual([]);
    for (const input of [null, 'sk_live_x', [live], { secretKey: 42 }]) expect(liveLookingFields(setup, input, ['secretKey'])).toEqual([]);
  });
});

describe('live_blockers_table (plan 13.1, section 6; review I3)', () => {
  const ALWAYS = ['live_mode_not_built', 'gateway_identity_not_bound', 'provider_approval_not_recorded'];
  const cases: Array<[string, AdapterManifest | undefined]> = [
    ['stripe', stripe], ['verified', verifiedStripe], ['simulator', byKey('simulator')], ['eway', byKey('eway')], ['manual', byKey('manual')], ['missing', undefined],
  ];
  it('every environment × adapter is blocked, and never fewer than the three permanent reasons', () => {
    for (const env of APP_ENVS as readonly AppEnv[]) for (const [name, m] of cases) {
      const b = liveBlockers(m, env);
      expect([name, env, b.length > 0]).toEqual([name, env, true]);
      for (const a of ALWAYS) expect(b).toContain(a);
      expect(b.includes('environment_not_production')).toBe(env !== 'production');
      expect(b.includes('adapter_not_verified')).toBe(name !== 'verified');
      expect(b.includes('adapter_test_only')).toBe(name === 'simulator' || name === 'missing');
      expect(b.includes('adapter_cannot_be_verified')).toBe(name === 'eway');
      for (const x of b) expect(LIVE_BLOCKER_CODES).toContain(x);
    }
    // Even a verified adapter in production stays blocked while the CHECK exists.
    expect(liveBlockers(verifiedStripe, 'production')).toEqual(['live_mode_not_built', 'gateway_identity_not_bound', 'provider_approval_not_recorded']);
    expect(adapterCannotBeVerified(byKey('eway'))).toBe(true);
    expect(adapterCannotBeVerified(stripe)).toBe(false);
  });
});

describe('signed events (plan 13.1, section 5.2; review I2)', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 0, 0, s));
  const EVENTS = ['checkout.session.completed', 'refund.*'];
  it('signed_event_view_table: in order (b) per event, (c) bad signature, (d) state', () => {
    const cases: Array<[string, Parameters<typeof signedEventView>[1], string, string | undefined]> = [
      ['nothing yet', { seen: [], lastBadSignatureAt: null }, 'waiting', 'no_signed_event_yet'],
      ['only a bad signature (an old-secret retry)', { seen: [], lastBadSignatureAt: at(5) }, 'blocked', 'bad_signature_since_change'],
      ['one event', { seen: [{ type: 'checkout.session.completed', at: at(10) }], lastBadSignatureAt: null }, 'done', undefined],
      ['bad signature before the last event', { seen: [{ type: 'refund.updated', at: at(10) }], lastBadSignatureAt: at(5) }, 'done', undefined],
      ['bad signature after the last event', { seen: [{ type: 'refund.updated', at: at(10) }], lastBadSignatureAt: at(11) }, 'blocked', 'bad_signature_after_last_event'],
      ['an event the guide does not list still counts', { seen: [{ type: 'customer.created', at: at(3) }], lastBadSignatureAt: null }, 'done', undefined],
    ];
    for (const [name, facts, state, code] of cases) {
      const v = signedEventView(EVENTS, facts);
      expect([name, v.state, v.code]).toEqual([name, state, code]);
    }
    const v = signedEventView(EVENTS, { seen: [{ type: 'refund.created', at: at(2) }, { type: 'refund.updated', at: at(7) }], lastBadSignatureAt: null });
    expect(v.required).toEqual([{ event: 'checkout.session.completed', seenAt: null }, { event: 'refund.*', seenAt: at(7) }]);
    expect(v.lastEventAt).toEqual(at(7));
  });
});

describe('setup steps (plan 13.1, section 6)', () => {
  const base = (over: Partial<SetupFacts['account']> = {}, m: AdapterManifest | undefined = stripe, guide: GatewaySetupGuide | undefined = gatewaySetupGuide('stripe')): SetupFacts => ({
    manifest: m, guide, env: 'test', signedEvents: null,
    account: { status: 'paused', pauseReasonCode: 'staff', lastConnectionTestResult: 'ok', connectionTestCurrent: true, webhookSecretSet: true, ...over },
  });
  const state = (f: SetupFacts) => Object.fromEntries(setupSteps(f).map((s) => [s.id, s.code ? `${s.state}:${s.code}` : s.state]));

  it('connection_test_code_step_table: every closed code has one state, never done unless ok and current', () => {
    for (const code of CONNECTION_TEST_CODES) {
      const s = connectionTestedStep(code, true);
      if (code === 'ok') expect(s).toEqual({ state: 'done' });
      else if (code === 'webhook_secret_missing') expect(s).toEqual({ state: 'waiting', code });
      else expect(s).toEqual({ state: 'blocked', code });
      expect(connectionTestedStep(code, false).state).not.toBe('done');
    }
    expect(connectionTestedStep(null, false)).toEqual({ state: 'todo', code: 'not_tested' });
    expect(connectionTestedStep('ok', false)).toEqual({ state: 'todo', code: 'test_not_current' });
  });

  it('setup_progress_table: adapter × status × secret × events; live_eligible and live always blocked', () => {
    expect(setupSteps(base()).map((s) => s.id)).toEqual([...SETUP_STEP_IDS]);
    expect(state(base({ webhookSecretSet: false, lastConnectionTestResult: 'webhook_secret_missing' }))).toEqual({
      credentials_saved: 'done', connection_tested: 'waiting:webhook_secret_missing', signed_event_received: 'todo:webhook_secret_missing',
      active_test_mode: 'todo:staff', offered_to_customers: 'blocked:activate_first', test_payment_succeeded: 'blocked:offer_first',
      sandbox_evidence: 'todo:run_test_sandbox', adapter_verified: 'todo:reviewed_pr_with_sandbox_evidence',
      live_eligible: 'blocked:live_mode_not_built', live: 'blocked:live_mode_not_built',
    });
    const withEvents = { ...base({ status: 'active' }), signedEvents: signedEventView([], { seen: [{ type: 'x', at: new Date() }], lastBadSignatureAt: null }) };
    expect(state(withEvents)).toMatchObject({ connection_tested: 'done', signed_event_received: 'done', active_test_mode: 'done' });
    expect(state(base({}))).toMatchObject({ signed_event_received: 'waiting:no_signed_event_yet' });
    expect(state(base({ status: 'retired' }))).toMatchObject({ active_test_mode: 'blocked:retired' });
    expect(state(base({ pauseReasonCode: 'boot_adapter_missing' }))).toMatchObject({ active_test_mode: 'todo:boot_adapter_missing' });
    expect(state(base({}, byKey('eway'), gatewaySetupGuide('eway')))).toMatchObject({ signed_event_received: 'not_applicable', adapter_verified: 'blocked:adapter_cannot_be_verified' });
    expect(state(base({}, byKey('manual'), gatewaySetupGuide('manual')))).toMatchObject({ credentials_saved: 'not_applicable', signed_event_received: 'not_applicable' });
    expect(state(base({}, byKey('simulator'), gatewaySetupGuide('simulator')))).toMatchObject({ credentials_saved: 'not_applicable', sandbox_evidence: 'blocked:adapter_test_only', adapter_verified: 'blocked:adapter_test_only' });
    // A verified adapter with its evidence, active, in production: still never eligible for live.
    const best = { ...base({ status: 'active' }, verifiedStripe, gatewaySetupGuide('stripe')), env: 'production' as const, signedEvents: signedEventView([], { seen: [{ type: 'x', at: new Date() }], lastBadSignatureAt: null }) };
    expect(state(best)).toMatchObject({ sandbox_evidence: 'done', adapter_verified: 'done', live_eligible: 'blocked:live_mode_not_built', live: 'blocked:live_mode_not_built' });
  });
});

describe('task 20.2: activate, offer, then a test payment (plan 20.2, sections 3 and 4)', () => {
  const facts = (status: SetupFacts['account']['status'], offer: SetupFacts['offer'], testPayment?: SetupFacts['testPayment'], m: AdapterManifest | undefined = stripe): SetupFacts => ({
    manifest: m, guide: m ? gatewaySetupGuide(m.key) : undefined, env: 'test', signedEvents: null, offer, testPayment,
    account: { status, pauseReasonCode: status === 'paused' ? 'staff' : null, lastConnectionTestResult: 'ok', connectionTestCurrent: true, webhookSecretSet: true },
  });
  const two = (f: SetupFacts) => {
    const all = Object.fromEntries(setupSteps(f).map((s) => [s.id, s.code ? `${s.state}:${s.code}` : s.state]));
    return [all.offered_to_customers, all.test_payment_succeeded];
  };
  const none = { offered: false, hasRules: false, hasEnabledRule: false };
  const on = { offered: false, hasRules: true, hasEnabledRule: true };
  const off = { offered: false, hasRules: true, hasEnabledRule: false };
  const offered = { offered: true, hasRules: true, hasEnabledRule: true };

  it('offer_and_test_payment_table: each point of the order has one state and one code', () => {
    const rows: Array<[SetupFacts, string[]]> = [
      // Paused with no rule (a gateway made in the panel since 20.2): activate first, nothing to pay with yet.
      [facts('paused', none), ['blocked:activate_first', 'blocked:offer_first']],
      // Paused with a rule on (an account from before 20.2): offered the moment it is activated (review of the plan, R3).
      [facts('paused', on), ['todo:offered_when_activated', 'blocked:offer_first']],
      [facts('active', none), ['todo:methods_off', 'blocked:offer_first']],
      [facts('active', off), ['todo:methods_disabled', 'blocked:offer_first']],
      [facts('active', on), ['blocked:not_offered_here', 'blocked:offer_first']],
      [facts('active', offered), ['done', 'waiting:no_test_payment_yet']],
      [facts('active', offered, 'none'), ['done', 'waiting:no_test_payment_yet']],
      // The account took a payment, then its credentials changed: both checks start again, in words.
      [facts('active', offered, 'before_change'), ['done', 'waiting:credentials_changed_since_last_payment']],
      [facts('active', offered, 'done'), ['done', 'done']],
      // A payment that succeeded stays a fact even if the account is paused afterwards.
      [facts('paused', on, 'done'), ['todo:offered_when_activated', 'done']],
      [facts('retired', on), ['blocked:retired', 'blocked:offer_first']],
      [facts('archived', none), ['blocked:archived', 'blocked:offer_first']],
      // Pay later has no default rule: it needs one with limits on the rules page.
      [facts('active', none, undefined, byKey('stripe_bnpl')), ['todo:needs_rule_with_limits', 'blocked:offer_first']],
      // A bank transfer has no test payment: staff record transfers themselves.
      [facts('active', none, undefined, byKey('manual')), ['todo:transfer_not_ready', 'not_applicable']],
      [facts('active', offered, undefined, byKey('manual')), ['done', 'not_applicable']],
      [facts('active', offered, undefined, byKey('simulator')), ['done', 'waiting:no_test_payment_yet']],
    ];
    for (const [f, want] of rows) expect(two(f)).toEqual(want);
  });

  it('a signed event never makes the test payment step done', () => {
    const f = { ...facts('active', offered), signedEvents: signedEventView([], { seen: [{ type: 'checkout.session.completed', at: new Date() }], lastBadSignatureAt: null }) };
    const steps = Object.fromEntries(setupSteps(f).map((s) => [s.id, s.state]));
    expect([steps.signed_event_received, steps.test_payment_succeeded]).toEqual(['done', 'waiting']);
  });

  it('the order: offered_to_customers and test_payment_succeeded come right after active_test_mode', () => {
    const ids = [...SETUP_STEP_IDS];
    expect(ids.slice(ids.indexOf('active_test_mode'), ids.indexOf('active_test_mode') + 3)).toEqual(['active_test_mode', 'offered_to_customers', 'test_payment_succeeded']);
  });
});

describe('task 20.2 (review of the code, point 6): words the panel shows that come from the API are plain', () => {
  it('no gateway name (registered or planned) uses a developer word', () => {
    const names = [...manifests.map((m) => m.displayName), ...PLANNED_ADAPTERS.map((p) => p.displayName)];
    expect(names.filter((n) => /webhook|idempoten|adapter|endpoint|sandbox|api key|payload|hmac/i.test(n))).toEqual([]);
  });
});

describe('task 20.2 (plan 20.2, R5): the panel labels every credential field in its own words', () => {
  it('every field of every manifest, and every typed notification password, has a label in en-AU.admin.json (the manifest\'s own label and hash stay as they are)', () => {
    const messages = JSON.parse(readFileSync(join(__dirname, '../../../../web/messages/en-AU.admin.json'), 'utf8')) as { admin: { gatewaySetup: { fieldLabels: Record<string, Record<string, string> | string> } } };
    const labels = messages.admin.gatewaySetup.fieldLabels;
    const missing: string[] = [];
    for (const m of manifests) {
      const mine = labels[m.key];
      for (const f of m.account.fields) if (typeof mine !== 'object' || typeof mine[f.key] !== 'string') missing.push(`${m.key}.${f.key}`);
      if (m.account.webhookSecret.source === 'entered' && (typeof mine !== 'object' || typeof mine.webhookSecret !== 'string')) missing.push(`${m.key}.webhookSecret`);
    }
    expect(missing).toEqual([]);
  });
});

describe('method_status_table (plan 13.1, section 3; review B3)', () => {
  it('declared, routing rule none / enabled / disabled, manual switch and provider state, from our data only', () => {
    const s = (k: string, rules: Array<{ method: string; enabled: boolean }> | undefined, manualConfigs?: Array<{ method: string; enabled: boolean }>) =>
      methodStatuses({ manifest: byKey(k), guide: gatewaySetupGuide(k), rules, manualConfigs, bnpl: k === 'stripe_bnpl' ? BNPL_METHODS : undefined });
    const rows: Array<[string, ReturnType<typeof s>, string, Record<string, unknown>]> = [
      ['stripe, no rules', s('stripe', []), 'card', { declared: true, routingRule: 'none', enabledAtProvider: 'unknown' }],
      ['stripe, card on', s('stripe', [{ method: 'card', enabled: true }]), 'card', { routingRule: 'enabled' }],
      ['stripe, card off', s('stripe', [{ method: 'card', enabled: false }]), 'card', { routingRule: 'disabled' }],
      ['stripe, one of two on', s('stripe', [{ method: 'card', enabled: false }, { method: 'card', enabled: true }]), 'card', { routingRule: 'enabled' }],
      ['stripe, Apple Pay', s('stripe', []), 'apple_pay', { declared: true, notes: ['wallets_offered_by_checkout_card', 'enabled_at_provider_unknown'] }],
      ['stripe, Link', s('stripe', [{ method: 'card', enabled: true }]), 'link', { declared: false, status: 'not_offered', notes: ['link_not_offered_needs_code_task', 'enabled_at_provider_unknown'] }],
      ['pin, Google Pay', s('pin_payments', []), 'google_pay', { declared: false, status: 'not_available' }],
      ['eway, Apple Pay', s('eway', []), 'apple_pay', { declared: false, status: 'not_available' }],
      ['bnpl, default rules leave it out', s('stripe_bnpl', []), 'bnpl', { declared: true, routingRule: 'none' }],
      ['bnpl, rule added', s('stripe_bnpl', [{ method: 'bnpl', enabled: true }]), 'bnpl', { routingRule: 'enabled' }],
      ['manual, not configured', s('manual', [], []), 'payid_transfer', { manualSwitch: 'not_configured', enabledAtProvider: 'not_applicable' }],
      ['manual, switched on', s('manual', [], [{ method: 'payid_transfer', enabled: true }]), 'payid_transfer', { manualSwitch: 'enabled' }],
      ['manual, switched off', s('manual', [], [{ method: 'manual_other', enabled: false }]), 'manual_other', { manualSwitch: 'disabled' }],
      ['adapter view, no account', s('stripe', undefined), 'card', { declared: true }],
    ];
    for (const [name, list, method, expected] of rows) expect([name, list.find((r) => r.method === method)]).toMatchObject([name, expected]);
    expect(s('stripe', undefined).find((r) => r.method === 'card')).not.toHaveProperty('routingRule');
    const bnpl = s('stripe_bnpl', []).find((r) => r.method === 'bnpl')!;
    expect(bnpl.subMethods).toEqual(BNPL_METHODS.map((b) => ({ type: b.type, minMinor: b.minMinor.toString(), maxMinor: b.maxMinor.toString(), verified: false })));
    expect(bnpl.subMethods!.map((x) => x.type)).toEqual(['afterpay_clearpay', 'klarna', 'zip']);
    expect(bnpl.notes).toEqual(expect.arrayContaining(['bnpl_limits_unverified', 'needs_separate_stripe_account', 'written_confirmation_required', 'travel_prohibited_preorders', 'bnpl_off_by_default']));
    // Integer strings of minor units, never a float.
    for (const x of bnpl.subMethods!) expect(x.minMinor).toMatch(/^\d+$/);
  });
});
