import { CARD_PAGE_FRAME_ORIGINS, EMBEDDED_PAGE_ORIGINS, SECURE_FIELDS_PAGE_ORIGINS } from '@mt/shared';
import { VIDEO_FRAME_ORIGINS } from './race-media';

/**
 * Task 8.5 (S-03): the page Content-Security-Policy, set by proxy.ts on every page so each route has one source for it.
 *
 * Pages that are rendered on every request (the staff panel and the customer pages that read the session cookie) get a
 * per-request nonce with 'strict-dynamic': only scripts Next.js itself marked with the nonce run. Static and incremental
 * pages are built once and served to everyone, so they cannot carry a per-request nonce without becoming dynamic
 * (against .claude/rules/web.md); they keep 'unsafe-inline' for scripts as the realistic minimum, and the rest of the
 * policy still blocks foreign scripts, plugins, framing, <base> hijacking and sending data to other sites.
 * Task 4.4: the card page of a card session (`/pay/card/…`) also allows the gateway's hosted fields: its script (the
 * page's own nonced code inserts it, which 'strict-dynamic' trusts; the host is listed for browsers without CSP3) and
 * its iframes. Only on that route; every other page keeps `frame-src 'none'`.
 * Task 9.1: eWAY's Secure Fields page (`/pay/secure-fields/…`) has its own list, eWAY's origins only, so neither card
 * page allows the other gateway (plan docs/plans/9.1-eway.md, section 10.3; the bank's own 3-D Secure frame may need
 * more: plan 20 m11, left for a reviewed change after the sandbox run).
 * Task 20.1: the simulator's embedded payment page (`/pay/embedded/simulator/…`) frames our own origin only
 * (`frame-src 'self'`): the simulator's frame is served by the API through /api, has no script, and exists only in
 * development, test and ci. It is the written exception to "a payment script is always loaded from the provider's origin"
 * (plan docs/plans/20.1-embedded-payment-common.md, section 8): it loads no script at all.
 * Task 20.3: Stripe's embedded Checkout page (`/pay/embedded/stripe/…`) allows Stripe's official origins only
 * (EMBEDDED_PAGE_ORIGINS.stripe, sources in docs/research/payment-providers.md): Stripe.js from js.stripe.com, its frames
 * and its API. Nothing of the other payment pages, and they nothing of it.
 * Task 15.2c: a race page (`/races/<slug>`, nothing below it) may frame the two video players, YouTube's no-cookie host and
 * Vimeo's player, and nothing else; a player is only put in the page after the person presses play. The allowance does not
 * depend on catalogue.video_embeds (the proxy reads no flags): with the flag off the API returns no video, so it is unused.
 */
/**
 * Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 4): the payment pages, one kind per route, each
 * with its own origins and nothing of the others'. Chosen by path only (`paymentPage`), never from data.
 */
export type PaymentPageKind = 'card' | 'secure_fields' | 'embedded_simulator' | 'embedded_stripe';

/** The origins of each payment page's policy, by directive. Card and Secure Fields keep exactly their task 4.4/9.1 lists. */
export const PAYMENT_PAGE_ORIGINS: Readonly<Record<PaymentPageKind, { script: readonly string[]; frame: readonly string[]; connect: readonly string[] }>> = {
  card: { script: CARD_PAGE_FRAME_ORIGINS, frame: CARD_PAGE_FRAME_ORIGINS, connect: [] },
  secure_fields: { script: SECURE_FIELDS_PAGE_ORIGINS, frame: SECURE_FIELDS_PAGE_ORIGINS, connect: SECURE_FIELDS_PAGE_ORIGINS },
  embedded_simulator: EMBEDDED_PAGE_ORIGINS.simulator,
  embedded_stripe: EMBEDDED_PAGE_ORIGINS.stripe,
};

