// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 9): a gateway's event about a payment embedded in
// our site can carry the secret the gateway gives the customer's browser (a session's `client_secret`). The rule of phase
// 20 is that this secret is not written to our records, so the stored copy of such an event has every string value of a
// member named in BROWSER_SECRET_KEYS replaced by `null`, and nothing else changes: every other byte stays as received
// (no JSON.parse/JSON.stringify round trip, which would rewrite decimal amounts and large integers). The signature is
// always checked on the body as received, before this runs; the hash of that body is stored next to the copy.

/** A closed list. Matched against decoded member names, at any depth. */
export const BROWSER_SECRET_KEYS: readonly string[] = ['client_secret'];

/**
 * Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 16, point 1): adapters that do not embed anything but may
 * receive the events of an account that does. Stripe's pay-later adapter can share its Stripe account with the card one
 * (docs/adding-a-payment-adapter.md, "Stripe pago aplazado"), so a `checkout.session.*` event of an embedded card session
 * can reach its endpoint. A closed list in code, not a manifest flag, so the manifests (and their pinned hashes) stay as
 * they are; a test requires every adapter on Stripe's checkout origin to be covered.
 */
export const BROWSER_SECRET_FAMILY_KEYS: readonly string[] = ['stripe_bnpl'];

/** Whether the stored copy of this adapter's events goes without browser secrets (with the hash of the original). */
export function redactsBrowserSecrets(manifest: { key: string; capabilities: { embeddedCheckout?: unknown } } | undefined): boolean {
  if (!manifest) return false;
  return manifest.capabilities.embeddedCheckout !== undefined || BROWSER_SECRET_FAMILY_KEYS.includes(manifest.key);
}

export type Redaction =
  /** Nothing to remove: store the body as received. */
  | { kind: 'none' }
  /** `body` is the body with `count` secret values replaced by null. */
  | { kind: 'redacted'; body: Buffer; count: number }
  /** The body could not be redacted safely (not UTF-8, not JSON, or the check failed): store it as received and tell staff. */
  | { kind: 'unsafe' };

const WS = new Set([' ', '\t', '\n', '\r']);

/** The end (index after the closing quote) of the JSON string starting at `start` (a quote), or -1. */
function stringEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"') return i + 1;
  }
  return -1;
}

function skipWs(text: string, i: number): number {
  while (i < text.length && WS.has(text[i]!)) i++;
  return i;
}

/** Sets to null every string value of a secret member, in a parsed JSON value (the check's expectation). */
function nullSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(nullSecrets);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = BROWSER_SECRET_KEYS.includes(k) && typeof x === 'string' ? null : nullSecrets(x);
    return out;
  }
  return v;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameJson(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object);
    const kb = Object.keys(b as object);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/**
 * Replaces the string value of every member named in BROWSER_SECRET_KEYS with `null`. A value that is not a string
 * (already null, a number, an object) is left alone. The result is checked: parsed, it must equal the parsed original with
 * those values set to null; otherwise `unsafe`.
 */
export function redactBrowserSecrets(raw: Buffer): Redaction {
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) return { kind: 'unsafe' };
  let original: unknown;
  try {
    original = JSON.parse(text);
  } catch {
    return { kind: 'unsafe' };
  }
  const spans: Array<[number, number]> = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '"') {
      i++;
      continue;
    }
    const end = stringEnd(text, i);
    if (end < 0) return { kind: 'unsafe' };
    const colon = skipWs(text, end);
    if (text[colon] === ':') {
      let name: unknown;
      try {
        name = JSON.parse(text.slice(i, end));
      } catch {
        return { kind: 'unsafe' };
      }
      const valueStart = skipWs(text, colon + 1);
      if (typeof name === 'string' && BROWSER_SECRET_KEYS.includes(name) && text[valueStart] === '"') {
        const valueEnd = stringEnd(text, valueStart);
        if (valueEnd < 0) return { kind: 'unsafe' };
        spans.push([valueStart, valueEnd]);
        i = valueEnd;
        continue;
      }
    }
    // A member name or a string value: skipped whole, so text inside a string is never read as JSON.
    i = end;
  }
  if (spans.length === 0) return { kind: 'none' };
  let out = '';
  let at = 0;
  for (const [s, e] of spans) {
    out += `${text.slice(at, s)}null`;
    at = e;
  }
  out += text.slice(at);
  try {
    if (!sameJson(JSON.parse(out), nullSecrets(original))) return { kind: 'unsafe' };
  } catch {
    return { kind: 'unsafe' };
  }
  return { kind: 'redacted', body: Buffer.from(out, 'utf8'), count: spans.length };
}
