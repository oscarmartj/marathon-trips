import { existsSync, readFileSync } from 'node:fs';
import { EMBEDDED_COMPONENTS } from '@mt/shared';
import { join } from 'node:path';
import { AppError } from '../../../platform/errors/safe-error';
import { CONTRACT_CLAUSES } from './contract-clauses';
import { CardSessionProvider } from './card-sessions/provider';
import { EVENTLESS_ADAPTER_KEYS } from './provider';
import { instantManifestProblems } from './instant';
import type { AdapterManifest, PaymentProvider } from './provider';

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+$/;
/**
 * Only a test-only adapter (never in staging or production) may hand out a plain-http page, with a port, an IPv6
 * literal or an underscore in the host: whatever WEB_ORIGIN local development and CI use.
 */
const TEST_ONLY_ORIGIN = /^https?:\/\/([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `text` holds the line of a complete, dated sandbox run of the current contract suite for `key` (plan 3.6, 10.9). */
export function hasSandboxEvidence(text: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`test:sandbox ${escaped} (\\d{4}-\\d{2}-\\d{2}) (\\d+)/(\\d+)(?!\\d)`, 'g');
  for (const m of text.matchAll(re)) {
    const [, date, passed, total] = m;
    const d = DATE.exec(date!);
    const parsed = d ? new Date(`${date}T00:00:00Z`) : null;
    const validDate = !!parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date!);
    if (validDate && Number(passed) === CONTRACT_CLAUSES.length && Number(total) === CONTRACT_CLAUSES.length) return true;
  }
  return false;
}

/**
 * Checks a list of manifests (plan 3.1, section 2.3; plan 3.6, section 10): unique keys; hosted card data only; an
 * https checkout origin (http allowed only for a test-only adapter); a verified adapter cites its sandbox evidence, a
 * file under docs/done/ with the line "test:sandbox <key> <date> N/N" of a complete run of the current contract suite;
 * a test-only adapter is never verified. Returns one message per problem. `repoRoot` lets the CI test read the files.
 */
export function manifestProblems(manifests: readonly AdapterManifest[], repoRoot?: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const m of manifests) {
    if (seen.has(m.key)) problems.push(`${m.key}: duplicate adapter key`);
    seen.add(m.key);
    if (m.cardDataHandling !== 'hosted_only') problems.push(`${m.key}: card data must stay on the gateway's hosted page`);
    // Task 4.4: a card page of our own is served at WEB_ORIGIN, whose shape adapterOptions guards by environment (an
    // inert https origin outside development, test and ci unless WEB_ORIGIN is a plain https origin).
    const localPage = m.testOnly || m.capabilities.preCardSession === true;
    if (!(localPage ? TEST_ONLY_ORIGIN : HTTPS_ORIGIN).test(m.checkoutOrigin)) problems.push(`${m.key}: checkout origin must be an https origin`);
    problems.push(...accountSetupProblems(m));
    // Task 9.3: an adapter's own amount range is positive and not empty.
    if (m.amountRange && !(m.amountRange.minMinor > 0n && m.amountRange.minMinor <= m.amountRange.maxMinor)) problems.push(`${m.key}: amount range must be positive and not empty`);
    problems.push(...cardFieldsProblems(m));
    problems.push(...eventlessManifestProblems(m));
    problems.push(...instantManifestProblems(m));
    problems.push(...embeddedManifestProblems(m));
    if (m.status === 'verified') {
      if (m.testOnly) problems.push(`${m.key}: a test-only adapter cannot be verified`);
      if (!m.evidence || !/^docs\/done\/[\w.-]+\.md$/.test(m.evidence)) problems.push(`${m.key}: verified without sandbox evidence (docs/done/…)`);
      else if (repoRoot) {
        const p = join(repoRoot, m.evidence);
        if (!existsSync(p)) problems.push(`${m.key}: evidence file ${m.evidence} does not exist`);
        else if (!hasSandboxEvidence(readFileSync(p, 'utf8'), m.key)) problems.push(`${m.key}: evidence file does not record a test:sandbox run`);
      }
    }
  }
  return problems;
}

/** Task 20.1: wallets need the site's domain verified with the provider (Oscar's step), so they are never embedded yet. */
const NEVER_EMBEDDED: readonly string[] = ['apple_pay', 'google_pay'];

/**
 * Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 7): `embeddedCheckout` names a known component and
 * a non-empty list of the adapter's own methods, never a wallet; the simulator's component (a same-origin frame of ours,
 * the written exception to "payment scripts come from the provider") only for a test-only adapter; never with
 * `preCardSession` (that page is already ours).
 */
