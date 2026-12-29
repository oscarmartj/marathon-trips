import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import { readBookingForPayments } from '../../bookings';
import { lockPayment } from './attempt-state';
import { ProviderGateway } from './gateway';
import { PAYMENT_TX_OPTIONS } from './payable-states';
import { LATE_PENDING_CODE, PaymentRefundStateMachine, lockRefund, refundEventOf, refundPendingTaskRef, refundReviewTaskRef } from './refunds.service';
import { MANUAL_KEY } from '../adapters/manual/manual';
import type { ProviderRefund } from './provider';
import { safeError } from '../../../platform/errors/safe-error';

/** Refunds left `requested` or `pending` this long are read again from the gateway (plan 0.1, 6.2; plan 3.3, 12.6). */
export const REFUND_REQUERY_AFTER_MS = 24 * 3_600_000;

export type RefundRequery = 'applied' | 'still_pending' | 'unknown_at_gateway' | 'mismatch';

/** What staff can do about a refund the gateway never named (task 22.2). */
const NO_REFERENCE_ADVICE = 'We never received the gateway\'s reference for this refund. Look for it at the gateway: if it was made, open the booking\'s payments and choose "Mark as refunded" with its reference; if it was not, choose "Settle" there and ask for the refund again.';

interface RequeryRow {
  id: string;
  paymentId: string;
  bookingId: string;
  providerAccountId: string;
  providerRefundRef: string | null;
  idempotencyKey: string;
  createdAt: Date;
  payment: { providerPaymentRef: string | null };
}

/** Reads a refund's real state from the gateway and applies it (sweep of plan 3.3, 12.6). */
@Injectable()
export class PaymentRefundSyncService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentRefundStateMachine) private readonly machine: PaymentRefundStateMachine,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  /** Refunds still open after 24 hours, oldest first. */
  async due(now: Date, limit = 50): Promise<string[]> {
    const rows = await this.prisma.refund.findMany({
      // Task 4.5 (plan review, 4): a manual refund has no gateway to ask; it waits for Oscar's transfer (its own task).
      // Re-review, M2: a refund we failed that the gateway was still processing is asked about too, so a lost webhook
      // never blocks the booking for good.
      where: {
        OR: [{ status: { in: ['requested', 'pending'] } }, { status: 'failed', origin: 'app', failureCode: LATE_PENDING_CODE, providerRefundRef: { not: null } }],
        manualRefund: false, payment: { adapterKey: { not: MANUAL_KEY } }, updatedAt: { lte: new Date(now.getTime() - REFUND_REQUERY_AFTER_MS) },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: limit, select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * One refund. Without a reference (the gateway's answer was lost) it is looked for by our key, and what is found gives
   * the refund its reference together with its state (task 22.2). Not found, held for something else, or no answer from
   * the gateway: nothing changes and staff get a task, once.
   */
  async requery(refundId: string): Promise<RefundRequery> {
    const row = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId }, select: { id: true, paymentId: true, bookingId: true, providerAccountId: true, providerRefundRef: true, idempotencyKey: true, createdAt: true, payment: { select: { providerPaymentRef: true } } } });
    const remote = await this.ask(row).catch(async (err: unknown) => {
      await this.unanswered(row, safeError(err).code);
      throw err;
    });
    return this.apply(row, remote);
  }

  private async ask(row: RequeryRow): Promise<ProviderRefund | null> {
    return row.providerRefundRef
      ? this.gateway.call(row.providerAccountId, 'retrieve', (provider, ctx) => provider.retrieveRefund(ctx, { ref: row.providerRefundRef! }))
      : row.payment.providerPaymentRef
        ? this.gateway.call(row.providerAccountId, 'retrieve', (provider, ctx) => provider.retrieveRefund(ctx, { idempotencyKey: row.idempotencyKey, paymentRef: row.payment.providerPaymentRef!, createdAt: row.createdAt }))
        : null;
  }

  private apply(row: RequeryRow, remote: ProviderRefund | null): Promise<RefundRequery> {
    return runTransaction(this.prisma, async (tx): Promise<RefundRequery> => {
      const b = await readBookingForPayments(tx, { id: row.bookingId }, true);
      if (b) await tx.$queryRaw`SELECT id FROM payments WHERE "bookingId" = ${b.id}::uuid ORDER BY id FOR UPDATE`;
      const p = b ? await lockPayment(tx, b, row.paymentId) : null;
      const r = p ? await lockRefund(tx, p, row.id) : null;
      if (!b || !p || !r) return 'unknown_at_gateway' as const;
      if (r.status === 'succeeded' || r.status === 'reversed') return 'applied';
      // Another amount or currency is not this refund, and a reference another refund holds is not ours to take.
      const ours = !!remote && remote.amount.amountMinor === r.amountMinor && remote.amount.currency === r.currency
        && (r.providerRefundRef !== null || (await tx.refund.count({ where: { providerAccountId: row.providerAccountId, providerRefundRef: remote.ref, id: { not: r.id } } })) === 0);
      if (r.status === 'failed' && remote && ours) {
        // A late pending one: the gateway's word settles it (made, still in progress, or failed: the block is lifted).
        // Unknown at the gateway, it stays blocked with a task below: staff resolve it.
        const handled = await this.machine.gatewayMovedFailedRefund(tx, b, p, r, remote, 'sweep');
        if (!handled) await this.machine.clearLatePending(tx, b, r);
        return handled && remote.status === 'pending' ? ('still_pending' as const) : ('applied' as const);
      }
      if (remote && ours) {
        const to = await this.machine.apply(tx, b, p, r, refundEventOf(remote.status), { source: 'sweep', failureCode: remote.failureCode, providerRefundRef: remote.ref });
        if (to) return 'applied' as const;
      }
      // One task per refund: the one that says its automatic requests are over already asks for the same.
      if (!(await this.underReview(tx, r.id))) await this.tasks.createSystemIn(tx, {
        title: `Refund on booking ${b.reference} is still not settled`,
        description: remote && !ours ? 'The payment gateway holds this refund with another amount or currency, or its reference is already recorded for another refund. Nothing was recorded: check it with the gateway.'
          : remote ? 'A refund has been in progress at the payment gateway for more than a day. Check it with the gateway.'
            : r.providerRefundRef !== null ? 'A refund we recorded cannot be found at the payment gateway. Check it with the gateway.' : NO_REFERENCE_ADVICE,
        entityType: 'Refund', entityId: r.id, sourceRef: refundPendingTaskRef(r.id),
      });
      return remote ? (ours ? 'still_pending' : 'mismatch') : 'unknown_at_gateway';
    }, PAYMENT_TX_OPTIONS);
  }

  private async underReview(tx: Prisma.TransactionClient, refundId: string): Promise<boolean> {
    return (await tx.task.count({ where: { sourceRef: refundReviewTaskRef(refundId), status: 'open', deletedAt: null } })) > 0;
  }

  /** The gateway did not answer about a refund already open for a day: the refund stays as it is, and staff see it. */
  private async unanswered(row: RequeryRow, code: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const b = await readBookingForPayments(tx, { id: row.bookingId });
      if (await this.underReview(tx, row.id)) return;
      await this.tasks.createSystemIn(tx, {
        title: `Refund on booking ${b?.reference ?? 'unknown'} is still not settled`,
        description: `A refund has been open for more than a day and the payment gateway does not answer about it (${code.slice(0, 64)}). It is asked again automatically. ${row.providerRefundRef ? 'Check it with the gateway.' : NO_REFERENCE_ADVICE}`,
        entityType: 'Refund', entityId: row.id, sourceRef: refundPendingTaskRef(row.id),
      });
    });
  }
}
