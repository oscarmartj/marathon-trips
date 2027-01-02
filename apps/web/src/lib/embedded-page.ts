// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, sections 3 and 4): pure helpers of the embedded payment
// page, tested without a browser. Types only from @mt/shared, so the validation library stays out of the bundle. The
// page shows what the API returns and never computes an amount or says a payment was received.
import { isBrowserSecret } from '@mt/shared/browser-secret';
import type { EmbeddedComponent, PaymentPlanView } from '@mt/shared';
import { isBookingReference } from './checkout';
import { isUnconfirmed } from './unanswered';

/** What the server render decides from the GET of the payment plan (it never POSTs: no CSRF, no gateway call). */
/** `elsewhere` (task 20.4): this page's payment was moved to the provider's own page, from another tab or by the fallback. */
export type EmbeddedPageDecision = 'show' | 'elsewhere' | 'notFound' | 'signedOut' | 'notOpen';

export function embeddedPageDecision(component: EmbeddedComponent, answer: { status: number; plan?: Pick<PaymentPlanView, 'liveAttempt'> }): EmbeddedPageDecision {
  if (answer.status === 401 || answer.status === 403) return 'signedOut';
  if (answer.status !== 200 || !answer.plan) return 'notFound';
  const live = answer.plan.liveAttempt;
  if (!live) return 'notOpen';
  // A live attempt paid on another component's page, or on the provider's own page: not this page (HTTP 404).
  if (live.embeddedComponent === component) return 'show';
  return live.hostedComponent === component ? 'elsewhere' : 'notFound';
}

// ---- Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3.2, 3.3 and 3.8) ----

/** The booking in the address of an embedded page (with or without a language prefix), or null. */
export function referenceInEmbeddedPath(pathname: string): string | null {
  const last = /\/pay\/embedded\/[a-z_]+\/([^/]+)\/?$/.exec(pathname)?.[1];
  return isBookingReference(last) ? last : null;
}

/** What the page can offer in a state. `provider`: the provider's own page; `retry`: load this page again. */
export type Way = 'provider' | 'transfer' | 'checkout' | 'retry' | 'result' | 'contact' | 'booking' | 'signIn';

const ALL: readonly Way[] = ['provider', 'transfer', 'checkout'];
/**
 * Every state of the page and what it offers. A payment on its way offers nothing that pays; one that ended, a new start
 * from checkout; anything that failed before or while mounting keeps every other way to pay (the API refuses, with its
 * reason, what cannot be). Keys: the states below, and the message keys of `embeddedPageErrorKey` and `startErrorKey`.
 */
export const WAYS: Readonly<Record<string, readonly Way[]>> = {
  // What the read route answered.
  mounted: ALL,
  pending: ['result'],
  // It waits for the customer but cannot be shown: its account takes no payments right now.
  stuck: [...ALL, 'contact'],
  settled: ['result'],
  ended: ['checkout', 'booking'],
  componentFailed: ['retry', ...ALL, 'contact'],
  componentUnavailable: [...ALL, 'contact'],
  notEmbedded: ALL,
  unavailable: ['retry', ...ALL],
  notAvailable: ['retry', ...ALL, 'contact'],
  network: ['retry'],
  tooMany: ['retry', ...ALL],
  generic: ['retry', ...ALL, 'contact'],
  notOpen: ['checkout', 'result'],
  notPayable: ['booking'],
  underReview: ['contact', 'booking'],
  // Task 22.2: we have a payment of theirs; nothing here starts another.
  beingChecked: ['contact', 'booking'],
  notFound: ['booking'],
  signedOut: ['signIn'],
  // What a start from this page answered (its own form is already closed: `retry` shows it again).
  'start.processing': ['result'],
  'start.waiting': ['checkout'],
  'start.closing': ['checkout', 'contact'],
  // No other payment can start; the one that waits may still be there, and its form with it.
  'start.instantUnavailable': ['retry', 'contact', 'booking'],
  'start.instantExpired': ['retry', 'contact', 'booking'],
  'start.unconfirmed': ['retry', 'contact'],
  // Asking again would be refused until it is closed (task 20.fix-2).
  'start.unconfirmed_expired': ['contact', 'booking'],
  'start.startLimit': ['retry', 'contact'],
  'start.terms_not_accepted': ['checkout'],
  'start.no_payment_method_available': ['retry', 'checkout', 'contact'],
  'start.provider_unavailable': ['retry', ...ALL],
  'start.payment_attempt_in_progress': ['retry', 'checkout', 'contact'],
  'start.underReview': ['contact', 'booking'],
  'start.beingChecked': ['contact', 'booking'],
  'start.approval_expired': ['booking'],
  'start.edition_closed': ['contact', 'booking'],
  'start.booking_not_payable': ['booking'],
  'start.nothing_to_pay': ['booking'],
  'start.signedOut': ['signIn'],
  'start.network': ['retry', ...ALL],
  'start.busy': ['retry', ...ALL],
};
export const waysFor = (state: string): readonly Way[] => WAYS[state] ?? ['retry', 'checkout', 'contact'];

