import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PaymentMethod, PaymentStatus } from '@mt/shared';
import type { Prisma } from '../../../generated/prisma/client';
import { AuditService, SYSTEM_ACTOR } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { OutboxService } from '../../../platform/events/outbox.service';
import { bossDb } from '../../../platform/database/boss-db';
import { isRetryableTransactionError } from '../../../platform/database/transaction';
import { AppError, safeError } from '../../../platform/errors/safe-error';
import { conflict } from '../../../platform/http/api-error';
import { JobsService } from '../../../platform/jobs/jobs.service';
import { QUEUES } from '../../../platform/jobs/queues';
import { BookingInstantApproval, approvalExpiryJob, lockPaymentsOpen } from '../../bookings';
import type { LockedBooking } from '../../bookings';
import { CoverageFailedError, PaymentCoverageService } from './coverage.service';
import { LedgerService } from './ledger.service';
import type { ProviderPaymentStatus } from './provider';
import { netCollectedSource } from './payable';
import { PAYABLE_STATES } from './payable-states';
import { InboundPaymentHooks } from './inbound-hooks';
import { coverageFacts } from './allocation';
import { ProviderGateway } from './gateway';
import { instantCapable } from './instant';
import { planItems } from './schedule';

type Tx = Prisma.TransactionClient;

/** Every pair the attempt state machine and the trigger of migration 0017 allow (plan 3.1, sections 5.2 and 14.8). */
export const PAYMENT_STATUS_PAIRS: ReadonlyArray<readonly [PaymentStatus, PaymentStatus]> = [
  ['created', 'requires_action'], ['created', 'pending'], ['created', 'succeeded'], ['created', 'failed'], ['created', 'cancelled'], ['created', 'expired'],
  ['requires_action', 'pending'], ['requires_action', 'succeeded'], ['requires_action', 'failed'], ['requires_action', 'cancelled'], ['requires_action', 'expired'],
  ['pending', 'succeeded'], ['pending', 'failed'],
  ['failed', 'succeeded'], ['cancelled', 'succeeded'], ['expired', 'succeeded'],
  ['succeeded', 'voided'],
];

/** The task opened when the coverage rule keeps failing for a payment; the sweep leaves such attempts alone. */
export const coverageTaskRef = (paymentId: string) => `payments:coverage_failed:${paymentId}`;

export const LIVE_STATUSES: readonly PaymentStatus[] = ['created', 'requires_action', 'pending'];

/** What happened, as the state machine sees it: a gateway status, or an expiry the gateway confirmed by cancelling. */
export type AttemptEvent = ProviderPaymentStatus | 'expire_confirmed' | 'void';

/**
 * The table of plan 3.1, section 5.2: where each event takes each state; null is "no change" (a duplicate, an event
 * out of order, or one that only moves forward). Money wins: a collected payment is recorded whatever came before.
 */
export function nextStatus(from: PaymentStatus, event: AttemptEvent): PaymentStatus | null {
  switch (event) {
    case 'requires_action':
      return from === 'created' ? 'requires_action' : null;
    case 'pending':
      return from === 'created' || from === 'requires_action' ? 'pending' : null;
    case 'succeeded':
      return ['created', 'requires_action', 'pending', 'failed', 'cancelled', 'expired'].includes(from) ? 'succeeded' : null;
    case 'failed':
      return from === 'created' || from === 'requires_action' || from === 'pending' ? 'failed' : null;
    case 'cancelled':
      return from === 'created' || from === 'requires_action' ? 'cancelled' : null;
    case 'expire_confirmed':
      return from === 'created' || from === 'requires_action' ? 'expired' : null;
    case 'void':
      return from === 'succeeded' ? 'voided' : null;
  }
}

export const PAYMENT_EVENTS = {
  created: 'payments.payment.created',
  succeeded: 'payments.payment.succeeded',
  failed: 'payments.payment.failed',
  overpaid: 'payments.booking.overpaid',
  lateSucceeded: 'payments.payment.late_succeeded',
  voided: 'payments.payment.voided',
  scheduleCreated: 'payments.schedule.created',
  scheduleSuperseded: 'payments.schedule.superseded',
  refundSucceeded: 'payments.refund.succeeded',
  refundFailed: 'payments.refund.failed',
  refundReversed: 'payments.refund.reversed',
  // Task 4.5: refunds from the app and disputes.
  refundRequested: 'payments.refund.requested',
  disputeOpened: 'payments.dispute.opened',
  disputeChanged: 'payments.dispute.status_changed',
  chargebackWithdrawn: 'payments.chargeback.withdrawn',
  chargebackReinstated: 'payments.chargeback.reinstated',
  // Task 4.6: the daily reconciliation found differences (no consumer sends mail: tasks are the alert).
  reconciliationMismatch: 'payments.reconciliation.mismatch',
} as const;

