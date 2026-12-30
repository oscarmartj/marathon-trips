import { Inject, Injectable } from '@nestjs/common';
import type { BookingStatus } from '@mt/shared';
import type { Prisma } from '../../../generated/prisma/client';
import type { AuditActor } from '../../../platform/audit/audit.service';
import { AppError } from '../../../platform/errors/safe-error';
import { conflict, notFound } from '../../../platform/http/api-error';
import { BookingCoverage, BookingTransitionHooks, readBookingForPayments } from '../../bookings';
import type { HookedBooking, LockedBooking } from '../../bookings';
import { allocate, coverageFacts } from './allocation';
import type { Allocation, CoverageFacts } from './allocation';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { ProviderGateway } from './gateway';
import { bookingCash, moneyOnHold } from './payable';
import type { BookingCash } from './payable';

type Tx = Prisma.TransactionClient;

export const COVERAGE_HOOK = 'payments.coverage';
export const LIVE_ATTEMPT_HOOK = 'payments.live_attempt_guard';

/**
 * The coverage rule could not be applied where money came in (plan 3.2, section 11, point 8). The transaction is undone
 * (a payment is never recorded without its coverage) and a task for Oscar is opened in another one.
 */
export class CoverageFailedError extends AppError {
  constructor(readonly paymentId: string, readonly original: unknown) {
    super('coverage_failed', 'The payment could not be applied to its booking');
  }
}

export interface BookingMoney extends CoverageFacts {
  /** What the plan is filled with: cash less refunds in flight (task 4.5); negative is a receivable. */
  collectedMinor: bigint;
  allocation: Allocation;
  cash: BookingCash;
}

/**
 * What the money collected means for a booking (plan 3.2, sections 1 and 2), and the hooks that apply it: the deposit
 * check before Oscar confirms, and the coverage rule after approval (a total of 0 is covered at once) and after
 * confirmation (a booking paid in full moves on to balance paid).
 */
@Injectable()
export class PaymentCoverageService {
  constructor(
    @Inject(BookingCoverage) private readonly coverage: BookingCoverage,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  register(hooks: BookingTransitionHooks): void {
    hooks.register('confirm', COVERAGE_HOOK, async (tx, b) => {
      if (!(await this.money(tx, b.id)).depositCovered) throw conflict('deposit_not_covered', 'The deposit for this booking has not been paid');
    });
    hooks.register('approve', COVERAGE_HOOK, (tx, b, ctx) => this.applyById(tx, b.id, ctx.actor), 'after');
    hooks.register('confirm', COVERAGE_HOOK, (tx, b, ctx) => this.applyById(tx, b.id, ctx.actor), 'after');
    // Task 10.4 (plan 10.4, D5): a request whose payment attempt is live keeps its stock until the attempt ends, so the
    // money of an instant request never arrives for a released place. Oscar's approval is not held back: it releases nothing.
    for (const event of ['decline', 'cancel', 'expire_request'] as const) hooks.register(event, LIVE_ATTEMPT_HOOK, (tx, b) => this.refuseWhileLive(tx, b, event));
    hooks.register('decline', LIVE_ATTEMPT_HOOK, (tx, b) => this.afterDeclineWithMoney(tx, b), 'after');
  }

  /**
   * Task 10.4 (plan 10.4, D13): Oscar declined a request that holds money (an instant payment that could not confirm
   * it). Its stock is released by the decline; the money stays as an overpayment to refund from the panel (task 4.5):
   * the review tasks are closed and one refund task is opened, in the decline's transaction.
   */
  private async afterDeclineWithMoney(tx: Tx, b: HookedBooking): Promise<void> {
    if (b.from !== 'requested') return;
    await this.tasks.closeSystemIn(tx, `bookings:expired_request_payment:${b.id}`);
    // Money in another currency is not in these figures: its own task says that it has to go back (task 22.2).
    if ((await bookingCash(tx, b.id, this.gateway.mode)).collectedMinor <= 0n) return;
    const paid = await tx.payment.findMany({ where: { bookingId: b.id, status: 'succeeded' }, select: { id: true } });
    for (const p of paid) await this.tasks.closeSystemIn(tx, `payments:instant_review:${p.id}`);
    const ref = await tx.booking.findUnique({ where: { id: b.id }, select: { reference: true } });
    await this.tasks.createSystemIn(tx, {
      title: `Overpayment on booking ${ref?.reference ?? 'unknown'}`,
      description: 'This booking request was declined after a payment came in. Refund the payment from the booking\'s payments.',
      entityType: 'Booking', entityId: b.id, sourceRef: `payments:overpaid:declined:${b.id}`,
    });
  }

  private async refuseWhileLive(tx: Tx, b: HookedBooking, event: 'decline' | 'cancel' | 'expire_request'): Promise<void> {
    if (b.from !== 'requested') return;
    const live = await tx.payment.findUnique({ where: { liveBookingId: b.id }, select: { id: true } });
    if (live) throw conflict('payment_attempt_in_progress', 'A payment for this booking is in progress. Try again once it has finished.');
    // A request that holds money (an instant payment that could not confirm it) waits for Oscar's decision: the sweep
    // never expires it and releases its stock on its own.
    if (event === 'expire_request' && ((await bookingCash(tx, b.id, this.gateway.mode)).collectedMinor > 0n || (await moneyOnHold(tx, b.id)))) throw conflict('request_holds_payment', 'A payment was received for this request: it waits for review.');
  }

  /** Active items, what was collected in this environment's mode, its split and the coverage facts. */
  async money(db: Tx, bookingId: string): Promise<BookingMoney> {
    const items = await db.paymentScheduleItem.findMany({ where: { bookingId, state: 'active' }, select: { kind: true, sequence: true, amountMinor: true } });
    const cash = await bookingCash(db, bookingId, this.gateway.mode);
    const collected = cash.allocatableMinor;
    return { ...coverageFacts(items, collected), collectedMinor: collected, allocation: allocate(items, collected), cash };
  }

  /** The coverage rule, with the booking locked by the caller (the lock order Booking → Payment is the caller's). */
  async apply(tx: Tx, booking: LockedBooking, actor: AuditActor, opts: { reopenDeposit?: boolean } = {}): Promise<BookingStatus> {
    const m = await this.money(tx, booking.id);
    return this.coverage.apply(tx, booking, {
      depositCovered: m.depositCovered, totalCovered: m.totalCovered, cash: { collectedMinor: m.cash.collectedMinor, everCollected: m.cash.everCollected },
      ...(opts.reopenDeposit ? { reopenDeposit: true } : {}),
    }, actor);
  }

  /**
   * Task 22.2: staff decided on money that was on hold, or it went back. While it was, the customer could not pay and the
   * approval did not expire; if its time ran out meanwhile it starts again, or the sweep would expire the booking at once.
   */
  async holdEnded(tx: Tx, bookingId: string, actor: AuditActor): Promise<void> {
    if (!(await moneyOnHold(tx, bookingId))) await this.coverage.restartLapsedApproval(tx, bookingId, actor);
  }

  async applyById(tx: Tx, bookingId: string, actor: AuditActor): Promise<void> {
    // The booking transition holds the lock already; taking it again in the same transaction does not wait.
    const b = await readBookingForPayments(tx, { id: bookingId }, true);
    if (!b) throw notFound('booking_not_found', 'Booking not found');
    await this.apply(tx, b, actor);
  }
}
