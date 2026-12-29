import { isReservedRedirectSource, parseRedirectTarget } from '@mt/shared/redirects';
import { apiBase } from './api-proxy';

/** A redirect staff set up in the content manager (apps/api/src/modules/content). */
export interface RedirectRule { fromPath: string; toPath: string; statusCode: number }

const ALLOWED_CODES: ReadonlySet<number> = new Set([301, 302, 307, 308]);

const normalise = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/**
 * The redirect for a path, or null. Trailing slashes do not matter; a rule that points at its own path is ignored. The rule the
 * API checks before it stores a redirect is checked again here (task 21.5), so a row stored before it, or by any other way,
 * never takes over a page of the application nor leads somewhere unsafe. Whether a public race now has the address of a
 * `/races/<slug>` rule is the one thing decided by the API, which leaves that rule out of the list.
 */
export function findRedirect(rules: readonly RedirectRule[], pathname: string, search = ''): { location: string; status: number } | null {
  if (isReservedRedirectSource(pathname)) return null;
  const path = normalise(pathname);
  const rule = rules.find((r) => r.fromPath === path);
  if (!rule || !ALLOWED_CODES.has(rule.statusCode)) return null;
  const target = rule.toPath;
  const parsed = parseRedirectTarget(target);
  if (!parsed) return null;
  if (!parsed.external && normalise(target.split(/[?#]/, 1)[0]!) === path) return null;
  // The visitor's query string travels with them inside the site, unless the target sets its own. It never leaves the site.
  // It goes before the target's fragment: after it, it would be part of the fragment.
  const hash = target.indexOf('#');
  const [address, fragment] = hash === -1 ? [target, ''] : [target.slice(0, hash), target.slice(hash)];
  const location = parsed.external || address.includes('?') || !search ? target : `${address}${search}${fragment}`;
  return { location, status: rule.statusCode };
}

/** How long the list is used before it is read again, and so how long a browser may keep a redirect that came from it (proxy.ts). */
export const REDIRECTS_FRESH_MS = 30_000;
const RETRY_MS = 10_000;
let cache: { rules: RedirectRule[]; until: number } | null = null;

/**
 * The enabled redirects, kept in memory for 30 seconds so most requests cost nothing (the proxy runs on every request, and
 * the framework's fetch cache does not apply there). When the API cannot be reached the last list stays in use and is
 * tried again in 10 seconds; with no list yet, no redirects apply.
 */
export async function loadRedirects(now = Date.now(), fetchFn: typeof fetch = fetch): Promise<RedirectRule[]> {
  if (cache && cache.until > now) return cache.rules;
  try {
    const res = await fetchFn(`${apiBase()}/content/redirects`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = (await res.json()) as { items?: RedirectRule[] };
    cache = { rules: Array.isArray(body.items) ? body.items : [], until: now + REDIRECTS_FRESH_MS };
  } catch {
    cache = { rules: cache?.rules ?? [], until: now + RETRY_MS };
  }
  return cache.rules;
}

/** For tests. */
export function resetRedirectCache(): void {
  cache = null;
}
