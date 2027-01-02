import { Inject, Injectable } from '@nestjs/common';
import type { BookingStatus } from '@mt/shared';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { OutboxService } from '../../platform/events/outbox.service';
import { SettingsService } from '../../platform/flags/flags.service';
import { conflict, notFound } from '../../platform/http/api-error';
import { InventoryService, assertEditionNotCancelled, assertEditionTakesSales } from '../catalogue';
import { PromoRedemptionService, approvalEndsAt } from '../pricing';
import { AppError } from '../../platform/errors/safe-error';
import { BookingTransitionHooks } from './hooks';
import { todayInBrisbane } from './request.service';
import { WaitlistOffersService } from './waitlist-offers.service';
import type { HookedEvent } from './hooks';
import { BOOKING_EVENTS } from './manifest';
import { BOOKING_SETTINGS } from './settings';
import { Tx, dbNow } from './support';

/**
 * Every pair of states plan 0.1, 6.2 allows, money transitions included. The same list is the trigger in migration
 * 0014; a test compares them.
 */
export const BOOKING_STATUS_PAIRS: ReadonlyArray<readonly [BookingStatus, BookingStatus]> = [
  ['requested', 'approved'], ['requested', 'declined'], ['requested', 'cancelled'], ['requested', 'expired'],
  ['approved', 'deposit_paid'], ['approved', 'cancelled'], ['approved', 'expired'], ['deposit_paid', 'approved'],
  ['deposit_paid', 'confirmed'], ['deposit_paid', 'cancelled'], ['deposit_paid', 'completed'],
  ['confirmed', 'balance_paid'], ['confirmed', 'cancelled'], ['confirmed', 'completed'],
  ['balance_paid', 'confirmed'], ['balance_paid', 'completed'], ['balance_paid', 'cancelled'],
  ['cancelled', 'refunded'], ['refunded', 'cancelled'],
];

/**
 * The events of plan 0.1, 6.2. Task 2.4: the cells that move no money. Task 3.2: Oscar's confirmation, the approval
 * expiry and the coverage events, which only `applyCoverage` uses (no route takes them: plan 3.2, section 1.3).
 */
export type BookingEvent = 'approve' | 'instant_approve' | 'decline' | 'cancel' | 'expire_request' | 'confirm' | 'expire_approval' | CoverageEvent;
export type CoverageEvent = 'deposit_covered' | 'auto_confirm' | 'total_covered' | 'total_uncovered' | 'deposit_uncovered' | 'fully_refunded' | 'money_returned';
/** The events the panel's routes may ask for. */
export type StaffBookingEvent = 'approve' | 'decline' | 'cancel' | 'confirm';

/** Where each event takes each state; a missing state is a 409 (or "no change" for the expiry events). */
export const BOOKING_EVENT_TABLE: Readonly<Record<BookingEvent, Partial<Record<BookingStatus, BookingStatus>>>> = {
  approve: { requested: 'approved' },
  // Task 10.4: the system approves a request of an instant package in the transaction that records a payment the gateway
  // confirmed and that covers the deposit; the coverage rule then confirms it (plan docs/plans/10.4-instant-booking.md).
  instant_approve: { requested: 'approved' },
  decline: { requested: 'declined' },
  // Task 6.4: paid bookings too, with the penalty of their policy (plan docs/plans/6.4-cancellation-policies.md).
  cancel: { requested: 'cancelled', approved: 'cancelled', deposit_paid: 'cancelled', confirmed: 'cancelled', balance_paid: 'cancelled' },
  expire_request: { requested: 'expired' },
  confirm: { deposit_paid: 'confirmed' },
  expire_approval: { approved: 'expired' },
  deposit_covered: { approved: 'deposit_paid' },
  auto_confirm: { deposit_paid: 'confirmed' },
  total_covered: { confirmed: 'balance_paid' },
  // Task 6.3: a change raised the total of a booking paid in full (plan 0.1, 6.2, rule C).
  total_uncovered: { balance_paid: 'confirmed' },
  // Task 3.4: a confirmed bank transfer was voided and the deposit is no longer covered (plan 3.4, section 4).
  deposit_uncovered: { deposit_paid: 'approved' },
  // Task 4.5: everything collected for a cancelled booking went back, or some came back again (plan 0.1, 6.2, rule C).
  fully_refunded: { cancelled: 'refunded' },
  money_returned: { refunded: 'cancelled' },
};

