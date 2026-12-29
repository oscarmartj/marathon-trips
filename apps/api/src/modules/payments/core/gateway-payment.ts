// Which of our payments a gateway object belongs to. One answer for the webhooks and the daily reconciliation (task
// 21.6, plan docs/plans/21.6-stripe-dispute-sweep.md): a refund or a dispute may name its payment by another id than the
// one we store (Stripe: the PaymentIntent, while we hold the Checkout Session), and only the gateway can tell them apart.
import type { PrismaService } from '../../../platform/database/prisma.service';
import type { ProviderPayment } from './provider';
import type { GatewayCaller } from './settlements.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PaymentMatch {
  id: string;
  bookingId: string;
}

/** Our payment for the gateway's: by our id among this account's payments only (plan 3.3, finding 2), then by reference. */
export async function matchPayment(db: Pick<PrismaService, 'payment'>, accountId: string, remote: ProviderPayment): Promise<PaymentMatch | null> {
  const byId = remote.ourPaymentId && UUID.test(remote.ourPaymentId)
    ? await db.payment.findFirst({ where: { id: remote.ourPaymentId, providerAccountId: accountId }, select: { id: true, bookingId: true } })
    : null;
  return byId ?? db.payment.findFirst({ where: { providerAccountId: accountId, providerPaymentRef: remote.ref }, select: { id: true, bookingId: true } });
}

/**
 * The payment a refund or a dispute names (`paymentRef`, the gateway's word), as the gateway sees it now and as ours.
 * Null when the gateway does not know it or this account holds no such payment. The caller still checks, with the payment
 * locked, that `remote.ref` is the reference our payment holds: another object carrying our id is not it.
 */
export async function resolveGatewayPayment(db: Pick<PrismaService, 'payment'>, accountId: string, paymentRef: string, call: GatewayCaller): Promise<{ remote: ProviderPayment; match: PaymentMatch } | null> {
  const remote = await call((provider, ctx) => provider.retrievePayment(ctx, { ref: paymentRef }));
  const match = remote ? await matchPayment(db, accountId, remote) : null;
  return remote && match ? { remote, match } : null;
}