export function contentSecurityPolicy(opts: { nonce?: string; dev: boolean; cardFields?: boolean; secureFields?: boolean; raceVideos?: boolean; paymentPage?: PaymentPageKind | null }): string {
  const script = opts.nonce ? [`'self'`, `'nonce-${opts.nonce}'`, `'strict-dynamic'`] : [`'self'`, `'unsafe-inline'`];
  // `cardFields` and `secureFields` are the task 4.4/9.1 options, kept as the same as their payment page.
  const kind: PaymentPageKind | null = opts.paymentPage ?? (opts.secureFields === true ? 'secure_fields' : opts.cardFields === true ? 'card' : null);
  // A payment page's origins only with a nonce: without one it is never a payment page (`frame-src 'none'`).
  const page = kind && opts.nonce ? PAYMENT_PAGE_ORIGINS[kind] : null;
  if (page) script.push(...page.script);
  // The development server evaluates code and talks to its hot-reload socket; a production build needs neither.
  if (opts.dev) script.push(`'unsafe-eval'`);
  return [
    `default-src 'self'`,
    `script-src ${script.join(' ')}`,
    `style-src 'self' 'unsafe-inline'`,
    // Content images are https addresses chosen by staff (task 8.1); placeholders are local or data: URIs.
    `img-src 'self' https: data: blob:`,
    `font-src 'self'`,
    // Task 9.1 (plan 9.1, section 10.3): eWAY's page may call eWAY's origins from its own scripts; no other page does.
    `connect-src 'self'${page && page.connect.length > 0 ? ` ${page.connect.join(' ')}` : ''}${opts.dev ? ' ws: wss:' : ''}`,
    page ? `frame-src ${page.frame.join(' ')}` : opts.raceVideos === true ? `frame-src ${VIDEO_FRAME_ORIGINS.join(' ')}` : `frame-src 'none'`,
    `frame-ancestors 'none'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `manifest-src 'self'`,
    `worker-src 'self' blob:`,
  ].join('; ');
}

/**
 * Task 22.6: the HTML 404 answers under `/_next` and `/api` that are neither a build file nor the API proxy. The page reads
 * without scripts, so none runs. Task 23.10: also the answer to a form sent before the page's scripts loaded.
 */
export const NOT_FOUND_POLICY = [
  `default-src 'self'`,
  `script-src 'none'`,
  `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data:`,
  `font-src 'self'`,
  `frame-src 'none'`,
  `frame-ancestors 'none'`,
  `object-src 'none'`,
  `base-uri 'none'`,
  `form-action 'self'`,
].join('; ');

/** Paths (without a language prefix) rendered on every request: they get the nonce policy. */
const DYNAMIC_PAGES = [/^\/admin(\/.*)?$/, /^\/account$/, /^\/account\/bookings\/.+$/, /^\/trips\/requests\/.+$/, /^\/quotes\/.+$/, /^\/waitlist\/.+$/, /^\/checkout\/.+$/, /^\/pay\/card\/[^/]+$/, /^\/pay\/secure-fields\/[^/]+$/, /^\/pay\/embedded\/simulator\/[^/]+$/, /^\/pay\/embedded\/stripe\/[^/]+$/];
/** Task 4.4: the card page, whose policy also allows the gateway's hosted fields. */
const CARD_PAGE = /^\/pay\/card\/[^/]+$/;

export function usesCardFields(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  return CARD_PAGE.test(p);
}

/** Task 9.1: eWAY's Secure Fields page, whose policy allows eWAY's origins only. */
const SECURE_FIELDS_PAGE = /^\/pay\/secure-fields\/[^/]+$/;

export function usesSecureFields(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  return SECURE_FIELDS_PAGE.test(p);
}
/** Task 20.1: the simulator's embedded payment page, whose policy frames our own origin only (`frame-src 'self'`). */
const EMBEDDED_SIMULATOR_PAGE = /^\/pay\/embedded\/simulator\/[^/]+$/;

export function usesEmbeddedSimulator(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  return EMBEDDED_SIMULATOR_PAGE.test(p);
}

/** Task 20.3: Stripe's embedded Checkout page, whose policy allows Stripe's origins only. */
const EMBEDDED_STRIPE_PAGE = /^\/pay\/embedded\/stripe\/[^/]+$/;

export function usesEmbeddedStripe(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  return EMBEDDED_STRIPE_PAGE.test(p);
}

/** Task 20.1: which payment page a path is, if any (one kind per route; the proxy reads no data). */
export function paymentPage(pathWithoutLocale: string): PaymentPageKind | null {
  if (usesCardFields(pathWithoutLocale)) return 'card';
  if (usesSecureFields(pathWithoutLocale)) return 'secure_fields';
  if (usesEmbeddedSimulator(pathWithoutLocale)) return 'embedded_simulator';
  if (usesEmbeddedStripe(pathWithoutLocale)) return 'embedded_stripe';
  return null;
}

/** Task 15.2c: a race page, the only page that may frame a video player. Not `/races`, nor `/races/<slug>/build|request`. */
const RACE_PAGE = /^\/races\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function usesRaceVideos(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  return RACE_PAGE.test(p);
}

/** Panel pages that are built once (no session yet): the static policy. */
const STATIC_ADMIN = /^\/admin\/(sign-in|enrol)\/?$/;

export function usesNonce(pathWithoutLocale: string): boolean {
  const p = pathWithoutLocale.length > 1 ? pathWithoutLocale.replace(/\/$/, '') : pathWithoutLocale;
  if (STATIC_ADMIN.test(p)) return false;
  return DYNAMIC_PAGES.some((r) => r.test(p));
}

/** 16 random bytes, base64: a fresh nonce for one response. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
