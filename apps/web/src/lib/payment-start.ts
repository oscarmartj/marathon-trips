// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3.3 and 3.4): what checkout and the embedded payment page
// ask the API for, and what they do with its answer. Pure functions, tested without a browser. Types only from
// @mt/shared. Nothing here holds an amount: the API works out what is due and refuses a body that carries one.
import type { PaymentMethod, PaymentPlanView } from '@mt/shared';
import { checkoutErrorKey, checkoutPaymentBody, isTransferMethod, newIdempotencyKey, safeEmbeddedPage, safeRedirect, startPaymentBody } from './checkout';

export type StartBody = { method: PaymentMethod; presentation?: 'embedded' | 'redirect'; replaceLiveAttempt?: true };
type Live = PaymentPlanView['liveAttempt'];

/** The methods checkout offers: those the API can route now, and that of a payment already waiting that can be carried on. */
export function offeredMethods(plan: Pick<PaymentPlanView, 'methods' | 'liveAttempt'>): PaymentMethod[] {
  const live = plan.liveAttempt;
  return live?.resumable === true && !plan.methods.includes(live.method) ? [live.method, ...plan.methods] : [...plan.methods];
}

/** Checkout's body. Another method than the payment that waits asks to close that one first; never one on its way. */
export function checkoutStartBody(method: PaymentMethod, live: Live): StartBody {
  const body = checkoutPaymentBody(method);
  return live && live.status !== 'pending' && live.method !== method ? { ...body, replaceLiveAttempt: true } : body;
}

/** "Close that payment and start again": the customer said so after a 409 `waiting`. */
export const restartBody = (method: PaymentMethod): StartBody => ({ ...checkoutPaymentBody(method), replaceLiveAttempt: true });

/** The fallback: the same payment on the gateway's own page. The API gives back an object that is already there. */
export const providerPageBody = (method: PaymentMethod): StartBody => ({ ...startPaymentBody(method), presentation: 'redirect', replaceLiveAttempt: true });

/** After `payment_not_embedded`: carry on with the live payment, with nothing that could close it (criterion C9). */
export const carryOnBody = (method: PaymentMethod): StartBody => checkoutPaymentBody(method);

export const transferBody = (method: PaymentMethod): StartBody => ({ ...startPaymentBody(method), replaceLiveAttempt: true });

export const transferMethods = (methods: readonly PaymentMethod[]): PaymentMethod[] => methods.filter(isTransferMethod);

/**
 * One idempotency key per exact body (so per method and presentation, and with or without the flag): a second click or a
 * retry after a lost answer is the same request, and no key is ever used with another body (422). `reset` once a request
 * is over, so the next payment from the same page is a new one.
 */
export function createKeyring(make: () => string = newIdempotencyKey): { keyFor: (body: StartBody) => string; reset: () => void } {
  const keys = new Map<string, string>();
  return {
    keyFor(body) {
      const id = [body.method, body.presentation ?? 'redirect', body.replaceLiveAttempt === true].join('|');
      if (!keys.has(id)) keys.set(id, make());
      return keys.get(id)!;
    },
    reset: () => keys.clear(),
  };
}

/** Message key (under checkout.errors) for a refused start. Those of a live payment say why, from the API's reason. */
export function startErrorKey(status: number, body: { code?: string; reason?: unknown }): string {
  if (status === 429) return 'startLimit';
  if (body.code === 'payment_attempt_in_progress' && typeof body.reason === 'string' && ['processing', 'waiting', 'closing', 'unconfirmed'].includes(body.reason)) return body.reason;
  if (body.code === 'booking_payment_under_review') return 'underReview';
  if (body.code === 'idempotency_in_progress') return 'busy';
  return checkoutErrorKey(status, body.code);
}

export type StartOutcome = { kind: 'leave'; url: string } | { kind: 'page'; path: string } | { kind: 'checkout' } | { kind: 'result' } | { kind: 'error'; key: string };

/**
 * What the embedded page does with the answer of a start: the gateway's page, our own page for a component, checkout
 * (which shows the transfer details the API holds), the result page (settled, or a payment recorded meanwhile: never
 * "try again"), or a message.
 */
export function startOutcome(status: number, body: { code?: string; reason?: unknown; nextAction?: { type?: unknown; url?: unknown }; manual?: unknown }, reference: string, here?: { origin: string; hostname: string }): StartOutcome {
  if (status !== 201) return body.code === 'payment_already_recorded' ? { kind: 'result' } : { kind: 'error', key: startErrorKey(status, body) };
  if (body.manual) return { kind: 'checkout' };
  if (!body.nextAction) return { kind: 'result' };
  if (body.nextAction.type === 'embedded') {
    const path = safeEmbeddedPage(body.nextAction.url, reference, here?.origin);
    return path ? { kind: 'page', path } : { kind: 'error', key: 'badRedirect' };
  }
  const url = body.nextAction.type === 'redirect' ? safeRedirect(body.nextAction.url, here?.hostname) : null;
  return url ? { kind: 'leave', url } : { kind: 'error', key: 'badRedirect' };
}
