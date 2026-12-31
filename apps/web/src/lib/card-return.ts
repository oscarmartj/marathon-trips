/**
 * Task 24.14: where the bank sends the customer's browser after card authentication, `GET /api/payments/card-sessions/<ref>/
 * authenticated`. The API reads the result and answers with a redirect to the page that shows the payment; whatever goes
 * wrong on the way, the browser always ends on a page of this site (docs/plans/24.14-card-authentication-return.md).
 */
import { CARD_SESSION_REF_PATTERN } from '@mt/shared';
import { apiBase, apiUrl, forwardHeaders, trustedHops } from './api-proxy';
import { isBookingReference } from './checkout';
import { siteUrl } from './site';

/** With no booking in the address, this page says how to find it and to check it before paying again. */
const FALLBACK = '/payments/return';
/** Longer than the API waits for the gateway (10 s). Giving up only ends the wait: the API finishes on its own. */
const TIMEOUT_MS = 20_000;
const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];

/** The session reference (of any shape) if this is that address; null for every other. */
export const cardReturnRef = (path: readonly string[]): string | null =>
  path.length === 4 && path[0] === 'payments' && path[1] === 'card-sessions' && path[3] === 'authenticated' ? path[2]! : null;

/**
 * Always a path written here, never the API's own text: one of the two pages the API sends a customer back to, and only if
 * its address is on this site's origin. Null for anything else.
 */
export function cardReturnTarget(location: string | null, origin: string = siteUrl()): string | null {
  if (location === null || !URL.canParse(location, origin)) return null;
  const url = new URL(location, origin);
  if (url.origin !== origin || url.username || url.password) return null;
  if (url.pathname === '/pay/return') return '/pay/return';
  const ref = url.searchParams.get('ref');
  return url.pathname === '/payments/return' && isBookingReference(ref) ? `/payments/return?ref=${ref}` : null;
}

/** 303 whatever the API's status was: the browser follows it with a GET and never keeps it. */
const goTo = (location: string): Response =>
  new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' } });

/** The browser gets a redirect either way, so the server's log is where a failure shows. Never the reference or the token. */
function fallback(reason: 'api_unavailable' | 'timeout' | 'location_refused' | 'bad_reference' | 'method' | `status_${number}`): Response {
  console.warn(`Card authentication return: fallback page shown (${reason})`);
  return goTo(FALLBACK);
}

export async function cardReturn(req: Request, ref: string, { timeoutMs = TIMEOUT_MS } = {}): Promise<Response> {
  // Link scanners send HEAD: it must not spend one of the session's few verifications.
  if (req.method === 'HEAD') return goTo(FALLBACK);
  if (req.method !== 'GET') return fallback('method');
  const url = CARD_SESSION_REF_PATTERN.test(ref) ? apiUrl(apiBase(), ['payments', 'card-sessions', ref, 'authenticated'], new URL(req.url).search) : null;
  if (!url) return fallback('bad_reference');
  // The customer's address counts for the API's limit on this route. It takes no session and no key, so neither is sent.
  const headers = forwardHeaders(req.headers, trustedHops());
  headers.delete('cookie');
  headers.delete('authorization');
  const signal = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, { headers, method: 'GET', redirect: 'manual', cache: 'no-store', signal });
  } catch {
    return fallback(signal.aborted ? 'timeout' : 'api_unavailable');
  }
  await res.body?.cancel().catch(() => undefined);
  if (!REDIRECTS.includes(res.status)) return fallback(`status_${res.status}`);
  const target = cardReturnTarget(res.headers.get('location'));
  return target ? goTo(target) : fallback('location_refused');
}
