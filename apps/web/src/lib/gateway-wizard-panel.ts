// Task 13.1b (plans docs/plans/13.1-gateway-connect-wizard.md, section 8, and docs/plans/13.1b-gateway-wizard-web.md): what
// the gateway setup assistant shows, worked out from what the API sent. Pure, so it is table-tested without a browser.
// Nothing here decides anything: the API says where an account stands and why it cannot take real money; this module
// only puts it into words. It never holds a credential, never works out an amount and has no notion of switching an
// account to live mode.
import { LIVE_BLOCKER_CODES, SETUP_NOTE_CODES, SETUP_STEP_IDS } from '@mt/shared';
import type { GatewaySetupGuide, LiveBlockerCode, SetupCopyTarget, SetupNoteCode, SetupStepId, SetupStepState } from '@mt/shared';
import { t } from './i18n-admin';
import { formatMinor } from './pricing-panel';
import { testResultText } from './gateways-panel';
import { claimRefusal } from '@/components/admin/claim-refusal';
import { isUnconfirmed } from './unanswered';

// ---- What the API sends (13.1a: GET /admin/payments/setup-guides and GET …/provider-accounts/:id/setup) ----

export type GuideView = Pick<GatewaySetupGuide, 'providerSteps' | 'links' | 'notes' | 'webhook' | 'sandboxEnv'> & { keyPermissions: readonly string[] };

export interface MethodStatusView {
  method: string;
  declared: boolean;
  status?: 'not_offered' | 'not_available';
  notes: string[];
  routingRule?: 'enabled' | 'disabled' | 'none';
  manualSwitch?: 'enabled' | 'disabled' | 'not_configured';
  enabledAtProvider: 'unknown' | 'not_applicable';
  subMethods?: Array<{ type: string; minMinor: string; maxMinor: string; verified: false }>;
}

export interface SetupGuideItem {
  adapterKey: string;
  displayName: string;
  status: string;
  testOnly: boolean;
  creatable: boolean;
  creatableReason: string | null;
  /** Task 20.3: `optional` (Stripe's publishable key) may be left empty when the account is created. */
  credentialFields: Array<{ key: string; label: string; optional?: true }>;
  webhookSecret: 'entered' | 'generated';
  guide: GuideView | null;
  methods: MethodStatusView[];
  liveBlockers: string[];
}

export interface SignedEventsView {
  state: string;
  code?: string;
  required: Array<{ event: string; seenAt: string | null }>;
  lastEventAt: string | null;
  lastBadSignatureAt: string | null;
}

export interface AccountSetupView {
  accountId: string;
  adapterKey: string;
  displayName: string;
  status: 'active' | 'paused' | 'retired' | 'archived';
  version: number;
  adapterStatus: string;
  guideAvailable: boolean;
  connectionTest: { result: string | null; at: string | null; current: boolean };
  steps: Array<{ id: string; state: string; code?: string }>;
  signedEvents: SignedEventsView | null;
  methods: MethodStatusView[];
  live: { eligible: false; blockers: string[] };
  sandboxEnv: string[];
}

// ---- Words for closed lists; anything the list does not know reads as a generic text, never as the raw code ----

const has = <T extends string>(list: readonly T[], v: string): v is T => (list as readonly string[]).includes(v);

const STEP_STATES: readonly SetupStepState[] = ['done', 'todo', 'waiting', 'blocked', 'not_applicable'];

/** Every code the API can put on a step besides a connection test result (apps/api …/core/account-setup.ts). */
export const STEP_CODES = [
  'activate_first', 'offered_when_activated', 'methods_off', 'methods_disabled', 'needs_rule_with_limits', 'not_offered_here', 'transfer_not_ready',
  'offer_first', 'no_test_payment_yet', 'credentials_changed_since_last_payment',
  'not_tested', 'test_not_current', 'webhook_secret_missing', 'no_signed_event_yet', 'bad_signature_since_change', 'bad_signature_after_last_event',
  'paused', 'staff', 'boot_adapter_missing', 'boot_adapter_planned', 'retired', 'archived', 'adapter_test_only', 'run_test_sandbox',
  'adapter_cannot_be_verified', 'reviewed_pr_with_sandbox_evidence', 'live_mode_not_built',
] as const;

