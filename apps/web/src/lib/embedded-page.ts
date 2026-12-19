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
  if (code === 'booking_payment_under_review') return 'underReview';
  if (code === 'booking_not_payable' || code === 'approval_expired' || code === 'nothing_to_pay') return 'notPayable';
  if (status === 409) return 'notAvailable';
  return 'generic';
}