/**
 * Task 22.1: the bookings a package still has to serve, from the request to the balance paid: the states that can still be
 * cancelled. Declined, expired, cancelled, refunded and completed bookings are history.
 */
export const LIVE_STATES = Object.keys(BOOKING_EVENT_TABLE.cancel) as readonly BookingStatus[];

/** Events that are "no change" instead of a 409 when they do not apply (the expiry sweeps). */
const SWEEP_EVENTS: ReadonlySet<BookingEvent> = new Set(['expire_request', 'expire_approval']);
/**
 * Events other modules hook into (hooks.ts), with the hook name each runs: an instant approval runs the approval's
 * hooks (the payment plan and the coverage rule). Task 10.4: decline and request expiry are hooked too, so payments can
 * refuse them while a payment attempt of the request is live (plan 10.4, D5).
 */
const HOOK_OF: Partial<Record<BookingEvent, HookedEvent>> = {
  approve: 'approve', instant_approve: 'approve', decline: 'decline', cancel: 'cancel', confirm: 'confirm', expire_request: 'expire_request', expire_approval: 'expire_approval',
};
/** Events that need the approval's hours: an approval, and a voided transfer that reopens the deposit window. */
const APPROVAL_HOURS: ReadonlySet<BookingEvent> = new Set(['approve', 'instant_approve', 'deposit_uncovered']);


/** Task 21.4: events that turn a request into a sale, or confirm it on its own; a closed edition refuses them (409 edition_closed). */
const SELLING: ReadonlySet<BookingEvent> = new Set(['approve', 'instant_approve', 'auto_confirm']);

/** The event published for each status a transition can reach. */
const STATUS_EVENT: Partial<Record<BookingStatus, string>> = {
  approved: BOOKING_EVENTS.approved, declined: BOOKING_EVENTS.declined, cancelled: BOOKING_EVENTS.cancelled, expired: BOOKING_EVENTS.expired,
  deposit_paid: BOOKING_EVENTS.depositPaid, confirmed: BOOKING_EVENTS.confirmed, balance_paid: BOOKING_EVENTS.balancePaid,
};

/**
 * Events whose transition publishes its own event instead of the status's (task 6.3, plan review m3): a change that
 * reopens the balance of a paid booking is not a second confirmation for automations or outbound webhooks.
 */
const EVENT_TYPE: Partial<Record<BookingEvent, string>> = {
  total_uncovered: BOOKING_EVENTS.balanceReopened, deposit_uncovered: BOOKING_EVENTS.depositReopened,
  // Task 4.5: a refunded booking is not a new cancellation when money comes back to it.
  fully_refunded: BOOKING_EVENTS.refunded, money_returned: BOOKING_EVENTS.refundReversed,
  // Task 10.4 (plan review, point 2): an instant approval is not Oscar's approval for automations and emails.
  instant_approve: BOOKING_EVENTS.approvedInstantly,
};
/**
 * Task 4.5: `refunded → cancelled` is money coming back, not a cancellation: nothing is released again (it was released
 * when the booking was cancelled) and the caller holds payment locks, which never come before pools (plan 0.1, 6.3).
 */
const NO_RELEASE: ReadonlySet<BookingEvent> = new Set(['money_returned']);

const RELEASING: ReadonlySet<BookingStatus> = new Set(['declined', 'cancelled', 'expired']);
const TIME_COLUMN: Partial<Record<BookingStatus, string>> = { approved: 'approvedAt', declined: 'declinedAt', cancelled: 'cancelledAt', expired: 'expiredAt' };

