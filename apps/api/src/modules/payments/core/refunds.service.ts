import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { AuditService, SYSTEM_ACTOR } from '../../../platform/audit/audit.service';
import type { AuditActor } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { OutboxService } from '../../../platform/events/outbox.service';
import { AppError } from '../../../platform/errors/safe-error';
import { conflict, notFound } from '../../../platform/http/api-error';
import { readBookingForPayments } from '../../bookings';
import type { LockedBooking } from '../../bookings';
import { PAYMENT_EVENTS } from './attempt-state';
import type { LockedPayment } from './attempt-state';
import { PaymentCoverageService } from './coverage.service';
import { formatMinor } from './format';
import { LedgerService } from './ledger.service';
import { allocatableSql, moneyOnHold } from './payable';
import type { ProviderRefund, ProviderRefundStatus } from './provider';

type Tx = Prisma.TransactionClient;
export type RefundStatusName = 'requested' | 'pending' | 'succeeded' | 'failed' | 'reversed';

/** Every pair the refund state machine and the trigger of migration 0033 allow (plan 0.1, 6.2; plan 3.3, 3.1). */
export const REFUND_STATUS_PAIRS: ReadonlyArray<readonly [RefundStatusName, RefundStatusName]> = [
  ['requested', 'pending'], ['requested', 'succeeded'], ['requested', 'failed'],
  ['pending', 'succeeded'], ['pending', 'failed'],
  ['succeeded', 'reversed'],
];

/** What happened to a refund, as the state machine sees it. `reversal_confirmed`: failed after success, confirmed by the gateway. */
export type RefundEvent = 'pending' | 'succeeded' | 'failed' | 'reversal_confirmed' | 'late_succeeded';

/** Review of the code (H1): a gateway app refund we had failed that the gateway made after all. Only `failed → succeeded`. */
export const APP_REFUND_LATE_SUCCESS: readonly ['failed', 'succeeded'] = ['failed', 'succeeded'];

export const refundReviewTaskRef = (id: string) => `payments:refund_review:${id}`;

/** A failed app refund the gateway still reports as pending (re-review, 1): it blocks refunds of its booking. */
export const LATE_PENDING_CODE = 'late_pending_at_gateway';

/** A gateway status as an event; a cancelled refund moved no money, so it is a failure (plan 3.3, 12.9). */
export const refundEventOf = (s: ProviderRefundStatus): 'pending' | 'succeeded' | 'failed' => (s === 'cancelled' ? 'failed' : s);

/** The refund table of plan 0.1, 6.2 (rows without app requests): null is "no change". Forward only. */
/** Task 9.3: the task opened when a refund fails at the gateway after it was accepted. */
export const refundFailedTaskRef = (refundId: string): string => `payments:refund_failed:${refundId}`;

/** The task of a refund made on the gateway's dashboard. */
export const externalRefundTaskRef = (refundId: string): string => `payments:external_refund:${refundId}`;

/** Task 23.8: the task of a refund the gateway undid after it succeeded: the customer does not have the money. */
export const refundReversedTaskRef = (refundId: string): string => `payments:refund_reversed:${refundId}`;

/**
 * Task 23.8: a refund of the booking that was undone here, or failed at the gateway's own site, and that the gateway now
 * shows as sent: its review task is open. It cannot be recorded, so until staff close that task no refund of the booking
 * starts: it could pay the customer twice.
 */
export const undoneRefundToCheckSql = (bookingId: Prisma.Sql, mode: 'test' | 'live'): Prisma.Sql => Prisma.sql`
  EXISTS (SELECT 1 FROM refunds ur JOIN tasks ut ON ut."sourceRef" = 'payments:refund_review:' || ur.id::text AND ut.source = 'system' AND ut.status = 'open' AND ut."deletedAt" IS NULL
    WHERE ur."bookingId" = ${bookingId} AND ur.mode = ${mode}::"PaymentMode" AND (ur.status = 'reversed' OR (ur.status = 'failed' AND ur.origin = 'external')))`;

