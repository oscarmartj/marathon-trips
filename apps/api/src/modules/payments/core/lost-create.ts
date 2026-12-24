import { SESSION_LIFETIME_SECONDS } from '../adapters/stripe/stripe';
import { SESSION_MARGIN_MS } from './card-sessions/store';

/**
 * Task 20.fix-2 (plan docs/plans/20.fix-2-stuck-attempt.md): what to do with an expired attempt that never got a gateway
 * reference, because the answer of its creation was lost. The object may exist, but its address was only in that answer:
 * drive() stores the reference before it gives an address to anyone, so no customer can pay it. Even so, the attempt ends
 * only once the object could no longer be paid and the gateway says it holds none under our key.
 *
 * What makes this safe is the first two facts: nobody was told where to pay, and the time to pay is over. The gateway's
 * "none" is a caution on top, not the reason. So it does not matter whose credentials got it: a wrong "none", even one from
 * another gateway account after a change of keys, hides an object nobody could have paid. Asking for unchanged credentials
 * would protect nothing and would hold the booking for ever, because putting the right ones back is a change too, and a
 * revoked key is just what leaves attempts like this. The audit row of the end says whether they had changed.
 */
export type LostCreate =
  /** Ends on its own. `deadAt`: when the object, if it was made, can no longer be paid. */
  | { closes: true; deadAt: (p: { createdAt: Date; pendingExpiresAt: Date }) => number }
  /** Stays as it is, with a task after 24 hours. `confirm`: what its sandbox has to show before it can close. */
  | { closes: false; confirm: string };

/** Between the object's end and the read that is believed: clock differences, and a list that shows a new object late. */
export const LOST_CREATE_MARGIN_MS = 30 * 60_000;

// The session's end is set from the row's createdAt. A pay later session is the same: a PaymentIntent that outlives its
// session is made when the customer confirms on the page, which nobody could open.
const stripeSession: LostCreate = { closes: true, deadAt: (p) => p.createdAt.getTime() + SESSION_LIFETIME_SECONDS * 1000 };
// The session is a row of ours: "none" is a fact, and its card can only be charged for a live attempt that holds its reference.
const cardSession: LostCreate = { closes: true, deadAt: (p) => p.pendingExpiresAt.getTime() + SESSION_MARGIN_MS };

/**
 * One decision per adapter, by key; an adapter that is not here is never closed (lost-create.unit.test.ts asks for one).
 * Before adding a gateway that can reach the customer without us (PayTo in a banking app), read the plan's section 2:
 * without the address argument it cannot be `closes: true`.
 */
export const LOST_CREATE: Readonly<Record<string, LostCreate>> = {
  stripe: stripeSession,
  stripe_bnpl: stripeSession,
  pin_payments: cardSession,
  eway: cardSession,
  simulator: { closes: true, deadAt: (p) => p.pendingExpiresAt.getTime() },
  paypal: { closes: false, confirm: 'how long PayPal keeps a PayPal-Request-Id, and that the lookup by key never answers "none" for an order it holds once the key is forgotten' },
  airwallex: { closes: false, confirm: 'that the list of Checkout Sessions shows every session of ours, with its metadata, and that a session ends one hour after it is made' },
};

/** From when a "none" of the gateway ends the attempt; null when it never does. Never before the attempt's own expiry. */
export function lostCreateClosesAt(adapterKey: string, p: { createdAt: Date; pendingExpiresAt: Date }): Date | null {
  const rule = Object.hasOwn(LOST_CREATE, adapterKey) ? LOST_CREATE[adapterKey] : undefined;
  return rule?.closes ? new Date(Math.max(p.pendingExpiresAt.getTime(), rule.deadAt(p)) + LOST_CREATE_MARGIN_MS) : null;
}