/** The connection test results that can block the `connection_tested` step (CONNECTION_TEST_CODES less `ok`). */
export const CONNECTION_TEST_RESULTS = [
  'provider_unavailable', 'provider_timeout', 'provider_busy', 'provider_rejected', 'provider_auth_failed', 'provider_not_found',
  'manual_instructions_invalid', 'credentials_unreadable',
] as const;

export const stepStateText = (state: string): string => t(`admin.gatewaySetup.stepStates.${has(STEP_STATES, state) ? state : 'blocked'}`);

export function stepCodeText(code: string | undefined): string | null {
  if (!code) return null;
  if (has(STEP_CODES, code)) return t(`admin.gatewaySetup.stepCodes.${code}`);
  if (has(CONNECTION_TEST_RESULTS, code)) return testResultText(code);
  return t('admin.gatewaySetup.stepCodes.unknown');
}

export const noteText = (code: string): string | null => (has(SETUP_NOTE_CODES, code) ? t(`admin.gatewaySetup.notes.${code}`) : null);
const notesText = (codes: readonly string[]): string[] => codes.map(noteText).filter((x): x is string => x !== null);

// ---- The stepper ----

export interface StepItem {
  id: SetupStepId;
  name: string;
  state: SetupStepState;
  stateText: string;
  detail: string | null;
  /** The first step still to do: `aria-current="step"`. */
  current: boolean;
}

const OPEN: readonly SetupStepState[] = ['todo', 'waiting', 'blocked'];

/**
 * The API's steps in the fixed order of SETUP_STEP_IDS. A step the API left out, or an unknown state, reads as blocked:
 * never as done. `live_eligible` and `live` are shown as blocked whatever was sent: this panel has no path to real money.
 */
export function stepperView(steps: ReadonlyArray<{ id: string; state: string; code?: string }>): StepItem[] {
  const items = SETUP_STEP_IDS.map((id) => {
    const s = steps.find((x) => x.id === id);
    const raw = s && has(STEP_STATES, s.state) ? s.state : 'blocked';
    const live = id === 'live_eligible' || id === 'live';
    const state: SetupStepState = live ? 'blocked' : raw;
    const code = live ? (s?.code ?? 'live_mode_not_built') : s ? s.code : 'unknown';
    return { id, name: t(`admin.gatewaySetup.stepNames.${id}`), state, stateText: stepStateText(state), detail: stepCodeText(code), current: false };
  });
  const first = items.findIndex((i) => OPEN.includes(i.state));
  if (first >= 0) items[first]!.current = true;
  return items;
}

// ---- Why not live ----

/** The API's reasons in words, in the fixed order. Never empty: with none sent, real-money mode is still not built. */
export function liveBlockerTexts(codes: readonly string[]): string[] {
  const known = LIVE_BLOCKER_CODES.filter((c) => codes.includes(c));
  const unknown = codes.some((c) => !has(LIVE_BLOCKER_CODES, c));
  const list: string[] = (known.length > 0 ? known : (['live_mode_not_built'] as LiveBlockerCode[])).map((c) => t(`admin.gatewaySetup.live.blockers.${c}`));
  if (unknown) list.push(t('admin.gatewaySetup.live.blockers.unknown'));
  return list;
}

// ---- The guide ----

export interface ProviderStepItem {
  id: string;
  text: string;
  /** What the provider itself calls the thing to click (one of admin.gatewaySetup.providerTerms), or null. */
  term: string | null;
  /** The developer's side of this step, folded under "Technical details", or null. */
  technical: string | null;
  links: Array<{ url: string; label: string }>;
  copies: string[];
  notes: string[];
}