export function embeddedManifestProblems(m: AdapterManifest): string[] {
  const e = m.capabilities.embeddedCheckout;
  if (!e) return [];
  const problems: string[] = [];
  if (!(EMBEDDED_COMPONENTS as readonly string[]).includes(e.component)) problems.push(`${m.key}: unknown embedded component ${String(e.component)}`);
  if (e.methods.length === 0) problems.push(`${m.key}: embedded checkout needs at least one method`);
  for (const method of e.methods) {
    if (!m.methods.includes(method)) problems.push(`${m.key}: embedded method ${method} is not one of its methods`);
    if (NEVER_EMBEDDED.includes(method)) problems.push(`${m.key}: ${method} cannot be embedded until the domain is verified`);
  }
  if (new Set(e.methods).size !== e.methods.length) problems.push(`${m.key}: embedded methods must be unique`);
  if (e.component === 'simulator' && !m.testOnly) problems.push(`${m.key}: the simulator's embedded component is for a test-only adapter`);
  if (m.capabilities.preCardSession) problems.push(`${m.key}: a card session page cannot declare embedded checkout`);
  // Task 20.3 (plan 20.3, section 1): a provider's component mounts with a key the gateway designs for the browser.
  const browserKeys = (m.account?.fields ?? []).filter((f) => f.exposure === 'embedded_page');
  if (e.component !== 'simulator' && browserKeys.length !== 1) problems.push(`${m.key}: an embedded provider component needs exactly one embedded_page key`);
  return problems;
}

/** Task 20.1: whether the adapter pays this method inside the site (the core asks for it only then). */
export function embedsMethod(m: AdapterManifest | undefined, method: string): boolean {
  return !!m?.capabilities.embeddedCheckout?.methods.includes(method as never);
}

const FIELD_KEY = /^[a-z][A-Za-z0-9]{1,40}$/;

/**
 * Task 4.4 (plan 4.4, sections 5.1, 5.2 and 18 M1): hosted card fields have https origins without paths and a script
 * under one of them; `preCardSession` needs them; a browser-exposed key needs them too, and there is at most one;
 * `refundEventOurId` only comes with `preCardSession`.
 */
export function cardFieldsProblems(m: AdapterManifest): string[] {
  const problems: string[] = [];
  const f = m.cardFields;
  if (f) {
    const origins = [...f.frameOrigins, ...f.challengeOrigins.test, ...f.challengeOrigins.live];
    if (f.frameOrigins.length === 0) problems.push(`${m.key}: card fields need a frame origin`);
    for (const o of origins) if (!HTTPS_ORIGIN.test(o)) problems.push(`${m.key}: card field origin ${o} must be an https origin`);
    if (!f.frameOrigins.some((o) => f.scriptUrl.startsWith(`${o}/`))) problems.push(`${m.key}: card field script must be served from a frame origin`);
  }
  if (m.capabilities.preCardSession && !f) problems.push(`${m.key}: preCardSession needs card fields`);
  if (m.capabilities.refundEventOurId && !m.capabilities.preCardSession) problems.push(`${m.key}: refundEventOurId needs preCardSession`);
  const exposed = (m.account?.fields ?? []).filter((x) => x.exposure !== undefined);
  if (exposed.some((x) => x.exposure === 'card_page') && !f) problems.push(`${m.key}: a browser-exposed key needs card fields`);
  if (exposed.length > 1) problems.push(`${m.key}: at most one browser-exposed key`);
  // Task 20.3 (plan 20.3, section 1): the embedded component's key only with a provider's embedded component.
  const e = m.capabilities.embeddedCheckout;
  for (const x of exposed) {
    if (x.exposure === 'embedded_page') {
      if (!e || e.component === 'simulator') problems.push(`${m.key}: an embedded_page key needs a provider's embedded checkout`);
    } else if (x.exposure !== 'card_page') problems.push(`${m.key}: unknown exposure of ${x.key}`);
  }
  // Only the embedded component's key may be left out of a new account: never a secret.
  for (const x of m.account?.fields ?? []) if (x.optional !== undefined && (x.optional !== true || x.exposure !== 'embedded_page')) problems.push(`${m.key}: only an embedded_page key may be optional (${x.key})`);
  return problems;
}

/**
 * Whether `source` compiles and is anchored at both ends for every alternative: `^a|b$` is not (its `b$` alternative
 * matches anywhere before the end), so a `|` outside any group or character class is refused (plan 4.1, review).
 */
export function anchoredPattern(source: string): boolean {
  if (!source.startsWith('^') || !source.endsWith('$') || source.endsWith('\\$')) return false;
  try {
    new RegExp(source);
  } catch {
    return false;
  }
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '|' && depth === 0) return false;
  }
  return true;
}

function sampleProblems(key: string, label: string, pattern: string, samples: { valid: string; rejected: readonly string[] } | undefined): string[] {
  if (!samples || typeof samples.valid !== 'string' || !Array.isArray(samples.rejected) || samples.rejected.length === 0) return [`${key}: ${label} needs a valid sample and at least one rejected sample`];
  const re = new RegExp(pattern);
  const out: string[] = [];
  if (!re.test(samples.valid)) out.push(`${key}: the valid sample of ${label} does not match its pattern`);
  for (const r of samples.rejected) if (re.test(r)) out.push(`${key}: a rejected sample of ${label} matches its pattern`);
  return out;
}

