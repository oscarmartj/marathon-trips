// Task 8.5 (S-03): security headers. Next.js matches each rule against the original address and, for the same header,
// the last matching rule wins, so the rules for every page come first and the stricter ones for token pages after them.
// The Content-Security-Policy is not here: proxy.ts sets it on every page (a nonce on the dynamic ones), so each route
// has exactly one source for it. Nothing here applies to the API proxy under /api/*: it forwards the API's own, stricter
// headers. /api/uptime is the web app's own answer (task 24.6), so it gets the page headers and sets its policy itself.

import { TOKEN_PAGES } from '@mt/shared/redirects';

/** A language prefix, as `splitLocale` in src/lib/locales.ts reads it (`/es-ES/pay`). */
const LOCALE = ':locale([A-Za-z]{2,3}-[A-Za-z0-9]{2,8})';
const withLocale = (path) => [path, `/${LOCALE}${path}`];

export const PAGE_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // No page is meant to be framed; CSP frame-ancestors says the same to newer browsers.
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Task 9.x: hosted payment fields may need payment=(self "<gateway>") here.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

/** Pages that read a one-time token or a signed reference from the address: they never send a Referer (plan 4.1). The list is shared (task 21.5). */
export { TOKEN_PAGES };

export function headerRules() {
  const noReferrer = [{ key: 'Referrer-Policy', value: 'no-referrer' }];
  return [
    // Every address except the API proxy, the root included.
    { source: '/:path((?!api(?:/|$)).*)', headers: PAGE_HEADERS },
    { source: '/api/uptime', headers: PAGE_HEADERS },
    ...TOKEN_PAGES.flatMap(withLocale).map((source) => ({ source, headers: noReferrer })),
    { source: '/admin/enrol', headers: noReferrer },
  ];
}

/**
 * Task 15.2a: approved race images live at /media/<asset>/<file>. Without Caddy (pnpm dev, unit and e2e tests) the web app
 * passes /media to the API's development route; in staging and production Caddy answers /media from its read-only volume
 * before the web app is reached, and that API route is 404 there.
 */
export function mediaRewrites(apiBase = process.env.API_BASE_URL ?? 'http://localhost:4000') {
  return [{ source: '/media/:path*', destination: `${apiBase.replace(/\/$/, '')}/public/media/:path*` }];
}

/**
 * Task 18.1: the OpenAPI documents next to their pages. Both go through the same API proxy as every other call (src/app/api),
 * so the API alone decides who may read them: the public one while docs.public_api is on, the full one for staff with the
 * system monitor permission.
 */
export function apiDocsRewrites() {
  return [
    { source: '/docs/api/openapi.json', destination: '/api/docs/public/openapi.json' },
    { source: '/admin/api-docs/openapi.json', destination: '/api/admin/docs/openapi.json' },
  ];
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // Task 8.3: the 404 for an address that matches no page keeps the site's language, menu and footer (src/app/global-not-found.tsx).
  experimental: { globalNotFound: true },
  async headers() {
    return headerRules();
  },
  async rewrites() {
    return [...mediaRewrites(), ...apiDocsRewrites()];
  },
};
export default nextConfig;
