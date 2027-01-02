import { SITE_LOCALES } from './locales';
import { isSlug } from './slug';

/**
 * Task 21.5: what a redirect set up in the panel may start from and lead to. The single rule for both sides: the API refuses
 * to store a redirect that breaks it, and the web app refuses to apply one that is already stored. Only `./locales`
 * and `./slug` are imported, so the web proxy, which runs on every request, does not pull in zod.
 */

/** Pages that read a one-time token or a signed reference from the address: never redirected, and they never send a Referer. */
export const TOKEN_PAGES = ['/account/sign-in/verify', '/pay', '/pay/return', '/unsubscribe', '/alerts/confirm', '/alerts/unsubscribe'] as const;

/**
 * The first part of every address the application answers itself. A part reserves everything under it, so a new page under
 * one of these needs nothing here. A new top-level page does: `apps/web/src/lib/redirect-sources.test.ts` reads the real
 * routes of the web app and fails until its first part is on this list.
 *
 * Two routes can be redirected from, because their addresses are slugs staff may change and an old one has to lead somewhere:
 * `/pages/<slug>` (`pages` is left out below) and `/races/<slug>`, exactly that and nothing under it
 * (`isReservedRedirectSource`). The API also refuses the address of a race that exists.
 */
const APP_SEGMENTS: ReadonlySet<string> = new Set([
  'about', 'account', 'admin', 'alerts', 'api', 'checkout', 'contact', 'docs', 'faq', 'form-not-sent', 'health', 'legal', 'media', 'pay', 'payments', 'quotes', 'races', 'trips', 'unsubscribe', 'waitlist',
]);
/** Images the framework serves at the top level, with the suffix it may add to the name. */
const METADATA_IMAGE = /^(opengraph-image|twitter-image|apple-icon|icon)(-[a-z0-9]+)?$/;
const FILE = /\.[a-z0-9]{1,8}$/;
const LOCALES: ReadonlySet<string> = new Set(SITE_LOCALES.map((l) => l.toLowerCase()));

/** C0 and C1 control characters and DEL. Browsers drop some of them from an address, which changes what it means. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_DECODES = 5;

/** Percent-decoded until nothing changes, so an address encoded twice reads the same as a plain one. Null when it is malformed. */
function decoded(value: string): string | null {
  let current = value;
  for (let i = 0; i < MAX_DECODES; i++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (next === current) return current;
    current = next;
  }
  return null;
}

/**
 * The parts of a path as the most lenient reader would see them, without language prefixes; one slash at the end does not
 * count. Null when it cannot be read in one way only: a malformed or control character, a `?`, `#` or space (encoded, or it
 * would not be in the path), an empty part or a dot segment. No address of ours or worth redirecting has any of them.
 */
function canonicalParts(path: string): string[] | null {
  const plain = decoded(path);
  if (plain === null || CONTROL.test(plain) || /[\s?#]/.test(plain) || !/^[\\/]/.test(plain)) return null;
  const parts = plain.split(/[\\/]/).slice(1);
  if (parts[parts.length - 1] === '') parts.pop();
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  while (parts.length > 0 && LOCALES.has(parts[0]!.toLowerCase())) parts.shift();
  return parts;
}

/** The slug when the path is the address of a race page itself (`/races/<slug>`, encoded or not, in any language), else null. The slug must be one a race can have. */
export function raceSlugOfSource(path: string): string | null {
  const parts = canonicalParts(path);
  return parts?.length === 2 && parts[0] === 'races' && isSlug(parts[1]!) ? parts[1]! : null;
}

/** Whether a path belongs to the application (or cannot be read safely), so no redirect may start from it. */
export function isReservedRedirectSource(path: string): boolean {
  if (raceSlugOfSource(path) !== null) return false;
  const parts = canonicalParts(path)?.map((p) => p.toLowerCase());
  if (!parts || parts.length === 0 || FILE.test(parts[parts.length - 1]!)) return true;
  const first = parts[0]!;
  return APP_SEGMENTS.has(first) || /^[._]/.test(first) || METADATA_IMAGE.test(first);
}

/** Where a redirect leads: `external` is any address outside this site's own paths. */
export interface RedirectTarget { external: boolean }

/**
 * Reads a redirect's destination, or null when it is not allowed. Allowed: a path of this site, or an https address without
 * a user name or password. Refused, encoded or not: `//host`, backslashes, control characters, spaces and dot segments.
 */
export function parseRedirectTarget(target: string): RedirectTarget | null {
  if (CONTROL.test(target) || /[\s\\]/.test(target)) return null;
  if (target.startsWith('/')) {
    const path = decoded(target.split(/[?#]/, 1)[0]!);
    if (path === null || CONTROL.test(path) || path.includes('\\') || path.includes('//')) return null;
    return path.split('/').some((p) => p === '.' || p === '..') ? null : { external: false };
  }
  // The host is checked in the text too: URL parsing repairs `https:///host` and forgets an empty user name.
  if (!/^https:\/\/[^/?#@]+(?:[/?#]|$)/.test(target) || !URL.canParse(target)) return null;
  const url = new URL(target);
  return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '' ? { external: true } : null;
}

/**
 * The address to send for a destination outside the site, always with a fragment of its own. Without one, browsers carry the
 * fragment of the page the visitor asked for, which may hold a secret, over to the destination. An empty fragment would do
 * for the browser, but Next.js drops it from the header on its way out (redirects.spec.ts checks the real answer), so the
 * one used is `#top`, which HTML defines as the top of the page: where the visitor would land anyway.
 */
export function externalLocation(target: string): string {
  const url = new URL(target);
  if (url.hash === '') url.hash = 'top';
  return url.href;
}