/** The state of a 200 of the read route. Never "paid": the result page asks the API for that. */
export function viewState(view: { status: string }, mountable: boolean): 'mounted' | 'pending' | 'stuck' | 'settled' | 'ended' {
  if (mountable) return 'mounted';
  if (view.status === 'pending') return 'pending';
  if (view.status === 'requires_action' || view.status === 'created') return 'stuck';
  return view.status === 'succeeded' ? 'settled' : 'ended';
}

/** How long the provider's form has to appear before the page says it did not. */
export const EMBEDDED_LOAD_TIMEOUT_MS = 15_000;

/** The form's mount, or a failure once the time is up; a form that comes later is destroyed, never shown beside the rest. */
export function withinDeadline(mounting: Promise<() => void>, ms: number = EMBEDDED_LOAD_TIMEOUT_MS): Promise<() => void> {
  return new Promise((resolve, reject) => {
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      reject(new Error('payment form timeout'));
    }, ms);
    mounting.then((destroy) => {
      if (over) return destroy();
      clearTimeout(timer);
      resolve(destroy);
    }, (err: unknown) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('payment form failed'));
    });
  });
}

/** Whether the simulator's frame holds its page: a blocked or failed load leaves a document we cannot read, or an empty one. */
export function frameHasPage(frame: Pick<HTMLIFrameElement, 'contentDocument'>): boolean {
  try {
    return !!frame.contentDocument?.querySelector('h1');
  } catch {
    return false;
  }
}

/** Gives a title to each frame in `container` that has none (WCAG 4.1.2), now and as they are added. Returns what stops it. */
export function titleFrames(container: Pick<HTMLElement, 'querySelectorAll'>, title: string, Observer: typeof MutationObserver | undefined = globalThis.MutationObserver): () => void {
  const apply = () => {
    for (const f of Array.from(container.querySelectorAll('iframe'))) if (!f.getAttribute('title')?.trim()) f.setAttribute('title', title);
  };
  apply();
  if (!Observer) return () => undefined;
  const observer = new Observer(apply);
  observer.observe(container as unknown as Node, { childList: true, subtree: true });
  return () => observer.disconnect();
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
  if (isUnconfirmed(code)) return 'outcomeUnconfirmed';
  if (status === 401) return 'signedOut';
  if (status === 404) return 'notFound';
  if (status === 429) return 'tooMany';
  if (status === 503) return 'unavailable';
  if (code === 'payment_not_open') return 'notOpen';
  if (code === 'payment_not_embedded') return 'notEmbedded';
  // Task 20.3: the page's component cannot be shown for this payment (no key to mount with).
  if (code === 'embedded_component_unavailable') return 'componentUnavailable';
  if (code === 'booking_payment_under_review') return 'underReview';
  if (code === 'payment_being_checked') return 'beingChecked';
  if (code === 'booking_not_payable' || code === 'approval_expired' || code === 'edition_closed' || code === 'nothing_to_pay') return 'notPayable';
  if (status === 409) return 'notAvailable';
  return 'generic';
}

// ---- Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 5): Stripe's embedded Checkout ----

const STRIPE_PUBLISHABLE_KEY = /^pk_test_[A-Za-z0-9]{10,250}$/;

/** What Stripe.js mounts with, from the read route's `mount`, or null if either value has another shape. */
export function safeStripeMount(mount: unknown): { clientSecret: string; publishableKey: string } | null {
  if (typeof mount !== 'object' || mount === null) return null;
  const m = mount as Record<string, unknown>;
  if (m.component !== 'stripe' || typeof m.clientSecret !== 'string' || typeof m.publishableKey !== 'string') return null;
  // The secret is opaque (task 20.4): checked only for what is unsafe to carry, and given to Stripe.js as it came.
  if (!isBrowserSecret(m.clientSecret) || !STRIPE_PUBLISHABLE_KEY.test(m.publishableKey)) return null;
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