export interface LockedPayment {
  id: string;
  bookingId: string;
  status: PaymentStatus;
  version: number;
  mode: 'test' | 'live';
  origin: 'collection' | 'manual_intent' | 'inbound';
  amountMinor: bigint;
  currency: string;
  providerPaymentRef: string | null;
  providerAccountId: string;
  attemptNumber: number;
  /** Task 10.4: started on a booking request of an instant package (no plan yet). */
  instantRequest: boolean;
  adapterKey: string;
  method: PaymentMethod;
}

/**
 * Locks one payment of a booking the caller has already locked (plan 0.1, 6.3: Booking → Payment). The LockedBooking
 * argument makes the order a compile-time rule (plan 3.2, section 11, point 11); a payment of another booking is refused.
 */
export async function lockPayment(tx: Tx, booking: LockedBooking, paymentId: string): Promise<LockedPayment | null> {
  const rows = await tx.$queryRaw<LockedPayment[]>`
    SELECT id::text AS id, "bookingId"::text AS "bookingId", status::text AS status, version, mode::text AS mode, origin::text AS origin, "amountMinor", currency,
           "providerPaymentRef", "providerAccountId"::text AS "providerAccountId", "attemptNumber",
           "instantRequest", "adapterKey", method::text AS method
    FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
  const p = rows[0] ?? null;
  if (p && p.bookingId !== booking.id) throw new AppError('payment_lock_order', 'A payment can only be locked after its own booking');
  return p;
}

/** Ends without money: the attempt no longer holds back the approval expiry (plan 0.1, 6.2). */
const ENDED_WITHOUT_MONEY: readonly PaymentStatus[] = ['failed', 'cancelled', 'expired'];

/**
 * The only code that writes payments.status (checked by a test). One change, in the caller's transaction, with the
 * booking and the payment locked: compare-and-set, audit, events, and the overpayment check when money comes in.
 */
@Injectable()
export class PaymentStateMachine {
  private readonly logger = new Logger('Payments');

  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(PaymentCoverageService) private readonly coverage: PaymentCoverageService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(InboundPaymentHooks) private readonly inboundHooks: InboundPaymentHooks,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(BookingInstantApproval) private readonly instant: BookingInstantApproval,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
  ) {}

  /** Fills in the gateway reference once (the webhook can arrive before the gateway's answer). */
  async setReference(tx: Tx, p: LockedPayment, ref: string): Promise<void> {
    if (p.providerPaymentRef === ref) return;
    if (p.providerPaymentRef !== null) throw conflict('payment_reference_mismatch', 'The gateway reference does not match this payment');
    await tx.$executeRaw`UPDATE payments SET "providerPaymentRef" = ${ref}, "updatedAt" = clock_timestamp() WHERE id = ${p.id}::uuid AND "providerPaymentRef" IS NULL`;
    p.providerPaymentRef = ref;
  }

  /**
   * One change of a payment. `held` (task 22.2, only from PaymentMismatchService, with its row written first): the gateway
   * collected another amount than we asked. It is recorded for what it is and posted whole as money to give back; it does
   * not fill the plan, approve a request or confirm a booking until staff accept it, and its own task says so.
   */
  async apply(tx: Tx, booking: LockedBooking, p: LockedPayment, event: AttemptEvent, ctx: { source: 'api' | 'webhook' | 'sweep'; failureCode?: string; lostCreate?: { credentialsChanged: boolean }; held?: { amountMinor: bigint } }): Promise<PaymentStatus | null> {
    if (p.bookingId !== booking.id) throw new AppError('payment_lock_order', 'A payment can only change with its own booking locked');
    const bookingReference = booking.reference;
    const to = nextStatus(p.status, event);
    if (!to) return null;
    const live = LIVE_STATUSES.includes(to);
    const failureCode = to === 'failed' ? (ctx.failureCode ?? 'failed').slice(0, 64) : null;
    const held = to === 'succeeded' ? ctx.held : undefined;
    const n = await tx.$executeRaw`
      UPDATE payments SET status = ${to}::"PaymentStatus", version = version + 1, "updatedAt" = clock_timestamp(),
        "liveBookingId" = ${live ? p.bookingId : null}::uuid,
        "succeededAt" = CASE WHEN ${to}::text = 'succeeded' THEN clock_timestamp() ELSE "succeededAt" END,
        "failureCode" = COALESCE(${failureCode}::text, "failureCode"),
        "amountMinor" = COALESCE(${held?.amountMinor ?? null}::bigint, "amountMinor")
      WHERE id = ${p.id}::uuid AND status = ${p.status}::"PaymentStatus"`;
    if (n !== 1) throw conflict('payment_state_changed', 'This payment changed. Try again.');
    const from = p.status;
    p.status = to;
    p.version += 1;
    if (held) p.amountMinor = held.amountMinor;
    await this.audit.record(tx, {
      actor: SYSTEM_ACTOR, action: 'payments.payment.status_changed', entityType: 'Payment', entityId: p.id,
      before: { status: from }, after: { status: to }, context: { from, to, source: ctx.source, bookingId: p.bookingId, ...(ctx.lostCreate ? { reason: 'not_found_at_gateway', credentialsChanged: ctx.lostCreate.credentialsChanged } : {}), ...(held ? { held: true } : {}) },
    });
    if (to === 'succeeded' || to === 'failed' || to === 'voided') {
      await this.outbox.publish(tx, {
        type: to === 'succeeded' ? PAYMENT_EVENTS.succeeded : to === 'voided' ? PAYMENT_EVENTS.voided : PAYMENT_EVENTS.failed, aggregateType: 'Payment', aggregateId: p.id, aggregateVersion: p.version,
        payload: { paymentId: p.id, bookingId: p.bookingId }, actorType: 'system',
      });
    }
    // An attempt that leaves the live states closes its "unresolved" task, whoever ended it (review round 3, point 1).
    if (LIVE_STATUSES.includes(from) && !live) await this.tasks.closeSystemIn(tx, `payments:unresolved:${p.id}`);
    if (to === 'succeeded' && (from === 'failed' || from === 'cancelled' || from === 'expired')) await this.lateSuccess(tx, p, from, held ? null : bookingReference);
    if (to === 'succeeded') {
      // A payment link serves once (task 5.1, review G1): the link an attempt was started through is used up in the same
      // transaction as the money (lock order Booking → Payment → PaymentLink). A revoked link stays revoked.
      await tx.$executeRaw`
        UPDATE payment_links SET status = 'used', "usedAt" = clock_timestamp()
        WHERE status = 'active' AND id = (SELECT "paymentLinkId" FROM payments WHERE id = ${p.id}::uuid)`;
      // Task 10.4: money for a booking request of an instant package may approve it, in this transaction (plan 10.4, 5.6).
      const instant = booking.status === 'requested' && p.instantRequest && !held;
      if (!instant && !held) await this.checkOverpayment(tx, p, bookingReference);
      // Task 21.4: money that no payment could have started for now (an attempt open when the edition closed, or a transfer).
      if (!instant && !held && PAYABLE_STATES.includes(booking.status) && !(await lockPaymentsOpen(tx, booking))) await this.closedEditionTask(tx, booking, p);
      // The ledger posting `payment:<id>:succeeded` (task 3.3): for a transfer through the inbound hooks the ledger
      // registers, for any other payment directly.
      const post = p.origin === 'inbound' ? () => this.inboundHooks.runConfirmed(tx, p) : () => this.ledger.postPaymentSucceeded(tx, booking, p).then(() => undefined);
      await this.applyCoverage(tx, booking, p, {}, instant ? async () => {
        await post();
        await this.approveInstantly(tx, booking, p);
      } : post);
      // Plan 10.4, 5.6 step 5: once approved (it has a plan now), the usual overpayment check; a request that waits for
      // Oscar already has its own task and event.
      if (instant && (await this.bookingStatus(tx, booking.id)) !== 'requested') await this.checkOverpayment(tx, p, bookingReference);
    }
    if (to === 'voided') {
      // Money that was recorded is taken back: the entries follow, then the booking is looked at again (plan 3.4, section 4).
      await this.applyCoverage(tx, booking, p, { reopenDeposit: true }, () => this.inboundHooks.runVoided(tx, p));
    }
    if (LIVE_STATUSES.includes(from) && ENDED_WITHOUT_MONEY.includes(to)) await this.requeueApprovalExpiry(tx, booking);
    return to;
  }

  /**
   * The coverage rule in the same transaction as the money (plan 0.1, 6.2; plan 3.2, section 1.4). If it fails, the
   * whole change is undone: a database retry stays a retry, anything else becomes CoverageFailedError, which the callers
   * turn into a task for Oscar (plan 3.2, section 11, point 8). Once recorded, an earlier such task is closed. The
   * ledger posting `payment:<id>:succeeded` is part of the same step (plan 3.3, 1.5): no money without its posting.
   */
  private async applyCoverage(tx: Tx, booking: LockedBooking, p: LockedPayment, opts: { reopenDeposit?: boolean } = {}, before?: () => Promise<void>): Promise<void> {
    try {
      // Entries that follow the money (the ledger) come first and fail the same way: nothing is recorded without them.
      if (before) await before();
      await this.coverage.apply(tx, booking, SYSTEM_ACTOR, opts);
    } catch (err) {
      if (isRetryableTransactionError(err)) throw err;
      throw new CoverageFailedError(p.id, err);
    }
    await this.tasks.closeSystemIn(tx, coverageTaskRef(p.id));
  }

  /**
   * Task 10.4 (plan docs/plans/10.4-instant-booking.md, sections 3.1 and 5.6): a payment the gateway confirmed, for a
   * booking request of an instant package. The money is already posted (as an overpayment: a request has no plan). If
   * the request can still be confirmed on its own and this money covers the deposit of the plan approval makes, the
   * request is approved through the state machine: its hooks make the plan (the money follows it, plan 3.3, 12.7) and
   * apply the coverage rule, which confirms it. Anything else waits for Oscar with a task, and the money stays an
   * overpayment. A failure throws, which undoes the whole recording (CoverageFailedError and its task).
   */
  private async approveInstantly(tx: Tx, booking: LockedBooking, p: LockedPayment): Promise<void> {
    const check = await this.instant.check(tx, booking.id, true);
    const capable = instantCapable(this.gateway.registry.get(p.adapterKey)?.manifest, { adapterKey: p.adapterKey, mode: p.mode, status: 'active' }, p.method, this.gateway.mode);
    let reason: string | null = check.reason ?? (capable ? null : 'method_not_instant');
    if (!reason) {
      const hours = await this.instant.approvalHours(tx);
      const items = planItems({ totalMinor: booking.totalMinor, depositMinor: booking.depositMinor, balanceDueDate: booking.balanceDueDate, approvalExpiresAt: new Date(check.at.getTime() + hours * 3_600_000) });
      const collected = await netCollectedSource.collected(tx, booking.id, p.mode);
      if (!coverageFacts(items, collected).depositCovered) reason = 'deposit_not_covered';
    }
    if (reason) {
      await this.tasks.createSystemIn(tx, {
        title: `Payment received for request ${booking.reference}: review it`,
        // An expired request can no longer be approved (the state machine refuses it): the only way out is to decline it
        // and refund the payment (plan 10.4, D13).
        description: reason === 'edition_closed'
          ? `A payment the gateway confirmed came in for this booking request after its race was called off or finished (${reason}). It can no longer be approved: decline it and refund the payment.`
          : reason === 'request_expired'
          ? `A payment the gateway confirmed came in for this booking request after its time to be reviewed ran out (${reason}). It can no longer be approved: decline it and refund the payment.`
          : `A payment the gateway confirmed came in for this booking request, but the request could not be confirmed on its own (${reason}). Approve it (the payment then counts towards it) or decline it and refund the payment.`,
        entityType: 'Booking', entityId: booking.id, sourceRef: `payments:instant_review:${p.id}`,
      });
      await this.outbox.publish(tx, { type: PAYMENT_EVENTS.overpaid, aggregateType: 'Payment', aggregateId: p.id, aggregateVersion: p.version, payload: { paymentId: p.id, bookingId: p.bookingId }, actorType: 'system' });
      return;
    }
    await this.instant.approve(tx, booking.id, SYSTEM_ACTOR);
    // An approval without Oscar always ends confirmed (plan 10.4, D3): anything else undoes it all.
    const [after] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM bookings WHERE id = ${booking.id}::uuid`;
    if (after?.status !== 'confirmed' && after?.status !== 'balance_paid') throw new AppError('instant_not_confirmed', 'An instant approval did not confirm the booking');
  }

  /** Task 21.4: the money is recorded as any other, and staff decide what to do with it. Once per payment. */
  private async closedEditionTask(tx: Tx, booking: LockedBooking, p: LockedPayment): Promise<void> {
    await this.tasks.createSystemIn(tx, {
      title: `Payment received on booking ${booking.reference} after its race closed`,
      description: 'A payment came in for this booking after its race was called off or finished. It is recorded, but it does not confirm the booking. Check the booking: if the trip is not going ahead, cancel it as called off by us and refund the payment.',
      entityType: 'Booking', entityId: booking.id, sourceRef: `payments:edition_closed:${p.id}`,
    });
  }

  private async bookingStatus(tx: Tx, bookingId: string): Promise<string | undefined> {
    const [row] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM bookings WHERE id = ${bookingId}::uuid`;
    return row?.status;
  }

  /**
   * An attempt that ends without money on an approval past its time: the expiry is evaluated again by a job for that
   * booking, after this commits (plan 0.1, 6.2 and 6.3: this transaction holds a payment and never locks stock after it).
   */
  private async requeueApprovalExpiry(tx: Tx, booking: LockedBooking): Promise<void> {
    if (booking.status !== 'approved') return;
    const [{ due }] = await tx.$queryRaw<Array<{ due: boolean }>>`SELECT "approvalExpiresAt" <= clock_timestamp() AS due FROM bookings WHERE id = ${booking.id}::uuid` as [{ due: boolean }];
    if (!due) return;
    const job = approvalExpiryJob(booking.id);
    await this.jobs.send(QUEUES.bookingsMaintenance, job.data, { db: bossDb(tx), singletonKey: job.singletonKey });
  }

  /** Opens, in its own transaction, the task for a payment whose coverage could not be applied (plan 3.2, 11.8). */
  async coverageFailed(db: { $transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> }, err: CoverageFailedError, reference: string): Promise<void> {
    // The cause as a code only (safeError keeps no values, so no personal data or secrets): in the log and the task.
    const cause = safeError(err.original).code;
    this.logger.error(`coverage failed for payment ${err.paymentId}: ${cause}`);
    await db.$transaction(async (tx) => {
      await this.tasks.createSystemIn(tx, {
        title: `Payment could not be applied to booking ${reference}`,
        description: `A payment the gateway reports as collected could not move the booking along its payment states (${cause}), so it is not recorded yet. Check the booking; the payment is retried once it is fixed.`,
        entityType: 'Payment', entityId: err.paymentId, sourceRef: coverageTaskRef(err.paymentId),
      });
    });
  }

  /**
   * Money for an attempt that had already ended (failed, cancelled or expired): the customer may have paid the same
   * item twice, whatever the totals say. Always a task for Oscar and an event (review M1). Without `reference`, only the
   * event: the task of a payment of another amount (22.2) already asks for a decision.
   */
  private async lateSuccess(tx: Tx, p: LockedPayment, from: PaymentStatus, reference: string | null): Promise<void> {
    if (reference !== null) await this.tasks.createSystemIn(tx, {
      title: `Late payment success on booking ${reference}`,
      description: `A payment attempt that had ${from === 'failed' ? 'failed' : from === 'cancelled' ? 'been cancelled' : 'expired'} was collected after all. Check whether the customer paid twice and arrange a refund if needed.`,
      entityType: 'Payment', entityId: p.id, sourceRef: `payments:late_success:${p.id}`,
    });
    await this.outbox.publish(tx, { type: PAYMENT_EVENTS.lateSucceeded, aggregateType: 'Payment', aggregateId: p.id, aggregateVersion: p.version, payload: { paymentId: p.id, bookingId: p.bookingId }, actorType: 'system' });
  }

  /**
   * Money collected beyond what the plan's active items ask for (a late success after a new attempt, or money for a
   * cancelled booking): a task for Oscar and an event, once per payment (plan 3.1, section 14, point 3). Task 3.2
   * turns it into an overpayment liability.
   */
  async checkOverpayment(tx: Tx, p: LockedPayment, reference: string): Promise<void> {
    const owed = await tx.paymentScheduleItem.aggregate({ where: { bookingId: p.bookingId, state: 'active' }, _sum: { amountMinor: true } });
    const collected = await netCollectedSource.collected(tx, p.bookingId, p.mode);
    if (collected <= (owed._sum.amountMinor ?? 0n)) return;
    await this.tasks.createSystemIn(tx, {
      title: `Overpayment on booking ${reference}`,
      description: 'A payment came in beyond what the payment plan asks for. Check the booking and arrange a refund if needed.',
      entityType: 'Booking', entityId: p.bookingId, sourceRef: `payments:overpaid:${p.id}`,
    });
    await this.outbox.publish(tx, { type: PAYMENT_EVENTS.overpaid, aggregateType: 'Payment', aggregateId: p.id, aggregateVersion: p.version, payload: { paymentId: p.id, bookingId: p.bookingId }, actorType: 'system' });
  }
}
