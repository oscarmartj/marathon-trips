import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { SYSTEM_ACTOR } from '../../platform/audit/audit.service';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../platform/database/prisma.service';
import { runTransaction } from '../../platform/database/transaction';
import { safeError } from '../../platform/errors/safe-error';
import { ApiError } from '../../platform/http/api-error';
import { JobsService } from '../../platform/jobs/jobs.service';
import { QUEUES } from '../../platform/jobs/queues';
import { REQUEST_TX_OPTIONS } from './request.service';
import { BookingStateMachine } from './state-machine';
import { WaitlistOffersService } from './waitlist-offers.service';

/**
 * Net money a request holds, in SQL (as payments' bookingCash: succeeded payments less succeeded refunds less funds a
 * dispute withdrew and did not give back), for the sweep's batches (task 10.4).
 */
const HELD_MONEY = Prisma.sql`(
  (SELECT COALESCE(sum(p."amountMinor"), 0) FROM payments p WHERE p."bookingId" = b.id AND p.status = 'succeeded')
  - (SELECT COALESCE(sum(r."amountMinor"), 0) FROM refunds r WHERE r."bookingId" = b.id AND r.status = 'succeeded')
  - (SELECT COALESCE(sum(d."amountMinor"), 0) FROM disputes d WHERE d."bookingId" = b.id AND public.mt_disputes_count_for_booking(d."paymentId") AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL))`;

/**
 * Task 22.2: money of the booking waits for staff to decide on it (payments' moneyOnHold, the same function in the
 * database). The booking does not expire meanwhile, so both ways out stay open; payments' task names the booking.
 */
const MONEY_ON_HOLD = Prisma.sql`public.mt_booking_money_on_hold(b.id)`;

/** The job payments queues when an attempt ends on an approval already past its time (plan 3.2, section 11, point 9). */
export const approvalExpiryJob = (bookingId: string) => ({ data: { bookingId }, singletonKey: `expire-approval:${bookingId}` });

/**
 * Expires requests nobody reviewed in time (plan 0.1, 6.2, "request expiry"; plan 2.4, section 5), every ten minutes,
 * each in its own transaction. A booking already changed by someone else is no change; one failure does not stop the
 * rest. Task 3.2 adds approvals whose deposit time ran out (plan 0.1, 6.2): payments' hook refuses (409, counted as
 * blocked) while a payment attempt is live, money is on hold (task 22.2) or the deposit is covered. A job with a booking id evaluates that one only.
 */
@Injectable()
export class BookingExpiryService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Bookings');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(BookingStateMachine) private readonly machine: BookingStateMachine,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(WaitlistOffersService) private readonly offers: WaitlistOffersService,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.JOBS_WORKERS !== 'on') return;
    await this.jobs.work<{ bookingId?: string }>(QUEUES.bookingsMaintenance, async (d) => {
      if (d?.bookingId) await this.expireApproval(d.bookingId);
      else {
        await this.run();
        // Waiting list offers past their time end too, and their places move on (task 6.5).
        await this.offers.expireOffers();
      }
    });
    await this.jobs.schedule(QUEUES.bookingsMaintenance, '*/10 * * * *');
  }

  async run(limit = 100): Promise<{ expired: number; failed: number; approvalsExpired: number; approvalsBlocked: number; requestsHeldWithPayment: number }> {
    // Task 10.4: payments' hook refuses to expire a request whose payment attempt is live or that holds money (plan 10.4,
    // D5 and D13). Both are left out here, so they never fill the batch; the requests holding money get a task instead.
    const due = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT b.id FROM bookings b WHERE b.status = 'requested' AND b."requestExpiresAt" <= clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p."liveBookingId" = b.id)
        AND ${HELD_MONEY} <= 0 AND NOT ${MONEY_ON_HOLD}
      ORDER BY b."requestExpiresAt", b.id LIMIT ${limit * 5}`;
    let expired = 0;
    let failed = 0;
    for (const { id } of due) {
      const r = await this.one(id, 'expire_request');
      if (r === 'changed') expired++;
      if (r === 'failed') failed++;
    }
    const held = await this.prisma.$queryRaw<Array<{ id: string; reference: string }>>`
      SELECT b.id, b.reference FROM bookings b WHERE b.status = 'requested' AND b."requestExpiresAt" <= clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p."liveBookingId" = b.id)
        AND (${HELD_MONEY} > 0 OR ${MONEY_ON_HOLD})
      ORDER BY b."requestExpiresAt", b.id LIMIT ${limit}`;
    for (const h of held) {
      try {
        await this.heldWithPayment(h);
      } catch (err) {
        failed++;
        this.logger.error(`request held with payment: ${safeError(err).code}`);
      }
    }
    // Approvals: blocked ones stay first in the order, so the batch is larger than the number that can be blocked at once.
    const approvals = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT b.id FROM bookings b WHERE b.status = 'approved' AND b."approvalExpiresAt" <= clock_timestamp() AND NOT ${MONEY_ON_HOLD}
      ORDER BY b."approvalExpiresAt", b.id LIMIT ${limit * 5}`;
    let approvalsExpired = 0;
    let approvalsBlocked = 0;
    for (const { id } of approvals) {
      const r = await this.one(id, 'expire_approval');
      if (r === 'changed') approvalsExpired++;
      if (r === 'blocked') approvalsBlocked++;
      if (r === 'failed') failed++;
    }
    return { expired, failed, approvalsExpired, approvalsBlocked, requestsHeldWithPayment: held.length };
  }

  /**
   * Task 10.4 (plan 10.4, D13): a request whose time ran out while it holds money (an instant payment that could not
   * confirm it) keeps its stock until Oscar declines it; it can no longer be approved. Its review tasks, which offered to
   * approve it, are closed and one task says what is left: decline it and refund the payment. Once per request.
   */
  private async heldWithPayment(b: { id: string; reference: string }): Promise<void> {
    await runTransaction(this.prisma, async (tx) => {
      const paid = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM payments WHERE "bookingId" = ${b.id}::uuid AND status = 'succeeded'`;
      for (const p of paid) await this.tasks.closeSystemIn(tx, `payments:instant_review:${p.id}`);
      await this.tasks.createSystemIn(tx, {
        title: `Expired request ${b.reference} holds a payment: decline and refund`,
        description: 'The time to review this booking request ran out after a payment came in, so it can no longer be approved. Decline it (its places are then released) and refund the payment.',
        entityType: 'Booking', entityId: b.id, sourceRef: `bookings:expired_request_payment:${b.id}`,
      });
    }, REQUEST_TX_OPTIONS);
  }

  /** One approval, from the job payments queues when an attempt ends (plan 3.2, section 3). */
  expireApproval(bookingId: string): Promise<'changed' | 'unchanged' | 'blocked' | 'failed'> {
    return this.one(bookingId, 'expire_approval');
  }

  private async one(id: string, event: 'expire_request' | 'expire_approval'): Promise<'changed' | 'unchanged' | 'blocked' | 'failed'> {
    try {
      const r = await runTransaction(this.prisma, (tx) => this.machine.transition(tx, id, event, { actor: SYSTEM_ACTOR }), REQUEST_TX_OPTIONS);
      return r.changed ? 'changed' : 'unchanged';
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) return 'blocked';
      this.logger.error(`${event === 'expire_request' ? 'request' : 'approval'} expiry failed: ${safeError(err).code}`);
      return 'failed';
    }
  }
}
