import { externalLocation } from '@mt/shared/redirects';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { NOT_FOUND_POLICY, contentSecurityPolicy, newNonce, paymentPage, usesNonce, usesRaceVideos } from '@/lib/csp';
import { REDIRECTS_FRESH_MS, findRedirect, loadRedirects } from '@/lib/redirects';
import { routeLocale } from '@/lib/locale-routing';
import { formNotSentPath, isFormPost } from '@/lib/form-not-sent-path';
import { DEFAULT_LOCALE, LOCALE_COOKIE, localePath, splitLocale } from '@/lib/locales';
import { PROXY_MAX_AGE_MS, loadSiteLocales } from '@/lib/site-locales';

/** No page has this address: a rewrite here is the site's own 404 page with a 404 status (task 12.1). */
export const LOCALE_OFF_PATH = `/${DEFAULT_LOCALE}/_locale-not-served`;

/** A page load by the browser itself, as opposed to the framework's own fetches for a client-side navigation or a prefetch. */
const isNavigation = (request: NextRequest): boolean =>
  !request.headers.has('rsc') && !request.headers.has('next-router-prefetch') && (request.headers.get('sec-fetch-dest') ?? 'document') === 'document';

const YEAR_SECONDS = 60 * 60 * 24 * 365;
const isAdmin = (pathname: string): boolean => pathname === '/admin' || pathname.startsWith('/admin/');

/**
 * Task 8.5 (S-03): the page Content-Security-Policy. A dynamic page gets a fresh nonce, passed to Next.js in the request
 * headers (it then marks its own scripts with it) and sent in the response; any other page gets the static policy.
 */
function security(request: NextRequest, pathWithoutLocale: string): { csp: string; requestHeaders?: Headers } {
  const dev = process.env.NODE_ENV !== 'production';
  if (!usesNonce(pathWithoutLocale)) return { csp: contentSecurityPolicy({ dev, raceVideos: usesRaceVideos(pathWithoutLocale) }) };
  // Task 20.1: one payment page kind per route (card, Secure Fields, embedded simulator), each with only its own origins.
  const csp = contentSecurityPolicy({ nonce: newNonce(), dev, paymentPage: paymentPage(pathWithoutLocale) });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('content-security-policy', csp);
  return { csp, requestHeaders };
}

const withCsp = (res: NextResponse, csp: string): NextResponse => {
  res.headers.set('Content-Security-Policy', csp);
  return res;
};

/**
 * Three jobs on every page request. First, the page Content-Security-Policy (above). Second, the redirects staff manage
 * in the content manager, so a moved page keeps its visitors without a deploy (matched on the address without its
 * language prefix; the target keeps the language). Third, languages: the default language has no prefix in its
 * address, so its pages are served from `/en-AU/...` underneath, and the other enabled languages are served at their
 * own prefix (see `locale-routing.ts`); a language switched off in the panel is a 404. The staff panel gets only the first.
 * Before all that, a form the browser submitted by itself gets its explanation (task 23.10).
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // The matcher lets the build files and the API proxy by; what else is under these prefixes is a 404 page (task 22.6).
  // No redirects or languages here, only its policy.
  if (pathname === '/api' || pathname === '/_next' || pathname.startsWith('/_next/')) return withCsp(NextResponse.next(), NOT_FOUND_POLICY);
  const { locale: prefixed, rest } = splitLocale(pathname);
  // Task 23.10: a form the browser submitted by itself, because the page's script had not loaded. No page takes one: the
  // answer explains it, reads nothing of the form and runs no script, so it has the policy without any.
  if (isFormPost(request)) {
    const url = new URL(request.nextUrl.href);
    url.pathname = formNotSentPath(prefixed ?? DEFAULT_LOCALE, rest);
    url.search = '';
    return withCsp(NextResponse.rewrite(url), NOT_FOUND_POLICY);
  }
  const { csp, requestHeaders } = security(request, isAdmin(pathname) ? pathname : rest);
  const next = () => withCsp(requestHeaders ? NextResponse.next({ request: { headers: requestHeaders } }) : NextResponse.next(), csp);
  if (isAdmin(pathname) || (request.method !== 'GET' && request.method !== 'HEAD')) return next();

  const hit = findRedirect(await loadRedirects(), rest, search);
  if (hit) {
    const to = hit.location.startsWith('/') ? new URL(prefixed ? localePath(hit.location, prefixed) : hit.location, request.url) : externalLocation(hit.location);
    const redirect = NextResponse.redirect(to, hit.status);
    // Without this a browser may keep a 301 or 308 for good, and go on following it after staff change it or a race takes the
    // address back. Kept no longer than the list itself.
    redirect.headers.set('Cache-Control', `max-age=${REDIRECTS_FRESH_MS / 1000}`);
    return redirect;
  }
  // Task 12.1: the languages switched on in the panel, at most 30 seconds old (the purge route makes it immediate).
  const enabled = await loadSiteLocales({ maxAgeMs: PROXY_MAX_AGE_MS });
  const route = routeLocale(pathname, request.cookies.get(LOCALE_COOKIE)?.value, enabled);
  if (route.kind === 'pass') return next();
  let res: NextResponse;
  if (route.kind === 'notFound') {
    // A language switched off: never the HTML generated while it was on. Not stored by any shared cache, so switching it
    // back on shows at once.
    const url = new URL(request.nextUrl.href);
    url.pathname = LOCALE_OFF_PATH;
    res = withCsp(requestHeaders ? NextResponse.rewrite(url, { request: { headers: requestHeaders } }) : NextResponse.rewrite(url), csp);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }
  if (route.kind === 'redirect') {
    res = NextResponse.redirect(new URL(`${route.to}${search}`, request.url), 308);
  } else {
    const url = new URL(request.nextUrl.href);
    url.pathname = route.to;
    res = withCsp(requestHeaders ? NextResponse.rewrite(url, { request: { headers: requestHeaders } }) : NextResponse.rewrite(url), csp);
  }
  // Only a person navigating to a page chooses a language. The framework's background fetches (prefetching a link, loading a
  // route's data) must not: one still in flight after a switch would put the old language back.
  if (route.remember && isNavigation(request)) res.cookies.set(LOCALE_COOKIE, route.remember, { path: '/', maxAge: YEAR_SECONDS, sameSite: 'lax', httpOnly: true, secure: request.nextUrl.protocol === 'https:' });
  // With more than one language, the same address can differ by the remembered choice: shared caches must not mix them up.
  if (enabled.length > 1) res.headers.append('Vary', 'Cookie');
  return res;
}

export const config = {
  // Everything except the API proxy (`/api/<something>`), build files and the image optimiser, race images and the files listed by name. A dot in an address does not
  // make it a file: `[ref]`, `[reference]` and `[id]` pages take any last segment, and each page needs its policy (task
  // 22.6). A new file served as it is (public/, or a metadata file in src/app) is added here; proxy-matcher.test.ts checks.
  // The panel is included for its Content-Security-Policy only (task 8.5).
  matcher: ['/((?!api/.|_next/static/.|_next/image$|media/.|(?:robots\\.txt|sitemap\\.xml|docs/api/openapi\\.json|admin/api-docs/openapi\\.json)$).*)'],
};
