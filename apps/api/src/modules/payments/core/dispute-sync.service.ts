// The dispute sweep of the daily reconciliation (plan docs/plans/4.6-reconciliation-receipts.md, section 2.2 and review
// R5, R9): a dispute whose last webhook was lost is brought up to date from the gateway, through the same code the
// webhook uses (applyRemote), so a final outcome lifts the booking's dispute hold. A gateway dispute of one of our
// payments that we never heard of is registered the same way. The payment is also found as the webhook finds it (task
// 21.6): a gateway may name it by another id than the one we store.
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import { readBookingForPayments } from '../../bookings';
import { lockPayment } from './attempt-state';
import { PaymentDisputesService } from './disputes.service';
import { ProviderGateway } from './gateway';
import { PaymentMismatchService } from './payment-mismatch.service';
import { resolveGatewayPayment } from './gateway-payment';
import { PAYMENT_TX_OPTIONS } from './payable-states';
import type { ProviderDispute } from './provider';
import { ProviderError } from './provider';
import type { Difference } from './reconciliation-types';
import { moneySide } from './reconciliation-types';
import type { GatewayCaller } from './settlements.service';

type Mode = 'test' | 'live';
const FINAL = new Set(['won', 'lost', 'closed']);

export const sameFacts = (d: { status: string; fundsWithdrawnAt: Date | null; fundsReinstatedAt: Date | null }, r: ProviderDispute): boolean =>
  d.status === r.status && (d.fundsWithdrawnAt !== null) === r.fundsWithdrawn && (d.fundsReinstatedAt !== null) === r.fundsReinstated;

@Injectable()
export class DisputeSyncService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PaymentDisputesService) private readonly disputes: PaymentDisputesService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentMismatchService) private readonly mismatch: PaymentMismatchService,
  ) {}

  /**
   * Every open dispute of the account not changed in the last `settleMs` is read at the gateway; if the gateway says
   * something else, it is applied. Returns the differences that remain (unknown at the gateway, refused facts).
   */
  async sweep(accountId: string, mode: Mode, sweepId: string, call: GatewayCaller, opts: { now: Date; settleMs: number }): Promise<{ differences: Difference[]; checked: number; applied: number; errors: number }> {
    const open = await this.prisma.dispute.findMany({
      where: { providerAccountId: accountId, mode, status: { in: ['open', 'evidence_submitted'] }, updatedAt: { lt: new Date(opts.now.getTime() - opts.settleMs) } },
      select: { id: true, providerDisputeRef: true, status: true, updatedAt: true, version: true, fundsWithdrawnAt: true, fundsReinstatedAt: true, amountMinor: true, currency: true },
      orderBy: { updatedAt: 'asc' }, take: 1000,
    });
    const differences: Difference[] = [];
    let applied = 0;
    let errors = 0;
    for (const d of open) {
      // Code review, minor 5: one dispute the gateway answers badly is skipped; an outage (the caller's cut-off, which is
      // not a ProviderError) or bad credentials still stop the run. Applying it asks for its payment too (task 21.6).
      let remote: ProviderDispute | null;
      let out = 'same';
      try {
        remote = await call(async (p, ctx) => (p.retrieveDispute ? p.retrieveDispute(ctx, d.providerDisputeRef) : null));
        if (remote && !sameFacts(d, remote)) out = await this.apply(accountId, remote, `sweep:${d.id}:${sweepId}`, { id: d.id, version: d.version }, call);
      } catch (err) {
        if (err instanceof ProviderError && err.code !== 'provider_auth_failed') {
          errors += 1;
          continue;
        }
        throw err;
      }
      if (!remote) {
        differences.push({ code: 'dispute_unknown_at_gateway', entityType: 'Dispute', entityId: d.id, ours: moneySide(d.amountMinor, d.currency, d.status) });
        continue;
      }
      if (out === 'applied') applied += 1;
      else if (out !== 'same' && out !== 'skipped') differences.push({ code: 'dispute_status_differs', entityType: 'Dispute', entityId: d.id, ours: moneySide(d.amountMinor, d.currency, d.status), gateway: moneySide(remote.amount.amountMinor, remote.amount.currency, remote.status) });
    }
    return { differences, checked: open.length, applied, errors };
  }

  /**
   * Applies what the gateway says of a dispute under the locks the webhook takes (Booking → its payments → payment →
   * dispute). `seen` is the dispute as read before the gateway was asked (review R5): if it changed meanwhile (a webhook
   * got there first) or is already final, nothing is applied (except the funds of one in another currency, task 25.1). Without `seen`, a dispute we do not know yet is created;
   * `skipped` then says that it is recorded after all (its webhook won the race, task 22.2).
   * Its payment is asked for at the gateway through `call`, which counts the run's errors (task 21.6).
   */
  async apply(
    accountId: string, remote: ProviderDispute, eventId: string, seen?: { id: string; version: number },
    call: GatewayCaller = (fn) => this.gateway.call(accountId, 'retrieve', fn),
  ): Promise<'applied' | 'skipped' | 'not_our_payment' | string> {
    const found = await resolveGatewayPayment(this.prisma, accountId, remote.paymentRef, call);
    if (!found) return 'not_our_payment';
    const { match: payment, remote: remotePayment } = found;
    return runTransaction(this.prisma, async (tx) => {
      const b = await readBookingForPayments(tx, { id: payment.bookingId }, true);
      if (!b) return 'not_our_payment';
      await tx.$queryRaw`SELECT id FROM payments WHERE "bookingId" = ${b.id}::uuid ORDER BY id FOR UPDATE`;
      const p = await lockPayment(tx, b, payment.id);
      // As the webhook does: money collected, in whatever currency (task 25.1), and by this very object (another one
      // carrying our id is not our payment).
      const other = p !== null && (await this.mismatch.inOtherCurrency(tx, p.id));
      if (!p || p.providerPaymentRef !== remotePayment.ref || !(p.status === 'succeeded' || other)) return 'not_our_payment';
      const [now] = await tx.$queryRaw<Array<{ id: string; version: number; status: string; paymentId: string }>>`
        SELECT id::text AS id, version, status::text AS status, "paymentId"::text AS "paymentId" FROM disputes WHERE "providerAccountId" = ${accountId}::uuid AND "providerDisputeRef" = ${remote.ref}`;
      // Money in another currency can move after its dispute ended, and is then posted as its notice would (task 25.1).
      const over = now !== undefined && FINAL.has(now.status) && !(other && now.status === remote.status);
      if (seen ? !now || now.id !== seen.id || now.version !== seen.version || over : !!now) return 'skipped';
      // The gateway now names another payment of ours for it: never moved from one to the other, staff check it.
      if (now && now.paymentId !== p.id) return 'dispute_of_another_payment';
      const out = await this.disputes.applyRemote(tx, b, p, accountId, remote, eventId);
      return out.kind === 'processed' ? 'applied' : out.code;
    }, PAYMENT_TX_OPTIONS);
  }
}
