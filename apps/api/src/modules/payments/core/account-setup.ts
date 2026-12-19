// Task 13.1a (plan docs/plans/13.1-gateway-connect-wizard.md, sections 3, 4, 5.2 and 6): the gateway setup wizard's
// rules, pure and table-tested (account-setup.unit.test.ts). Where an account stands, why it cannot take real money,
// which payment methods it can offer and whether a typed key looks like a live one. No database, no secret, no network.
// Nothing here can move an account towards live mode: `live_eligible` and `live` are always blocked while
// `CHECK (mode = 'test')` exists (plan 4.1, section 14).
import type { AppEnv } from '@mt/shared';
import { LIVE_BLOCKER_CODES, setupEventMatches } from '@mt/shared';
import type { GatewaySetupGuide, LiveBlockerCode, SetupNoteCode, SetupStepId, SetupStepState } from '@mt/shared';
import type { AccountSetup, AdapterManifest, CredentialField } from './provider';

// ---- Live-looking keys (plan 13.1, section 4) ----

const LIVE_PREFIX = /^([a-z]{2,4}_live_)/;

/** The live-key prefixes of a field, taken only from its manifest's rejected samples (one source of truth). */
export function liveLookingPrefixes(field: CredentialField): string[] {
  const out = new Set<string>();
  for (const s of field.samples.rejected) {
    const m = LIVE_PREFIX.exec(s);
    if (m) out.add(m[1]!);
  }
  return [...out].sort();
}

/**
 * The credential fields among `failed` whose typed value starts with one of their live-key prefixes. Field keys only,
 * never a value or a prefix. The webhook secret is never a credential field, so it is never reported.
 */
export function liveLookingFields(setup: AccountSetup, input: unknown, failed: readonly string[]): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return [];
  const values = input as Record<string, unknown>;
  const out: string[] = [];
  for (const f of setup.fields) {
    if (!failed.includes(f.key) || !Object.prototype.hasOwnProperty.call(values, f.key)) continue;
    const v = values[f.key];
    if (typeof v === 'string' && liveLookingPrefixes(f).some((p) => v.startsWith(p))) out.push(f.key);
  }
  return out.sort();
}

// ---- Live blockers (plan 13.1, section 6) ----

/** An adapter that can never be `verified` as it is (registry rule of plan 9.1, 20 M6): no events, and no reconciliation or disputes. */
export function adapterCannotBeVerified(m: AdapterManifest): boolean {
  if (m.capabilities.gatewayEvents !== 'none') return false;
  const reconciles = m.capabilities.reconciliation?.activity === true || m.capabilities.reconciliation?.settlements === true;
  return !(reconciles && m.capabilities.disputes === 'events');
}

/**
 * Why an account of `manifest` cannot take real payments in `env`. Never empty: `live_mode_not_built` (the CHECK),
 * `gateway_identity_not_bound` (docs/done/4.1.md) and `provider_approval_not_recorded` (deferred to the live-mode task)
 * always apply in this phase, whatever the adapter or the environment.
 */
export function liveBlockers(manifest: AdapterManifest | undefined, env: AppEnv): LiveBlockerCode[] {
  const out = new Set<LiveBlockerCode>(['live_mode_not_built', 'gateway_identity_not_bound', 'provider_approval_not_recorded']);
  if (env !== 'production') out.add('environment_not_production');
  if (!manifest || manifest.status !== 'verified') out.add('adapter_not_verified');
  if (!manifest || manifest.testOnly) out.add('adapter_test_only');
  if (manifest && adapterCannotBeVerified(manifest)) out.add('adapter_cannot_be_verified');
  return LIVE_BLOCKER_CODES.filter((c) => out.has(c));
}

// ---- Signed events (plan 13.1, section 5.2) ----

export interface SignedEventFacts {
  /** The latest receipt of each event type stored for the account since its last credential change. */
  seen: ReadonlyArray<{ type: string; at: Date }>;
  /** The latest `bad_signature` rejection since that change, if any. */
  lastBadSignatureAt: Date | null;
}

export interface SignedEventView {
  state: SetupStepState;
  code?: string;
  required: Array<{ event: string; seenAt: Date | null }>;
  lastEventAt: Date | null;
  lastBadSignatureAt: Date | null;
}

/**
 * In this order: (b) for each required event (a trailing `*` is a prefix), the latest matching receipt; (c) the latest
 * bad signature; (d) `done` with at least one signed event and no bad signature after the last one, `blocked` with a
 * later bad signature, `waiting` with no event yet. Every fact is "since the last credential change", taken by the
 * caller (step a): a change of the API key alone also starts again.
 */