const safeLink = (url: string): boolean => /^https:\/\/[^\s"'<>]+$/.test(url);

/** A message, or null when the catalogue has none for that key (optional words only: a required one uses `t`). */
export function maybeT(key: string, params?: Record<string, string | number>): string | null {
  try {
    return t(key, params);
  } catch {
    return null;
  }
}

/**
 * Task 20.2 (plan 20.2, R5): the label the panel shows for a credential field, in plain words, by adapter and field key.
 * The manifest's own label stays in the API (it is part of the manifest's pinned hash) and is never shown: a field this
 * catalogue does not know reads as a generic label, never as the manifest's words.
 */
export const fieldLabel = (adapterKey: string, fieldKey: string): string =>
  maybeT(`admin.gatewaySetup.fieldLabels.${adapterKey}.${fieldKey}`) ?? t('admin.gatewaySetup.fieldLabels.generic');

/** The fields with the panel's labels in place of the manifest's. */
export const labelledFields = (adapterKey: string, fields: ReadonlyArray<{ key: string; label?: string }>): Array<{ key: string; label: string }> =>
  fields.map((f) => ({ key: f.key, label: fieldLabel(adapterKey, f.key) }));

/** What the provider calls a field, if it differs from our words (shown in a quote marked `data-provider-term`). */
export const fieldTerm = (adapterKey: string, fieldKey: string): string | null => {
  const k = maybeT(`admin.gatewaySetup.fieldTerms.${adapterKey}.${fieldKey}`);
  return k ? t(`admin.gatewaySetup.providerTerms.${k}`) : null;
};

/**
 * Whether the provider sends notifications that a person registers at the provider: never for a bank transfer, nor for a
 * gateway that sends none. Only then does the panel show, once, the address to copy (plan 20.2, section 5).
 */
export const sendsNotices = (adapterKey: string, guide: Pick<GuideView, 'webhook'> | null | undefined): boolean =>
  adapterKey !== 'manual' && !!guide && guide.webhook.kind !== 'none';

// ---- Task 20.2: offer the account to customers, then a test payment ----

/** The methods "Offer" would add (no rule yet, declared, never pay later: it has no default rule). */
export const offerMethods = (methods: readonly MethodStatusView[]): string[] =>
  methods.filter((m) => m.declared && m.routingRule === 'none' && m.method !== 'bnpl').map((m) => m.method);

/** "Card, Apple Pay and Google Pay": the real method names, joined. */
export const methodList = (methods: readonly string[]): string =>
  new Intl.ListFormat('en-AU', { style: 'long', type: 'conjunction' }).format(methods.map((m) => methodName(m)));

export type OfferPoint = 'activate_first' | 'offer' | 'rules_page' | 'offered' | 'not_applicable';

/**
 * Where the assistant stands on "Offer to customers" (plan 20.2, section 4), from the API's step and methods: activate
 * first; then the explicit "Offer" (only when there are methods with no rule yet); rules that exist but are off are
 * switched on in the payment rules, never here; offered.
 */
export function offerPoint(setup: Pick<AccountSetupView, 'adapterKey' | 'status' | 'steps' | 'methods'>): OfferPoint {
  if (setup.adapterKey === 'manual') return 'not_applicable';
  const step = setup.steps.find((s) => s.id === 'offered_to_customers');
  if (step?.state === 'done') return 'offered';
  if (setup.status !== 'active') return 'activate_first';
  return offerMethods(setup.methods).length > 0 ? 'offer' : 'rules_page';
}

/** The words after "Offer": what was added, or that nothing was (the API's `added`), never a claim the API did not make. */
export function offerResultText(added: number, methods: readonly string[]): string {
  if (added <= 0) return t('admin.gatewaySetup.offer.nothingAdded');
  // The methods are named only when the API added exactly as many as the page expected (review, point 4).
  return added === methods.length ? t('admin.gatewaySetup.offer.done', { methods: methodList(methods) }) : t('admin.gatewaySetup.offer.doneCount', { count: added });
}

/**
 * Task 20.2: whether changing the credentials or the notification password would send a check that is done back to
 * waiting (both count only since `credentialsChangedAt`), so the forms warn before the change.
 */
export const changeRestartsChecks = (setup: Pick<AccountSetupView, 'steps'> | null | undefined): boolean =>
  !!setup && setup.steps.some((s) => (s.id === 'test_payment_succeeded' || s.id === 'signed_event_received') && s.state === 'done');

/** A paused account whose rule is on is offered the moment it is activated (review of the plan, R3). */
export const offeredWhenActivated = (setup: Pick<AccountSetupView, 'steps'>): boolean =>
  setup.steps.some((s) => s.id === 'offered_to_customers' && s.code === 'offered_when_activated');

export function copyText(target: SetupCopyTarget | string, fields: ReadonlyArray<{ key: string; label: string }>): string | null {
  if (target === 'webhookUrl') return t('admin.gatewaySetup.guide.copyWebhookUrl');
  if (target === 'webhookSecret') return t('admin.gatewaySetup.guide.copyWebhookSecret');
  if (target.startsWith('field:')) {
    const f = fields.find((x) => x.key === target.slice(6));
    return f ? t('admin.gatewaySetup.guide.copyField', { field: f.label }) : null;
  }
  return null;
}

/**
 * The steps a person does at the provider, with the guide's own links only (https, from `guide.links`). A step marked
 * `link_not_yet_documented` is plain text: it never carries a link, even if the data gave one.
 */
export function providerStepsView(adapterKey: string, guide: GuideView, fields: ReadonlyArray<{ key: string; label: string }>): ProviderStepItem[] {
  return guide.providerSteps.map((s) => {
    const notes = s.notes ?? [];
    const noLink = notes.includes('link_not_yet_documented');
    const links = noLink ? [] : (s.linkIds ?? []).flatMap((id) => {
      const l = guide.links.find((x) => x.id === id);
      return l && safeLink(l.url) ? [{ url: l.url, label: t(`admin.gatewaySetup.links.${id}`) }] : [];
    });
    const termKey = maybeT(`admin.gatewaySetup.${adapterKey}.stepTerms.${s.id}`);
    return {
      id: s.id,
      text: t(`admin.gatewaySetup.${adapterKey}.steps.${s.id}`),
      term: termKey ? t(`admin.gatewaySetup.providerTerms.${termKey}`) : null,
      technical: maybeT(`admin.gatewaySetup.technical.steps.${adapterKey}.${s.id}`),
      links,
      copies: (s.copies ?? []).map((c) => copyText(c, fields)).filter((x): x is string => x !== null),
      notes: notesText(notes),
    };
  });
}

export const guideNotes = (guide: GuideView | null): string[] => (guide ? notesText(guide.notes) : []);

export const keyPermissionTexts = (guide: GuideView | null): string[] =>
  (guide?.keyPermissions ?? []).map((p) => t(`admin.gatewaySetup.keyPermissions.${p}`));

/** The things only the person does at the provider (the panel never does them, plan 13.1, section 0). */
export function humanOnlyList(guide: GuideView | null): string[] {
  if (!guide || guide.providerSteps.length === 0 || guide.webhook.kind === 'generated') return [t('admin.gatewaySetup.humanOnly.noProvider')];
  return ['createAccount', 'acceptTerms', 'identity', 'steps'].map((k) => t(`admin.gatewaySetup.humanOnly.${k}`));
}

export type WebhookView =
  | { kind: 'entered'; events: string[]; anySigned: boolean; disputesNote: string | null }
  | { kind: 'generated' | 'none'; text: string };

export function webhookView(guide: GuideView | null): WebhookView {
  const w = guide?.webhook;
  if (!w || w.kind === 'none') return { kind: 'none', text: t('admin.gatewaySetup.webhook.none') };
  if (w.kind === 'generated') return { kind: 'generated', text: t('admin.gatewaySetup.webhook.generated') };
  const disputes = guide!.notes.includes('dispute_events_required') || guide!.providerSteps.some((s) => s.notes?.includes('dispute_events_required'));
  return { kind: 'entered', events: [...w.events], anySigned: w.events.length === 0, disputesNote: disputes ? t('admin.gatewaySetup.notes.dispute_events_required') : null };
}

// ---- Signed events ----

export interface SignedEventRow {
  event: string;
  seen: boolean;
  text: string;
}

export function signedEventRows(view: SignedEventsView | null, when: (iso: string) => string): SignedEventRow[] {
  return (view?.required ?? []).map((r) => ({
    event: r.event,
    seen: r.seenAt !== null,
    text: r.seenAt ? t('admin.gatewaySetup.signed.seenAt', { at: when(r.seenAt) }) : t('admin.gatewaySetup.signed.notSeen'),
  }));
}

// ---- Payment methods ----

export interface MethodRow {
  method: string;
  name: string;
  offered: string;
  routing: string | null;
  manualSwitch: string | null;
  atProvider: string;
  notes: string[];
  subMethods: string[];
}

const methodName = (m: string): string => {
  if (m === 'link') return t('admin.gatewaySetup.methods.link');
  const known = ['card', 'apple_pay', 'google_pay', 'payto', 'becs', 'payid_transfer', 'bpay', 'bnpl', 'manual_other'];
  return known.includes(m) ? t(`admin.gateways.method.${m}`) : t('admin.gatewaySetup.methods.unknownMethod');
};

/**
 * The methods table: what the adapter offers, the account's routing rule and manual switch, and whether the method is on
 * at the provider, which we can never see. Pay-later limits are the API's integer strings of minor units, formatted as
 * text only (no arithmetic) and always marked unverified. `currency` is the adapter's only currency, if it has one.
 */
export function methodRows(methods: readonly MethodStatusView[], currency: string | null): MethodRow[] {
  return methods.map((m) => {
    const offered = !m.declared ? t(`admin.gatewaySetup.methods.${m.status === 'not_available' ? 'not_available' : 'not_offered'}`) : t('admin.gatewaySetup.methods.declared');
    const sub = (m.subMethods ?? []).map((s) => {
      const type = ['afterpay_clearpay', 'klarna', 'zip'].includes(s.type) ? t(`admin.gatewaySetup.methods.subTypes.${s.type}`) : t('admin.gatewaySetup.methods.unknownSubType');
      return currency
        ? t('admin.gatewaySetup.methods.subLimits', { type, min: formatMinor(s.minMinor, currency), max: formatMinor(s.maxMinor, currency) })
        : t('admin.gatewaySetup.methods.subLimitsMinor', { type, min: s.minMinor, max: s.maxMinor });
    });
    return {
      method: m.method,
      name: methodName(m.method),
      offered,
      routing: m.routingRule ? t(`admin.gatewaySetup.methods.routingState.${m.routingRule}`) : null,
      manualSwitch: m.manualSwitch ? t(`admin.gatewaySetup.methods.switchState.${m.manualSwitch}`) : null,
      atProvider: t(`admin.gatewaySetup.methods.providerState.${m.enabledAtProvider === 'not_applicable' ? 'not_applicable' : 'unknown'}`),
      // "Enabled at the provider" has its own column: the note would only repeat it.
      notes: notesText(m.notes.filter((n) => n !== 'enabled_at_provider_unknown')),
      subMethods: sub,
    };
  });
}

// ---- Refusals of the credential routes (4.1, with 13.1a's liveLooking) ----

export interface CredentialProblem {
  /** Per field key: its message, and whether the value looked like a live key. Never the value. */
  fields: Record<string, { message: string; liveLooking: boolean }>;
  /** A message that belongs to no field. */
  general: string | null;
}

/**
 * The words for a refused credential or webhook secret change. `fields` are the account's fields with their labels; the
 * webhook secret is the pseudo-field `webhookSecret`. A field key the form does not know is never echoed (it may be a
 * secret the client typed as a key): it reads as "a field this gateway does not use".
 */
export function credentialProblem(r: { status: number; body: Record<string, unknown> }, fields: ReadonlyArray<{ key: string; label: string }>): CredentialProblem {
  const code = String(r.body.code ?? '');
  const out: CredentialProblem = { fields: {}, general: null };
  if (code === 'credentials_invalid') {
    const failed = Array.isArray(r.body.fields) ? (r.body.fields as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    const live = Array.isArray(r.body.liveLooking) ? (r.body.liveLooking as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    for (const key of failed) {
      const f = fields.find((x) => x.key === key);
      if (!f) {
        out.general = t('admin.gatewaySetup.errors.unknownField');
        continue;
      }
      const looksLive = live.includes(key);
      out.fields[key] = { message: t(looksLive ? 'admin.gatewaySetup.errors.liveLooking' : 'admin.gatewaySetup.errors.field', { field: f.label }), liveLooking: looksLive };
    }
    if (failed.length === 0) out.general = t('admin.common.error');
    return out;
  }
  if (code === 'connection_test_failed') out.general = t('admin.gatewaySetup.errors.connection_test_failed', { result: testResultText(String(r.body.connectionTest ?? '')) });
  else out.general = actionProblemText(r);
  return out;
}

const ACTION_CODES = ['connection_test_required', 'status_transition_not_allowed', 'live_mode_not_available', 'adapter_unknown', 'adapter_unavailable', 'account_mode_not_for_environment', 'test_adapter_blocked_in_environment'];

/** Whether a refusal means someone else changed the account first: only then does the page reload instead of explaining. */
export const isVersionConflict = (r: { status: number; body: Record<string, unknown> }): boolean => r.status === 409 && r.body.code === 'version_conflict';

/**
 * The words for a refused action (connection test, activation, new webhook address): the API's own reason where we
 * know it, a cancelled authenticator prompt as such, and the generic text for its status otherwise. Never the raw code.
 */
export function actionProblemText(r: { status: number; body: Record<string, unknown> }): string {
  const claim = claimRefusal(r.body);
  if (claim) return claim;
  const code = String(r.body.code ?? '');
  if (ACTION_CODES.includes(code)) return t(`admin.gatewaySetup.errors.action.${code}`);
  if (r.status === 403 && code === 'step_up_required') return t('admin.gatewaySetup.errors.stepUpCancelled');
  if (r.status === 429) return t('admin.gatewaySetup.errors.rateLimited');
  if (r.status === 403) return t('admin.common.forbidden');
  if (r.status === 409) return t('admin.common.conflict');
  return t(isUnconfirmed(code) ? 'admin.common.unconfirmed' : 'admin.common.error');
}

/** Why an adapter cannot have an account here, in words (production says so plainly). */
export function notCreatableText(reason: string | null): string {
  if (reason === 'account_mode_not_for_environment') return t('admin.gatewaySetup.production');
  const known = ['live_mode_not_available', 'adapter_unknown', 'adapter_unavailable', 'test_adapter_blocked_in_environment'];
  return t('admin.gatewaySetup.create.notCreatable', { reason: t(`admin.gateways.catalogue.reason.${reason && known.includes(reason) ? reason : 'adapter_unavailable'}`) });
}

/** The page of one gateway's setup; `account` only chooses which account is shown (an id, never a secret). */
export const wizardHref = (adapterKey: string, account?: string): string =>
  `/admin/gateways/connect/${encodeURIComponent(adapterKey)}${account ? `?account=${encodeURIComponent(account)}` : ''}`;

/** A UUID from the address bar, or null. Anything else is ignored. */
export const accountFromSearch = (search: string): string | null => {
  const v = new URLSearchParams(search).get('account');
  return v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : null;
};

/** The adapter's only currency, for formatting the pay-later limits; null when it has none or several. */
export const onlyCurrency = (currencies: readonly string[] | undefined): string | null => (currencies && currencies.length === 1 && /^[A-Z]{3}$/.test(currencies[0]!) ? currencies[0]! : null);

export type { SetupNoteCode };
