// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, sections 3 and 4): pure helpers of the embedded payment
// page, tested without a browser. Types only from @mt/shared, so the validation library stays out of the bundle. The
// page shows what the API returns and never computes an amount or says a payment was received.
import type { EmbeddedComponent, PaymentPlanView } from '@mt/shared';

/** What the server render decides from the GET of the payment plan (it never POSTs: no CSRF, no gateway call). */
export type EmbeddedPageDecision = 'show' | 'notFound' | 'signedOut' | 'notOpen';

export function embeddedPageDecision(component: EmbeddedComponent, answer: { status: number; plan?: Pick<PaymentPlanView, 'liveAttempt'> }): EmbeddedPageDecision {
  if (answer.status === 401 || answer.status === 403) return 'signedOut';
  if (answer.status !== 200 || !answer.plan) return 'notFound';
  const live = answer.plan.liveAttempt;
  if (!live) return 'notOpen';
  // A live attempt paid on another component's page, or on the provider's own page: not this page (HTTP 404).
  return live.embeddedComponent === component ? 'show' : 'notFound';
}

/**
 * The simulator frame's address from the read route, or null: only this site's origin and only under the simulator's
 * frame path, so the iframe can never be pointed anywhere else (review change 9).
 */
export function safeSimulatorFrame(url: unknown, here: string | undefined = typeof window === 'undefined' ? undefined : window.location.origin): string | null {
  if (typeof url !== 'string' || url.length > 2048 || !here) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== here || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!/^\/api\/payments\/simulator\/embedded\/[A-Za-z0-9_-]{16,512}$/.test(parsed.pathname)) return null;
  return parsed.toString();
}

/** Message key (under embeddedPage.errors) for an answer of the read route. Never "paid": the return page says that. */
export function embeddedPageErrorKey(status: number, code: string | undefined): string {
  if (status === 401) return 'signedOut';
  if (status === 404) return 'notFound';
  if (status === 429) return 'tooMany';
  if (status === 503) return 'unavailable';
  if (code === 'payment_not_open') return 'notOpen';
  if (code === 'payment_not_embedded') return 'notEmbedded';
  // Task 20.3: the page's component cannot be shown for this payment (no key to mount with).
  if (code === 'embedded_component_unavailable') return 'componentUnavailable';
  if (code === 'booking_payment_under_review') return 'underReview';
  if (code === 'booking_not_payable' || code === 'approval_expired' || code === 'nothing_to_pay') return 'notPayable';
  if (status === 409) return 'notAvailable';
  return 'generic';
}

// ---- Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 5): Stripe's embedded Checkout ----

const STRIPE_CLIENT_SECRET = /^[A-Za-z0-9_-]{16,512}$/;
const STRIPE_PUBLISHABLE_KEY = /^pk_test_[A-Za-z0-9]{10,250}$/;

/** What Stripe.js mounts with, from the read route's `mount`, or null if either value has another shape. */
export function safeStripeMount(mount: unknown): { clientSecret: string; publishableKey: string } | null {
  if (typeof mount !== 'object' || mount === null) return null;
  const m = mount as Record<string, unknown>;
  if (m.component !== 'stripe' || typeof m.clientSecret !== 'string' || typeof m.publishableKey !== 'string') return null;
  if (!STRIPE_CLIENT_SECRET.test(m.clientSecret) || !STRIPE_PUBLISHABLE_KEY.test(m.publishableKey)) return null;
  return { clientSecret: m.clientSecret, publishableKey: m.publishableKey };
}

/** The part of Stripe.js the page uses (docs.stripe.com/checkout/embedded/quickstart, read 2026-12-21). */
export interface StripeEmbeddedCheckout { mount(el: HTMLElement): void; destroy(): void }
export interface StripeJs { createEmbeddedCheckoutPage(opts: { fetchClientSecret: () => Promise<string> }): Promise<StripeEmbeddedCheckout> }
export type StripeFactory = (publishableKey: string) => StripeJs;

/**
 * Loads Stripe.js (from js.stripe.com only, by the caller's loader) and mounts the embedded Checkout in `container`.
 * The client secret goes to Stripe.js through `fetchClientSecret` and nowhere else: never into a URL, a request of ours,
 * storage or the page. Returns what unmounts it.
 */
export async function mountStripeCheckout(deps: { load: () => Promise<void>; stripe: () => StripeFactory | undefined; container: HTMLElement }, mount: { clientSecret: string; publishableKey: string }): Promise<() => void> {
  await deps.load();
  const factory = deps.stripe();
  if (typeof factory !== 'function') throw new Error('stripe.js missing');
  const checkout = await factory(mount.publishableKey).createEmbeddedCheckoutPage({ fetchClientSecret: () => Promise.resolve(mount.clientSecret) });
  checkout.mount(deps.container);
  return () => checkout.destroy();
}