export function signedEventView(events: readonly string[], f: SignedEventFacts): SignedEventView {
  const latest = (pattern: string) => f.seen.filter((s) => setupEventMatches(pattern, s.type)).reduce<Date | null>((a, s) => (a && a >= s.at ? a : s.at), null);
  const required = events.map((event) => ({ event, seenAt: latest(event) }));
  const lastEventAt = f.seen.reduce<Date | null>((a, s) => (a && a >= s.at ? a : s.at), null);
  const base = { required, lastEventAt, lastBadSignatureAt: f.lastBadSignatureAt };
  if (lastEventAt === null) return f.lastBadSignatureAt ? { ...base, state: 'blocked', code: 'bad_signature_since_change' } : { ...base, state: 'waiting', code: 'no_signed_event_yet' };
  if (f.lastBadSignatureAt && f.lastBadSignatureAt > lastEventAt) return { ...base, state: 'blocked', code: 'bad_signature_after_last_event' };
  return { ...base, state: 'done' };
}

// ---- The account's steps (plan 13.1, section 6) ----

export interface SetupFacts {
  manifest: AdapterManifest | undefined;
  guide: GatewaySetupGuide | undefined;
  env: AppEnv;
  account: {
    status: 'active' | 'paused' | 'retired' | 'archived';
    pauseReasonCode: string | null;
    lastConnectionTestResult: string | null;
    connectionTestCurrent: boolean;
    webhookSecretSet: boolean;
  };
  /** Null when the step does not apply (no events from this adapter, or a manual account). */
  signedEvents: SignedEventView | null;
  /**
   * Task 20.2: whether routing offers this account to customers now (`route`, health ignored, no amount, the sales
   * countries and the adapter's currencies), and what its rules are. Absent: read as not offered, with no rule.
   */
  offer?: { offered: boolean; hasRules: boolean; hasEnabledRule: boolean };
  /** Task 20.2: a test payment since the last credential change (see testPaymentState). Absent: none. */
  testPayment?: 'done' | 'none' | 'before_change';
}

export type SetupStep = { id: SetupStepId; state: SetupStepState; code?: string };

/** Whether this adapter's webhook can ever bring a signed event worth waiting for. */
export function signedEventsApply(manifest: AdapterManifest | undefined, guide: GatewaySetupGuide | undefined): boolean {
  if (!manifest || manifest.capabilities.gatewayEvents === 'none') return false;
  return guide?.webhook.kind !== 'none' && manifest.key !== 'manual';
}

/** The connection test as a step: every code of CONNECTION_TEST_CODES has one state (connection_test_code_step_table). */
export function connectionTestedStep(result: string | null, current: boolean): Omit<SetupStep, 'id'> {
  if (result === null) return { state: 'todo', code: 'not_tested' };
  if (result === 'ok') return current ? { state: 'done' } : { state: 'todo', code: 'test_not_current' };
  if (result === 'webhook_secret_missing') return { state: 'waiting', code: 'webhook_secret_missing' };
  return { state: 'blocked', code: result };
}

/**
 * Task 20.2 (plan 20.2, sections 3 and 4): activate, then offer, then a test payment. A paused account with a rule switched
 * on is offered the moment it is activated, so the step says so (review of the plan, R3). Pay later has no default rule:
 * it needs one with limits on the rules page.
 */
export function offeredStep(f: Pick<SetupFacts, 'manifest' | 'account' | 'offer'>): Omit<SetupStep, 'id'> {
  const o = f.offer ?? { offered: false, hasRules: false, hasEnabledRule: false };
  if (o.offered) return { state: 'done' };
  const s = f.account.status;
  if (s === 'retired' || s === 'archived') return { state: 'blocked', code: s };
  const manual = f.manifest?.key === 'manual';
  if (s === 'paused') return o.hasEnabledRule ? { state: 'todo', code: 'offered_when_activated' } : { state: 'blocked', code: 'activate_first' };
  if (manual) return { state: 'todo', code: 'transfer_not_ready' };
  if (!o.hasRules) return { state: 'todo', code: f.manifest && f.manifest.methods.every((m) => m === 'bnpl') ? 'needs_rule_with_limits' : 'methods_off' };
  if (!o.hasEnabledRule) return { state: 'todo', code: 'methods_disabled' };
  return { state: 'blocked', code: 'not_offered_here' };
}

/** Task 20.2 (plan 20.2, section 3): a test payment that really succeeded with the current credentials. A signed event never counts. */
export function testPaymentStep(f: Pick<SetupFacts, 'manifest' | 'offer' | 'testPayment'>): Omit<SetupStep, 'id'> {
  if (!f.manifest || f.manifest.key === 'manual') return { state: 'not_applicable' };
  if (f.testPayment === 'done') return { state: 'done' };
  if (!f.offer?.offered) return { state: 'blocked', code: 'offer_first' };
  return { state: 'waiting', code: f.testPayment === 'before_change' ? 'credentials_changed_since_last_payment' : 'no_test_payment_yet' };
}