export function nextRefundStatus(from: RefundStatusName, event: RefundEvent): RefundStatusName | null {
  switch (event) {
    case 'pending':
      return from === 'requested' ? 'pending' : null;
    case 'succeeded':
      return from === 'requested' || from === 'pending' ? 'succeeded' : null;
    case 'failed':
      return from === 'requested' || from === 'pending' ? 'failed' : null;
    case 'reversal_confirmed':
      return from === 'succeeded' ? 'reversed' : null;
    case 'late_succeeded':
      // Only through apply(), for a gateway app refund (H1): never a move of the plain table.
      return null;
  }
}

export interface LockedRefund {
  id: string;
  paymentId: string;
  bookingId: string;
  providerAccountId: string;
  status: RefundStatusName;
  version: number;
  mode: 'test' | 'live';
  amountMinor: bigint;
  currency: string;
  providerRefundRef: string | null;
  origin: 'app' | 'external';
  manualRefund: boolean;
}

/** Locks a refund of a payment the caller has locked (lock order Booking → Payment → Refund, plan 0.1, 6.3). */
export async function lockRefund(tx: Tx, payment: LockedPayment, refundId: string): Promise<LockedRefund | null> {
  const rows = await tx.$queryRaw<LockedRefund[]>`
    SELECT id::text AS id, "paymentId"::text AS "paymentId", "bookingId"::text AS "bookingId", "providerAccountId"::text AS "providerAccountId",
           status::text AS status, version, mode::text AS mode, "amountMinor", currency, "providerRefundRef", origin::text AS origin, "manualRefund"
    FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
  const r = rows[0] ?? null;
  if (r && r.paymentId !== payment.id) throw new AppError('refund_lock_order', 'A refund can only be locked after its own payment');
  return r;
}

/** The task of a refund still open a day later, whatever the gateway said of it. */
export const refundPendingTaskRef = (refundId: string): string => `payments:refund_pending:${refundId}`;

/** Task 22.2: the one task about a payment the gateway holds for another amount or currency than ours. */
export const mismatchTaskRef = (paymentId: string): string => `payments:mismatch:${paymentId}`;

/** The task that puts a booking under review after money went out (plan 3.3, 12.3). */
export const coverageLostTaskRef = (bookingId: string) => `payments:coverage_lost:${bookingId}`;

/**
 * Whether a booking is under payment review: its coverage-lost task is open. While it is, no reminder is sent and no
 * new charge attempt starts (plan 3.3, 12.3). Oscar closes the task once he has cancelled or adjusted the booking.
 */
export async function bookingUnderPaymentReview(db: Pick<Tx, '$queryRaw'>, bookingId: string, mode: 'test' | 'live'): Promise<boolean> {
  // Task 4.5 (plan review, 6): a dispute still open on one of its payments puts it under review too, so no reminder,
  // payment link or new charge reaches a customer who is disputing a payment.
  const rows = await db.$queryRaw<Array<{ open: boolean }>>`
    SELECT (EXISTS (SELECT 1 FROM tasks WHERE "sourceRef" = ${coverageLostTaskRef(bookingId)} AND status = 'open' AND "deletedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM disputes WHERE "bookingId" = ${bookingId}::uuid AND status IN ('open', 'evidence_submitted'))
         -- Review of the code, M1: while the customer owes money beyond the plan (a receivable), checkout, links and
         -- reminders stay off even after the task is closed: what came in would pay the debt, not the plan. Oscar
         -- settles it (a transfer, a change of the booking) first.
         OR ${allocatableSql(Prisma.sql`${bookingId}::uuid`, mode)} < 0) AS open`;
  return rows[0]?.open === true;
}

/**
 * Why the customer is not asked to pay now although the plan owes money (task 22.2), or null. `payment_being_checked`: we
 * have money of theirs that is not in the plan yet, so asking again could charge them twice. It goes first: it is what the
 * customer has to know. One answer for checkout, the account, links, cards and reminders.
 */
export type PaymentBlock = 'payment_being_checked' | 'booking_payment_under_review';
export async function paymentBlock(db: Pick<Tx, '$queryRaw'>, bookingId: string, mode: 'test' | 'live'): Promise<PaymentBlock | null> {
  if (await moneyOnHold(db, bookingId)) return 'payment_being_checked';
  return (await bookingUnderPaymentReview(db, bookingId, mode)) ? 'booking_payment_under_review' : null;
}

export const paymentBlocked = (why: PaymentBlock) => (why === 'payment_being_checked'
  ? conflict(why, 'We have received a payment for this booking and are checking it. Do not pay again: we will be in touch.')
  : conflict(why, 'This booking is being reviewed after a refund. Contact us before paying.'));

/**
 * The only code that writes refunds.status (checked by a test). One change, in the caller's transaction, with booking,
 * payment and refund locked: compare-and-set, audit, events, the ledger posting, and what money out or back means.
 */
@Injectable()
export class PaymentRefundStateMachine {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PaymentCoverageService) private readonly coverage: PaymentCoverageService,
  ) {}

  /**
   * Records a refund made on the gateway's dashboard (plan 0.1, P5): created `pending`, then moved to what the gateway
   * says, so an already succeeded one is posted at once. One task for Oscar per refund.
   */
  async createExternal(tx: Tx, booking: LockedBooking, p: LockedPayment, remote: ProviderRefund): Promise<LockedRefund> {
    const key = `refund:external:${p.providerAccountId}:${remote.ref}`;
    const [row] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO refunds (id, "paymentId", "bookingId", "providerAccountId", mode, currency, "amountMinor", origin, status, "idempotencyKey", "providerRefundRef", "updatedAt")
      VALUES (gen_random_uuid(), ${p.id}::uuid, ${p.bookingId}::uuid, ${p.providerAccountId}::uuid, ${p.mode}::"PaymentMode", ${p.currency}, ${remote.amount.amountMinor},
              'external', 'pending', ${key}, ${remote.ref}, clock_timestamp())
      RETURNING id::text AS id`;
    const r = (await lockRefund(tx, p, row!.id))!;
    await this.audit.record(tx, {
      actor: SYSTEM_ACTOR, action: 'payments.refund.recorded_external', entityType: 'Refund', entityId: r.id,
      after: { status: 'pending', amountMinor: r.amountMinor.toString(), currency: r.currency }, context: { bookingId: booking.id, paymentId: p.id },
    });
    const event = refundEventOf(remote.status);
    // Task 23.8: one first heard of when it has already failed was not made; its own task says so (apply).
    if (event !== 'failed') await this.tasks.createSystemIn(tx, {
      title: `Refund made at the payment gateway on booking ${booking.reference}`,
      description: 'A refund was made on the payment gateway\'s own dashboard, not in this app. It is recorded and in the ledger. Check the booking: cancel or change it if needed.',
      entityType: 'Refund', entityId: r.id, sourceRef: externalRefundTaskRef(r.id),
    });
    await this.apply(tx, booking, p, r, event, { source: 'webhook', failureCode: remote.failureCode });
    return r;
  }

  async apply(tx: Tx, booking: LockedBooking, p: LockedPayment, r: LockedRefund, event: RefundEvent, ctx: RefundApplyContext): Promise<RefundStatusName | null> {
    if (r.bookingId !== booking.id || r.paymentId !== p.id) throw new AppError('refund_lock_order', 'A refund can only change with its booking and payment locked');
    const to = event === 'late_succeeded'
      ? (r.status === 'failed' && r.origin === 'app' && !r.manualRefund && (ctx.providerRefundRef ?? r.providerRefundRef) ? 'succeeded' : null)
      : nextRefundStatus(r.status, event);
    if (!to) return null;
    const failureCode = to === 'failed' ? (ctx.failureCode ?? 'refund_failed').slice(0, 64) : null;
    const ref = ctx.providerRefundRef ?? null;
    const confirmedBy = ctx.confirmedById ?? null;
    // Leaving `requested` drops a manual refund's destination in the same statement (the CHECK is not deferred) and ends
    // any retry of the gateway request (task 4.5).
    const n = await tx.$executeRaw`
      UPDATE refunds SET status = ${to}::"RefundStatus", version = version + 1, "updatedAt" = clock_timestamp(),
        "succeededAt" = CASE WHEN ${to}::text = 'succeeded' THEN clock_timestamp() ELSE "succeededAt" END,
        "failureCode" = COALESCE(${failureCode}::text, "failureCode"),
        "providerRefundRef" = COALESCE("providerRefundRef", ${ref}::text),
        "confirmedById" = COALESCE("confirmedById", ${confirmedBy}::uuid),
        "destinationCiphertext" = NULL, "destinationKeyVersion" = NULL, "nextAttemptAt" = NULL, "sendingUntil" = NULL
      WHERE id = ${r.id}::uuid AND status = ${r.status}::"RefundStatus"`;
    if (n !== 1) throw conflict('refund_state_changed', 'This refund changed. Try again.');
    const from = r.status;
    r.status = to;
    r.version += 1;
    if (ref && !r.providerRefundRef) r.providerRefundRef = ref;
    const actor = ctx.actor ?? SYSTEM_ACTOR;
    await this.audit.record(tx, {
      actor, action: 'payments.refund.status_changed', entityType: 'Refund', entityId: r.id,
      before: { status: from }, after: { status: to }, context: { from, to, source: ctx.source, bookingId: r.bookingId, paymentId: r.paymentId },
    });
    // Task 22.2: it is settled, so what asked staff to find out how it ended is done (an own late one opens its own review).
    if ((from === 'requested' || from === 'pending') && (to === 'succeeded' || to === 'failed')) {
      await this.tasks.closeSystemIn(tx, refundPendingTaskRef(r.id));
      await this.tasks.closeSystemIn(tx, refundReviewTaskRef(r.id));
    }
    const type = to === 'succeeded' ? PAYMENT_EVENTS.refundSucceeded : to === 'failed' ? PAYMENT_EVENTS.refundFailed : to === 'reversed' ? PAYMENT_EVENTS.refundReversed : null;
    if (type) await this.outbox.publish(tx, { type, aggregateType: 'Refund', aggregateId: r.id, aggregateVersion: r.version, payload: { refundId: r.id, paymentId: r.paymentId, bookingId: r.bookingId }, actorType: 'system' });
    if (to === 'succeeded') {
      await this.ledger.postRefundSucceeded(tx, booking, r);
      await this.afterMoneyOut(tx, booking, { refundId: r.id }, actor);
      // Task 22.2: money of another amount that has gone back whole needs no decision any more, and the booking goes on.
      if (await this.heldMoved(tx, booking, r.paymentId, 'refunded')) await this.coverage.holdEnded(tx, booking.id, actor);
      await this.closeUndoneCoveredBy(tx, r);
    }
    if (to === 'failed' && r.origin === 'app' && !r.manualRefund && (ctx.source === 'webhook' || ctx.source === 'sweep')) {
      // Task 9.3 (plan docs/plans/9.3-stripe-pay-later.md, 19 point 2b): the gateway reported the failure after our
      // request, so nobody saw it (a refusal at request time is a 409 to staff; staff actions are seen by staff). One
      // task per refund: createSystemIn returns the open one, and a duplicate event makes no transition.
      await this.failedTask(tx, booking, r);
    }
    // Task 23.8: nor does anyone see one made at the gateway's own site fail, and its task said that it was made.
    if (to === 'failed' && r.origin === 'external') await this.failedTask(tx, booking, r);
    if (to === 'failed' && r.origin === 'app') {
      // The money it held back is free again (plan 0.1, P10): the plan may now be filled with it.
      await this.ledger.reallocate(tx, booking, r.mode, `refund:${r.id}:released`);
      await this.coverage.apply(tx, booking, actor);
    }
    if (to === 'reversed') {
      // On hold again first: the posting puts the money where it is held, never in the plan.
      await this.heldMoved(tx, booking, r.paymentId, 'came_back');
      await this.ledger.postRefundReversed(tx, booking, r);
      await this.undoneTask(tx, booking, r);
      // Money back in: the coverage rule may move the booking forward again (it never moves it back).
      await this.coverage.apply(tx, booking, actor);
    }
    return to;
  }

  /** Task 9.3 (from the app) and 23.8 (from the gateway's own site): a refund that did not go through, for staff. */
  private async failedTask(tx: Tx, booking: LockedBooking, r: LockedRefund): Promise<void> {
    if (r.origin === 'external') await this.tasks.closeSystemIn(tx, externalRefundTaskRef(r.id));
    await this.tasks.createSystemIn(tx, {
      title: `Refund failed at the payment gateway on booking ${booking.reference}`,
      description: r.origin === 'app'
        ? 'The payment gateway accepted a refund and later reported that it failed, so the customer has not received this money. Refund the customer another way and keep the bank reference for the accountant, then check the booking.'
        : `A refund of ${formatMinor(r.amountMinor, r.currency)} made at the payment gateway's own site, not in this app, failed, so the customer has not received it. Check first whether it was already repeated there and whether the customer is still owed this money. If they are, refund it from the booking's payments, or another way and keep the bank reference for the accountant. If not, close this task and say why.`,
      entityType: 'Refund', entityId: r.id, sourceRef: refundFailedTaskRef(r.id),
    });
  }

  /**
   * Task 23.8: the gateway made a refund and later undid it, so the customer does not have the money and may think they do.
   * Money on hold has its own task, which already asks for it to be given back (heldMoved), so it gets no second one.
   */
  private async undoneTask(tx: Tx, booking: LockedBooking, r: LockedRefund): Promise<void> {
    // A review still open speaks of a refund that was made: over, and it must not hold the booking.
    await this.tasks.closeSystemIn(tx, refundReviewTaskRef(r.id));
    if ((await tx.paymentMismatch.count({ where: { paymentId: r.paymentId, state: { in: ['held', 'returned', 'charged_back'] } } })) > 0) return;
    await this.tasks.closeSystemIn(tx, externalRefundTaskRef(r.id));
    const amount = formatMinor(r.amountMinor, r.currency);
    const app = r.origin === 'app';
    await this.tasks.createSystemIn(tx, {
      title: `Refund undone by the payment gateway on booking ${booking.reference}: the customer does not have the money`,
      description: [
        app ? `We refunded ${amount} and the payment gateway confirmed it, but it later undid the refund.` : `A refund of ${amount} made at the payment gateway's own site, not in this app, was confirmed and later undone by the gateway.`,
        'The money came back to us and the customer has NOT received it. The usual reason is a closed card or account.',
        app ? 'Check first that the customer is still owed this money: a change to the booking may have used it.' : 'Check first whether it was already repeated there and whether the customer is still owed this money.',
        'If they are, refund it again from the booking\'s payments. If it comes back again or cannot be refunded there, agree another way with the customer and keep the bank reference for the accountant.',
        'We have not written to the customer, but they may see a "Refund reversal note" in their account.',
        'This task closes by itself when a later refund from the booking covers this money. If you settle it another way, close it and say how.',
      ].join(' '),
      entityType: 'Refund', entityId: r.id, sourceRef: refundReversedTaskRef(r.id),
    });
  }

  /**
   * Task 23.8: a refund from the app went through, so the undone ones of its payment that it gives back are settled. Its
   * amount is all that could be refunded (never chosen by staff), so they are taken oldest first while they fit whole. Only
   * those undone before it was asked for (both instants are the database's, the undone one's taken under the lock), and for
   * the same purpose; one made at the gateway's own site has none, and only an overpayment return takes everything. In any
   * doubt the task stays open for staff.
   */
  private async closeUndoneCoveredBy(tx: Tx, r: LockedRefund): Promise<void> {
    if (r.origin !== 'app') return;
    const undone = await tx.$queryRaw<Array<{ id: string; amountMinor: bigint }>>`
      SELECT u.id::text AS id, u."amountMinor" FROM refunds u JOIN refunds n ON n.id = ${r.id}::uuid
      WHERE u."paymentId" = n."paymentId" AND u.status = 'reversed' AND u."updatedAt" < n."createdAt"
        AND n.purpose = COALESCE(u.purpose, 'overpayment_return'::"RefundPurpose")
        AND EXISTS (SELECT 1 FROM tasks t WHERE t."sourceRef" = 'payments:refund_reversed:' || u.id::text AND t.source = 'system' AND t.status = 'open' AND t."deletedAt" IS NULL)
      ORDER BY u."updatedAt", u.id`;
    let left = r.amountMinor;
    for (const u of undone) {
      if (u.amountMinor > left) return;
      left -= u.amountMinor;
      await this.tasks.closeSystemIn(tx, refundReversedTaskRef(u.id));
    }
  }

  /**
   * Task 23.8: what the gateway says now of a refund that was undone here, or that failed at the gateway's own site. Sent
   * after all, or on its way again: that cannot be recorded (no status leads there), so the task that asks for the money to
   * be given back becomes one that says to check first, and while it is open no refund of the booking starts
   * (undoneRefundToCheckSql). Failed again: the first task comes back. Returns whether staff have to check it.
   */
  async undoneRefundWentOut(tx: Tx, booking: LockedBooking, r: LockedRefund, status: ProviderRefundStatus): Promise<boolean> {
    if (r.status !== 'reversed' && !(r.status === 'failed' && r.origin === 'external')) return false;
    if (refundEventOf(status) === 'failed') {
      if ((await this.tasks.closeSystemIn(tx, refundReviewTaskRef(r.id))) > 0) await (r.status === 'reversed' ? this.undoneTask(tx, booking, r) : this.failedTask(tx, booking, r));
      return false;
    }
    await this.tasks.closeSystemIn(tx, r.status === 'reversed' ? refundReversedTaskRef(r.id) : refundFailedTaskRef(r.id));
    await this.tasks.createSystemIn(tx, {
      title: `Check before refunding again on booking ${booking.reference}: a refund that did not go through now shows as sent`,
      description: [
        `The payment gateway told us that a refund of ${formatMinor(r.amountMinor, r.currency)}${r.origin === 'app' ? '' : ', made at the gateway\'s own site,'} did not go through, and now shows it as ${status === 'succeeded' ? 'sent' : 'in progress'} after all. The customer may have the money.`,
        'Nothing was recorded: the ledger and the booking still count this money as ours.',
        'While this task is open, no refund of this booking can be asked for here and those not sent yet are held.',
        'Look for it at the gateway and make sure that the customer is not paid twice. If it did go out, do not refund it again, and tell the accountant. Close this task when it is clear: the daily check opens it again while the gateway still shows the refund as sent.',
      ].join(' '),
      entityType: 'Refund', entityId: r.id, sourceRef: refundReviewTaskRef(r.id),
    });
    return true;
  }

  /** Whether the task above is open for this refund: it already says what the daily reconciliation would. */
  async undoneRefundUnderCheck(tx: Tx, refundId: string): Promise<boolean> {
    const r = await tx.refund.findUnique({ where: { id: refundId }, select: { status: true, origin: true } });
    if (!r || !(r.status === 'reversed' || (r.status === 'failed' && r.origin === 'external'))) return false;
    return (await tx.task.count({ where: { sourceRef: refundReviewTaskRef(refundId), source: 'system', status: 'open', deletedAt: null } })) > 0;
  }

  /**
   * Task 22.2: money left, or came back to, a payment that is on hold in the booking's currency (a refund, a chargeback).
   * When nothing is left its row ends and its task closes; when some comes back it is on hold again, with its task. The bank
   * can also take, or give back, money that had already gone: the row then says who has it, with nothing on hold. Returns
   * whether it just stopped holding any. Money in another currency has its own movements (PaymentMismatchService).
   */
  async heldMoved(tx: Tx, booking: LockedBooking, paymentId: string, what: 'refunded' | 'taken' | 'came_back'): Promise<boolean> {
    const [row] = await tx.$queryRaw<Array<{ id: string; state: string; version: number; left: bigint; byBank: boolean; ref: string | null }>>`
      SELECT m.id::text AS id, m.state::text AS state, m.version, public.mt_mismatch_left(m.id) AS left,
             EXISTS (SELECT 1 FROM disputes d WHERE d."paymentId" = m."paymentId" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL) AS "byBank",
             (SELECT r."providerRefundRef" FROM refunds r WHERE r."paymentId" = m."paymentId" AND r.status = 'succeeded' ORDER BY r."succeededAt" DESC, r.id DESC LIMIT 1) AS ref
      FROM payment_mismatches m WHERE m."paymentId" = ${paymentId}::uuid AND m."reportedCurrency" = m."expectedCurrency" AND m.state IN ('held', 'returned', 'charged_back') FOR UPDATE OF m`;
    if (!row) return false;
    const state = row.left > 0n ? 'held' as const : row.byBank ? 'charged_back' as const : 'returned' as const;
    if (state !== row.state) {
      await tx.paymentMismatch.update({
        where: { id: row.id },
        data: { state, version: { increment: 1 }, resolvedById: null, resolvedAt: state === 'held' ? null : new Date(), returnedRef: state === 'returned' ? row.ref : null },
      });
    }
    if (state !== 'held') {
      await this.tasks.closeSystemIn(tx, mismatchTaskRef(paymentId));
      return true;
    }
    if (what === 'came_back') {
      await this.tasks.createSystemIn(tx, {
        title: `Payment amount mismatch on booking ${booking.reference}`,
        description: 'Money of a payment on hold came back to us (a refund that did not go through, or a dispute we won). In the booking\'s payments, refund it or accept it as part of what the booking owes.',
        entityType: 'Payment', entityId: paymentId, sourceRef: mismatchTaskRef(paymentId),
      });
    }
    return false;
  }

  /**
   * What the gateway says of an app refund we already failed (review of the code, H1): the money is what counts. A
   * success is recorded (failed → succeeded: posted, the cap taken again) and a pending one is kept with its
   * reference; either way Oscar gets a review task. Returns true when it handled the refund.
   */
  async gatewayMovedFailedRefund(tx: Tx, booking: LockedBooking, p: LockedPayment, r: LockedRefund, remote: { ref: string; status: ProviderRefundStatus }, source: RefundApplyContext['source']): Promise<boolean> {
    if (r.status !== 'failed' || r.origin !== 'app' || r.manualRefund) return false;
    if (remote.status === 'failed' || remote.status === 'cancelled') {
      // A refund held back as "still pending at the gateway" that the gateway then failed: nothing blocks any more.
      await this.clearLatePending(tx, booking, r);
      return false;
    }
    if (r.providerRefundRef === null) await this.setReference(tx, r, remote.ref);
    if (remote.status === 'succeeded') await this.apply(tx, booking, p, r, 'late_succeeded', { source, providerRefundRef: remote.ref });
    else {
      // Re-review, 1 and M3: still pending at the gateway: the refund stays failed here (the trigger allows no way
      // back), but its code says so; its money is reserved again (the plan is not filled with it) and no refund of the
      // booking is made from the app until the gateway settles it.
      const n = await tx.$executeRaw`UPDATE refunds SET "failureCode" = ${LATE_PENDING_CODE}, "updatedAt" = clock_timestamp() WHERE id = ${r.id}::uuid AND status = 'failed' AND "failureCode" IS DISTINCT FROM ${LATE_PENDING_CODE}`;
      if (n === 1) await this.ledger.reallocate(tx, booking, r.mode, `refund:${r.id}:late_pending`);
    }
    // Task 9.3 (code review 2 and its delta review): only money actually refunded closes the task telling staff to refund
    // another way. A refund still pending at the gateway may fail again, and then nothing would tell staff the customer is
    // owed, so the task stays open until the gateway settles it.
    if (remote.status === 'succeeded') await this.tasks.closeSystemIn(tx, refundFailedTaskRef(r.id));
    await this.tasks.createSystemIn(tx, {
      title: `Refund on booking ${booking.reference} was made at the gateway after it was marked as not made`,
      description: remote.status === 'succeeded'
        ? 'The payment gateway made a refund we had recorded as not made. It is now recorded as made and in the ledger. Check that no second refund paid the customer twice.'
        : 'The payment gateway is processing a refund we had recorded as not made. Check it at the gateway; when it goes through it will be recorded.',
      entityType: 'Refund', entityId: r.id, sourceRef: refundReviewTaskRef(r.id),
    });
    return true;
  }

  /** The gateway failed (or does not know) a refund held as late pending: the block and the reservation are lifted. */
  async clearLatePending(tx: Tx, booking: LockedBooking, r: LockedRefund): Promise<void> {
    const n = await tx.$executeRaw`UPDATE refunds SET "failureCode" = 'refund_failed', "updatedAt" = clock_timestamp() WHERE id = ${r.id}::uuid AND "failureCode" = ${LATE_PENDING_CODE}`;
    if (n !== 1) return;
    await this.ledger.reallocate(tx, booking, r.mode, `refund:${r.id}:late_released`);
    await this.coverage.apply(tx, booking, SYSTEM_ACTOR);
  }

  /** Fills in the gateway's reference of an app refund matched by our id before the gateway answered (task 4.5). */
  async setReference(tx: Tx, r: LockedRefund, ref: string): Promise<void> {
    if (r.providerRefundRef !== null) return;
    await tx.$executeRaw`UPDATE refunds SET "providerRefundRef" = ${ref}, "updatedAt" = clock_timestamp() WHERE id = ${r.id}::uuid AND "providerRefundRef" IS NULL`;
    r.providerRefundRef = ref;
  }

  /**
   * After money out (a refund or a chargeback), with the booking locked (plan 0.1, 6.2, money-out cells; task 4.5): a
   * booking whose status claims coverage it no longer has is put under review (a task that stops reminders, links and
   * new charges); a completed trip gets a task; then the coverage rule runs (`balance_paid → confirmed`,
   * `cancelled → refunded`). A deposit no longer covered never moves a booking back.
   */
  async afterMoneyOut(tx: Tx, booking: LockedBooking, cause: { refundId?: string; disputeId?: string }, actor: AuditActor = SYSTEM_ACTOR, opts: { forceReview?: boolean } = {}): Promise<void> {
    const b = await readBookingForPayments(tx, { id: booking.id }, true);
    if (!b) throw notFound('booking_not_found', 'Booking not found');
    const m = await this.coverage.money(tx, booking.id);
    const lost = ((b.status === 'deposit_paid' || b.status === 'confirmed') && !m.depositCovered) || (b.status === 'balance_paid' && !m.totalCovered)
      || (b.status === 'completed' && !m.totalCovered) || m.allocation.receivableMinor < 0n;
    if ((lost || opts.forceReview) && !(await this.reviewTaskOpen(tx, booking.id))) {
      await this.tasks.createSystemIn(tx, {
        title: `Booking ${b.reference} is no longer paid as its status says`,
        description: 'Money went out of this booking (a refund or a chargeback). Reminders, payment links and new payments are stopped until this task is closed: check the booking and the payment gateway first.',
        entityType: 'Booking', entityId: booking.id, sourceRef: coverageLostTaskRef(booking.id),
      });
      await this.audit.record(tx, { actor: SYSTEM_ACTOR, action: 'payments.booking.under_review', entityType: 'Booking', entityId: booking.id, context: { ...cause, status: b.status } });
    }
    await this.coverage.apply(tx, booking, actor);
  }

  private async reviewTaskOpen(tx: Tx, bookingId: string): Promise<boolean> {
    return (await tx.task.count({ where: { sourceRef: coverageLostTaskRef(bookingId), source: 'system', status: 'open', deletedAt: null } })) > 0;
  }
}

export interface RefundApplyContext {
  source: 'webhook' | 'sweep' | 'api' | 'staff';
  failureCode?: string;
  actor?: AuditActor;
  /** The gateway's reference (or a manual refund's bank reference), set if the row has none. */
  providerRefundRef?: string;
  /** Staff who confirmed a manual refund. */
  confirmedById?: string;
}