interface LockedBooking {
  id: string;
  status: BookingStatus;
  version: number;
  customerId: string;
  packageId: string;
  editionId: string;
  currency: string;
  departureDate: Date;
  requestExpiresAt: Date;
  approvalExpiresAt: Date | null;
}

export interface TransitionInput {
  actor: AuditActor;
  /** The version the panel read; absent for the expiry task. */
  version?: number;
  reason?: string;
  /** Hours an approval lasts, when the caller already read the setting (a caller inside a transaction must not read it there). */
  approvalHours?: number;
  /** Task 6.4: the cancellation record of a `cancel` (CancellationService writes it first; the payments hook needs it). */
  cancellation?: { id: string; penaltyMinor: bigint; dueDate: string };
}

export type TransitionResult = { changed: true; from: BookingStatus; to: BookingStatus; at: Date } | { changed: false; status: BookingStatus };

/**
 * When an approval given, or restarted, at `at` ends. Task 22.8: never after the trip leaves. The approvals left once it has
 * are a voided transfer (`deposit_uncovered`) and money that was on hold (task 22.2): not a sale, so they keep the usual hours
 * instead of losing the place of someone who may be travelling.
 */
const approvalUntil = (at: Date, hours: number, departure: string): Date =>
  departure <= todayInBrisbane(at) ? new Date(at.getTime() + hours * 3_600_000) : approvalEndsAt(at, hours, departure);

/**
 * The only code that changes `bookings.status` (plan 2.4, section 5; checked by a test). One transition, in the
 * caller's transaction: lock the booking, check the table and the version, compare-and-set the status, run the hooks,
 * give back the code and the stock (Booking → PromoCode → pools by id, plan 0.1, 6.3), audit and publish. All or nothing.
 */