export function setupSteps(f: SetupFacts): SetupStep[] {
  const m = f.manifest;
  const steps: SetupStep[] = [];
  steps.push(m && m.account.fields.length === 0 ? { id: 'credentials_saved', state: 'not_applicable' } : { id: 'credentials_saved', state: 'done' });
  steps.push({ id: 'connection_tested', ...connectionTestedStep(f.account.lastConnectionTestResult, f.account.connectionTestCurrent) });
  if (!signedEventsApply(m, f.guide)) steps.push({ id: 'signed_event_received', state: 'not_applicable' });
  else if (m!.account.webhookSecret.source === 'entered' && !f.account.webhookSecretSet) steps.push({ id: 'signed_event_received', state: 'todo', code: 'webhook_secret_missing' });
  else if (f.signedEvents) steps.push({ id: 'signed_event_received', state: f.signedEvents.state, ...(f.signedEvents.code ? { code: f.signedEvents.code } : {}) });
  else steps.push({ id: 'signed_event_received', state: 'waiting', code: 'no_signed_event_yet' });
  const s = f.account.status;
  steps.push(s === 'active' ? { id: 'active_test_mode', state: 'done' } : s === 'paused' ? { id: 'active_test_mode', state: 'todo', code: f.account.pauseReasonCode ?? 'paused' } : { id: 'active_test_mode', state: 'blocked', code: s });
  steps.push({ id: 'offered_to_customers', ...offeredStep(f) });
  steps.push({ id: 'test_payment_succeeded', ...testPaymentStep(f) });
  if (!m || m.testOnly) steps.push({ id: 'sandbox_evidence', state: 'blocked', code: 'adapter_test_only' });
  else steps.push(m.evidence ? { id: 'sandbox_evidence', state: 'done' } : { id: 'sandbox_evidence', state: 'todo', code: 'run_test_sandbox' });
  if (!m || m.testOnly) steps.push({ id: 'adapter_verified', state: 'blocked', code: 'adapter_test_only' });
  else if (m.status === 'verified') steps.push({ id: 'adapter_verified', state: 'done' });
  else if (adapterCannotBeVerified(m)) steps.push({ id: 'adapter_verified', state: 'blocked', code: 'adapter_cannot_be_verified' });
  else steps.push({ id: 'adapter_verified', state: 'todo', code: 'reviewed_pr_with_sandbox_evidence' });
  // Never reachable in this phase: no route sets a mode, and the database refuses a live row.
  steps.push({ id: 'live_eligible', state: 'blocked', code: 'live_mode_not_built' });
  steps.push({ id: 'live', state: 'blocked', code: 'live_mode_not_built' });
  return steps;
}

// ---- Payment methods (plan 13.1, section 3) ----

export type RoutingRuleState = 'enabled' | 'disabled' | 'none';
export type ManualSwitchState = 'enabled' | 'disabled' | 'not_configured';

export interface MethodFacts {
  manifest: AdapterManifest;
  guide: GatewaySetupGuide | undefined;
  /** The routing rules of the account (absent: the adapter-level view, with no account). */
  rules?: ReadonlyArray<{ method: string; enabled: boolean }>;
  /** The manual methods' switches (PaymentMethodConfig). */
  manualConfigs?: ReadonlyArray<{ method: string; enabled: boolean }>;
  /** Pay-later types with their limits (stripe_bnpl only), in minor units. */
  bnpl?: ReadonlyArray<{ type: string; minMinor: bigint; maxMinor: bigint }>;
}

export interface MethodStatus {
  method: string;
  declared: boolean;
  status?: 'not_offered' | 'not_available';
  notes: SetupNoteCode[];
  routingRule?: RoutingRuleState;
  manualSwitch?: ManualSwitchState;
  /** We cannot see what is switched on in the provider's own dashboard. */
  enabledAtProvider: 'unknown' | 'not_applicable';
  /** Pay later: each provider with its limits as integer strings of minor units, marked unverified. */
  subMethods?: Array<{ type: string; minMinor: string; maxMinor: string; verified: false }>;
}

const MANUAL_METHODS = new Set(['payid_transfer', 'manual_other']);

/** One row per method of the guide, plus any declared method the guide misses. Only what the repository declares. */
export function methodStatuses(f: MethodFacts): MethodStatus[] {
  const rows = [...(f.guide?.methods ?? [])];
  for (const m of f.manifest.methods) if (!rows.some((r) => r.method === m)) rows.push({ method: m, notes: [] });
  const noProvider = f.manifest.key === 'manual' || f.manifest.testOnly;
  return rows.map((r) => {
    const declared = (f.manifest.methods as readonly string[]).includes(r.method);
    const notes = [...r.notes];
    if (!noProvider) notes.push('enabled_at_provider_unknown');
    const out: MethodStatus = { method: r.method, declared, notes, enabledAtProvider: noProvider ? 'not_applicable' : 'unknown' };
    if (!declared) return { ...out, status: r.status ?? 'not_offered' };
    if (f.rules) {
      const mine = f.rules.filter((x) => x.method === r.method);
      out.routingRule = mine.length === 0 ? 'none' : mine.some((x) => x.enabled) ? 'enabled' : 'disabled';
    }
    if (MANUAL_METHODS.has(r.method) && f.manualConfigs) {
      const c = f.manualConfigs.find((x) => x.method === r.method);
      out.manualSwitch = !c ? 'not_configured' : c.enabled ? 'enabled' : 'disabled';
    }
    if (r.method === 'bnpl' && f.bnpl) out.subMethods = f.bnpl.map((b) => ({ type: b.type, minMinor: b.minMinor.toString(), maxMinor: b.maxMinor.toString(), verified: false }));
    return out;
  });
}