/** The account descriptor of a manifest (plan 4.1, section 2): unique field keys, anchored patterns, a secret source. */
export function accountSetupProblems(m: AdapterManifest): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  const setup = m.account;
  if (!setup) return [`${m.key}: no account descriptor`];
  for (const f of [...setup.fields, ...(setup.generated ?? [])]) {
    if (!FIELD_KEY.test(f.key)) problems.push(`${m.key}: credential key ${f.key} is not a plain name`);
    if (keys.has(f.key)) problems.push(`${m.key}: duplicate credential key ${f.key}`);
    keys.add(f.key);
  }
  for (const f of setup.fields) {
    if (!anchoredPattern(f.pattern)) problems.push(`${m.key}: pattern of ${f.key} must compile and be anchored`);
    else problems.push(...sampleProblems(m.key, f.key, f.pattern, f.samples));
  }
  for (const g of setup.generated ?? []) if (!/^[a-z0-9_]{1,20}$/.test(g.prefix)) problems.push(`${m.key}: prefix of ${g.key} is not plain`);
  if (setup.webhookSecret.source === 'entered') {
    if (!anchoredPattern(setup.webhookSecret.pattern)) problems.push(`${m.key}: webhook secret pattern must compile and be anchored`);
    else problems.push(...sampleProblems(m.key, 'the webhook secret', setup.webhookSecret.pattern, setup.webhookSecret.samples));
  }
  return problems;
}

/**
 * Task 9.1 (plan docs/plans/9.1-eway.md, sections 4.2 and 20 M1, M6): `gatewayEvents: 'none'` only for a key of the
 * closed list; no prepared webhooks, no refund-event ids, a generated webhook secret; and never `verified` without both
 * reconciliation (activity or settlements) and disputes, which are what replace events for money moved without us.
 */
export function eventlessManifestProblems(m: AdapterManifest): string[] {
  const problems: string[] = [];
  if (m.capabilities.gatewayEvents === undefined) return problems;
  if (m.capabilities.gatewayEvents !== 'none') problems.push(`${m.key}: unknown gatewayEvents value`);
  if (!EVENTLESS_ADAPTER_KEYS.includes(m.key)) problems.push(`${m.key}: gatewayEvents none is not allowed for this adapter`);
  if (m.capabilities.refundEventOurId) problems.push(`${m.key}: refundEventOurId without events`);
  if (m.account.webhookSecret.source !== 'generated') problems.push(`${m.key}: an adapter without events has a generated webhook secret`);
  const reconciles = m.capabilities.reconciliation?.activity === true || m.capabilities.reconciliation?.settlements === true;
  if (m.status === 'verified' && (!reconciles || m.capabilities.disputes !== 'events')) problems.push(`${m.key}: verified without events needs reconciliation and disputes`);
  return problems;
}

/** Task 9.1 (plan 9.1, 20 M1): what only the provider object tells: an eventless adapter has no signature headers. */
export function eventlessProviderProblems(a: PaymentProvider): string[] {
  if (a.manifest.capabilities.gatewayEvents !== 'none') return [];
  const problems: string[] = [];
  if (a.signatureHeaders.length > 0) problems.push(`${a.manifest.key}: signature headers without events`);
  if (typeof a.prepareWebhook === 'function') problems.push(`${a.manifest.key}: prepareWebhook without events`);
  return problems;
}

/** A provider declares preCardSession exactly when it is a CardSessionProvider (plan 4.4, 18 M1). */
export function preCardSessionProblems(a: PaymentProvider): string[] {
  const declares = a.manifest.capabilities.preCardSession === true;
  const isCardSession = a instanceof CardSessionProvider;
  if (declares && !isCardSession) return [`${a.manifest.key}: preCardSession without CardSessionProvider`];
  if (!declares && isCardSession) return [`${a.manifest.key}: CardSessionProvider without preCardSession`];
  if (isCardSession && a.gateway.manifest.capabilities.preCardSession) return [`${a.manifest.key}: a gateway manifest declares preCardSession`];
  return [];
}

/** The adapters the API can use, from the static list in adapters/index.ts, checked when the API starts. */
export class PaymentAdapterRegistry {
  private readonly byKey = new Map<string, PaymentProvider>();

  constructor(adapters: readonly PaymentProvider[]) {
    const problems = manifestProblems(adapters.map((a) => a.manifest));
    // Task 4.5: an adapter that reads disputes must be able to ask the gateway for one.
    for (const a of adapters) if (a.manifest.capabilities.disputes === 'events' && typeof a.retrieveDispute !== 'function') problems.push(`${a.manifest.key}: declares disputes without retrieveDispute`);
    // Task 4.4 (plan 4.4, 18 M1): the marker of a session with no gateway counterpart belongs to CardSessionProvider only.
    for (const a of adapters) problems.push(...preCardSessionProblems(a));
    for (const a of adapters) problems.push(...eventlessProviderProblems(a));
    if (problems.length > 0) throw new AppError('payment_adapters_invalid', `Payment adapter manifests are invalid: ${problems.join('; ')}`);
    for (const a of adapters) this.byKey.set(a.manifest.key, a);
  }

  get(key: string): PaymentProvider | undefined {
    return this.byKey.get(key);
  }

  all(): PaymentProvider[] {
    return [...this.byKey.values()];
  }
}