@Injectable()
export class BookingStateMachine {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(PromoRedemptionService) private readonly redemptions: PromoRedemptionService,
    @Inject(BookingTransitionHooks) private readonly hooks: BookingTransitionHooks,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(WaitlistOffersService) private readonly offers: WaitlistOffersService,
  ) {}

  /**
   * Task 22.2: while money of theirs was on hold the customer could not pay. When that ends, an approval has its usual time
   * to pay again, whether it had run out or was about to, as when a voided transfer reopens it, and never past the day before
   * departure. Not a new approval: its date and status stay. Nothing for a booking in another state, or with more time than that left.
   */
  async restartApproval(tx: Tx, bookingId: string, actor: AuditActor): Promise<boolean> {
    const hours = await this.settings.get(BOOKING_SETTINGS.approvalExpiryHours.key, BOOKING_SETTINGS.approvalExpiryHours.fallback);
    const [b] = await tx.$queryRaw<Array<Pick<LockedBooking, 'status' | 'departureDate' | 'approvalExpiresAt'>>>`
      SELECT status::text AS status, "departureDate", "approvalExpiresAt" FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    if (b?.status !== 'approved' || !b.approvalExpiresAt) return false;
    const until = approvalUntil(await dbNow(tx), hours, b.departureDate.toISOString().slice(0, 10));
    if (b.approvalExpiresAt.getTime() >= until.getTime()) return false;
    await tx.$executeRaw`UPDATE bookings SET "approvalExpiresAt" = ${until}, version = version + 1, "updatedAt" = clock_timestamp() WHERE id = ${bookingId}::uuid`;
    await this.audit.record(tx, { actor, action: 'bookings.booking.approval_restarted', entityType: 'Booking', entityId: bookingId, context: { approvalExpiresAt: until.toISOString() } });
    return true;
  }

  async transition(tx: Tx, bookingId: string, event: BookingEvent, input: TransitionInput): Promise<TransitionResult> {
    const approvalHours = APPROVAL_HOURS.has(event) ? (input.approvalHours ?? (await this.settings.get(BOOKING_SETTINGS.approvalExpiryHours.key, BOOKING_SETTINGS.approvalExpiryHours.fallback))) : 0;
    const rows = await tx.$queryRaw<LockedBooking[]>`
      SELECT id, status::text AS status, version, "customerId", "packageId", "editionId", currency, "departureDate", "requestExpiresAt", "approvalExpiresAt"
      FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = rows[0];
    if (!b) throw notFound('booking_not_found', 'Booking not found');
    const at = await dbNow(tx);
    const to = BOOKING_EVENT_TABLE[event][b.status];
    const departure = b.departureDate.toISOString().slice(0, 10);
    const departed = departure <= todayInBrisbane(at);

    if (SWEEP_EVENTS.has(event)) {
      // The sweeps: anything else, or a request or approval whose time has not come, is no change.
      const due = event === 'expire_request' ? b.requestExpiresAt : b.approvalExpiresAt;
      if (!to || !due || due.getTime() > at.getTime()) return { changed: false, status: b.status };
    } else {
      if (!to) {
        throw conflict('transition_not_allowed', 'This booking cannot change that way in its current state');
      }
      if (input.version !== undefined && input.version !== b.version) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
      // Task 22.8: nobody can pay before a trip that leaves today, so it is not sold any more, whoever approves it.
      if ((event === 'approve' || event === 'instant_approve') && departed) throw conflict('package_departed', 'This trip has already started');
      if ((event === 'approve' || event === 'instant_approve') && b.requestExpiresAt.getTime() <= at.getTime()) throw conflict('request_expired', 'This request has expired');
      // Task 21.4: the edition, shared until this commits (Booking → Edition). Staff may still confirm a booking whose
      // deposit was paid before its edition finished, never one of an edition that was called off.
      if (SELLING.has(event)) await assertEditionTakesSales(tx, b.editionId);
      if (event === 'confirm') await assertEditionNotCancelled(tx, b.editionId);
    }

    const approvalExpiresAt = to !== 'approved' ? null : approvalUntil(at, approvalHours, departure);
    const hooked = { id: b.id, customerId: b.customerId, packageId: b.packageId, currency: b.currency, from: b.status };
    const hookedEvent = HOOK_OF[event] ?? null;
    const hookCtx = { actor: input.actor, at, approvalExpiresAt, ...(input.cancellation ? { cancellation: input.cancellation } : {}) };
    if (hookedEvent) await this.hooks.run(hookedEvent, tx, hooked, hookCtx);

    // Going back to approved after a voided transfer is not a new approval: its date stays (the window to pay starts again).
    const column = event === 'deposit_uncovered' || NO_RELEASE.has(event) ? undefined : TIME_COLUMN[to];
    const reason = input.reason ?? null;
    // Compare-and-set: the row is locked, so 0 rows here means a bug, never a race; still a 409, never a silent write.
    // The payment states have no time column of their own: the audit log and the event carry the time.
    const updated = await tx.$executeRawUnsafe(
      `UPDATE bookings SET status = $2::"BookingStatus", version = version + 1, "updatedAt" = $3,
         ${column ? `"${column}" = $3,` : ''} "approvalExpiresAt" = COALESCE($4, "approvalExpiresAt"), "statusReason" = COALESCE($5, "statusReason"),
         "approvedInstantly" = ("approvedInstantly" OR $8::boolean)
       WHERE id = $1::uuid AND status = $6::"BookingStatus" AND version = $7`,
      b.id, to, at, approvalExpiresAt, RELEASING.has(to) && !NO_RELEASE.has(event) ? reason : null, b.status, b.version, event === 'instant_approve',
    );
    if (updated !== 1) throw conflict('booking_state_changed', 'This booking changed. Reload and try again.');

    let released = { places: 0, promo: false };
    if (RELEASING.has(to) && !NO_RELEASE.has(event)) {
      released = await this.release(tx, b.id, input.actor, at);
      // Places came back: the first person on the package's waiting list they fit is offered them, in this transaction (task 6.5).
      if (released.places > 0) await this.offers.promoteIn(tx, b.packageId, input.actor, at);
    }

    await this.audit.record(tx, {
      actor: input.actor, action: 'bookings.booking.status_changed', entityType: 'Booking', entityId: b.id, model: 'Booking',
      before: { status: b.status, customerId: b.customerId }, after: { status: to, customerId: b.customerId },
      reason, context: { event, from: b.status, to, releasedPlaces: released.places, promoReleased: released.promo },
    });
    const type = EVENT_TYPE[event] ?? STATUS_EVENT[to];
    if (!type) throw new AppError('booking_event_missing', `No event for booking status ${to}`);
    await this.outbox.publish(tx, {
      type, aggregateType: 'Booking', aggregateId: b.id, aggregateVersion: b.version + 1,
      payload: { bookingId: b.id, packageId: b.packageId, editionId: b.editionId, from: b.status, to }, actorType: input.actor.type, actorId: input.actor.id ?? undefined,
    });
    // After the new status is written, in the same transaction (task 3.2: the coverage rule after approval and confirmation).
    if (hookedEvent) await this.hooks.run(hookedEvent, tx, hooked, hookCtx, 'after');
    return { changed: true, from: b.status, to, at };
  }

  /**
   * Moves a booking to its next snapshot (task 6.3), compare-and-set on the version read under the caller's lock: the
   * totals and dates mirror the new snapshot (checked at commit by 0014's trigger). It never touches the status, which
   * only `transition` changes; returns the rows moved (0 means someone else moved it first). Task 22.1: a request that
   * nobody reviewed never expires after `requestExpiresBy`, the start of its new departure day, and an approval never after
   * `approvalExpiresBy`.
   */
  async moveToSnapshot(tx: Tx, bookingId: string, fromVersion: number, to: { totalMinor: bigint; depositMinor: bigint; departureDate: Date; returnDate: Date; balanceDueDate: Date; at: Date; requestExpiresBy?: Date; approvalExpiresBy?: Date }): Promise<number> {
    return tx.$executeRaw`
      UPDATE bookings SET "currentSnapshotVersion" = ${fromVersion + 1}, "totalMinor" = ${to.totalMinor}, "depositMinor" = ${to.depositMinor},
        "departureDate" = ${to.departureDate}, "returnDate" = ${to.returnDate}, "balanceDueDate" = ${to.balanceDueDate},
        "requestExpiresAt" = LEAST("requestExpiresAt", ${to.requestExpiresBy ?? null}::timestamptz),
        "approvalExpiresAt" = LEAST("approvalExpiresAt", ${to.approvalExpiresBy ?? null}::timestamptz), version = version + 1, "updatedAt" = ${to.at}
      WHERE id = ${bookingId}::uuid AND "currentSnapshotVersion" = ${fromVersion}`;
  }

  /**
   * Gives back the code and the stock, once even if two transitions race: the redemption and each claim are released
   * by a compare-and-set, and only what that statement released is returned to the pool.
   */
  private async release(tx: Tx, bookingId: string, actor: AuditActor, at: Date): Promise<{ places: number; promo: boolean }> {
    let promo = false;
    const redemption = await tx.promoRedemption.findFirst({ where: { bookingId, releasedAt: null }, select: { promoCodeId: true } });
    if (redemption) promo = await this.redemptions.releaseIn(tx, { promoCodeId: redemption.promoCodeId, bookingId, now: at });
    const claims = await tx.$queryRaw<Array<{ poolId: string; quantity: number }>>`
      UPDATE inventory_claims SET status = 'released', "releasedAt" = ${at}
      WHERE "bookingId" = ${bookingId}::uuid AND status = 'held'
      RETURNING "poolId"::text AS "poolId", quantity`;
    claims.sort((a, c) => (a.poolId < c.poolId ? -1 : a.poolId > c.poolId ? 1 : 0));
    for (const c of claims) await this.inventory.release(tx, c.poolId, c.quantity, { actor, bookingId });
    return { places: claims.reduce((n, c) => n + c.quantity, 0), promo };
  }
}
