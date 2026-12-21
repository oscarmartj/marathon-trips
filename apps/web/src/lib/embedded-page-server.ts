// Task 20.1/20.3 (plans docs/plans/20.1-embedded-payment-common.md, section 4, and 20.3-stripe-embedded.md, section 5):
// what an embedded payment page decides on the server. Only a GET of the customer's own payment plan, with their
// session: never a POST from the server (no CSRF to work around, and a prefetch can create nothing at the gateway).
import { cookies } from 'next/headers';
import type { EmbeddedComponent, PaymentPlanView } from '@mt/shared';
import { apiBase } from './api-proxy';
import { isBookingReference } from './checkout';
import { embeddedPageDecision } from './embedded-page';
import type { EmbeddedPageDecision } from './embedded-page';

export async function decideEmbeddedPage(reference: string, component: EmbeddedComponent): Promise<EmbeddedPageDecision> {
  // As the checkout page: an address that cannot be a booking, or no answer, asks to sign in (nothing is said about it).
  if (!isBookingReference(reference)) return 'signedOut';
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return 'signedOut';
    const res = await fetch(`${apiBase()}/booking-requests/${reference}/payment-plan`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store' });
    return embeddedPageDecision(component, { status: res.status, ...(res.ok ? { plan: (await res.json()) as PaymentPlanView } : {}) });
  } catch {
    return 'signedOut';
  }
}
