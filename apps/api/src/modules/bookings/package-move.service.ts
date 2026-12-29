import { Inject, Injectable } from '@nestjs/common';
import type { BookingStatus, MovePackageDates, PackageMoveBlocker } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { canonicalJson, sha256Hex } from '../../platform/crypto/hmac';
import { PrismaService } from '../../platform/database/prisma.service';
import { runTransaction } from '../../platform/database/transaction';
import { OutboxService } from '../../platform/events/outbox.service';
import { conflict, notFound, unauthorised, unprocessable } from '../../platform/http/api-error';
import { PackageService, assertEditionTakesSales, lockPackage } from '../catalogue';
import type { ChangeGuard } from '../catalogue';
import { addDays } from '../pricing';
import { BookingAmendmentHooks } from './amendment-hooks';
import { amendmentBasisOf } from './amendment.service';
import { BookingCancellationHooks } from './cancellation-hooks';
import { activeCancellationRequest } from './cancellation.service';
import { BOOKING_EVENTS } from './manifest';
import { packageMovedTaskText } from './package-move-task';
import { readBookingForPayments } from './read';
import { REQUEST_TX_OPTIONS, mapLoadError, startOfDayInBrisbane, todayInBrisbane } from './request.service';
import { snapshotBreakdownSchema, snapshotConfigurationSchema } from './snapshot-schema';
import type { SnapshotBreakdown } from './snapshot-schema';
import { onTripDates } from './sold-terms';
import type { PackageDates } from './sold-terms';
import { BookingStateMachine, LIVE_STATES } from './state-machine';
import { Tx, dbNow, toDate } from './support';

/** How many times a move starts again because a booking was sold while it waited for the package. */
const MAX_ATTEMPTS = 5;
/** A move writes every booking of a package in one transaction, so it may run longer than the change of one booking. */
const MOVE_TX_OPTIONS = { ...REQUEST_TX_OPTIONS, timeout: 60_000 } as const;

export interface PackageMoveResult {
  created: boolean;
  moveId: string;
  movedBookings: number;
}
export interface MoveBlockerView {
  bookingId: string;
  reference: string;
  reason: PackageMoveBlocker;
}

type Actor = AuditActor & { id: string };
/** A booking of the package, with its current snapshot and the breakdown it would have on the new dates. */
interface Moving {
  id: string;
  reference: string;
  status: BookingStatus;
  /** Its departure as it stands. */
  departure: string;
  before: SnapshotBreakdown;
  after: SnapshotBreakdown;
}

/** Another booking was sold between locking the bookings and locking the package. */
class SoldMeanwhile extends Error {}

const refuses = { code: 'package_has_live_bookings', message: 'This package has bookings that were sold with these dates. Move the package and its bookings together instead.' } as const;

/**
 * Task 22.1: the ordinary change of a package's dates is refused while it has live bookings, because each of them copied
 * the dates when it was sold. The caller has the package locked FOR UPDATE, so no sale is half way.
 */
export const liveBookingsGuard: ChangeGuard = async (tx, target) => {
  if (target.kind !== 'package_dates') return null;
  const bookings = await tx.booking.count({ where: { packageId: target.packageId, status: { in: [...LIVE_STATES] } } });
  return bookings === 0 ? null : { ...refuses, details: { bookings, fields: target.fields } };
};

/**
 * Moves the dates of a package together with every live booking of it (task 22.1; plan
 * docs/plans/22.1-move-package-dates.md, section 4), all or nothing. Each booking gets a new snapshot, equal to the one
 * before but for its three dates, through the versioning of its amendments (6.3): no price is worked out here. Locks
 * Booking (by id) → Package → Edition, as every other step of a sale.
 */
@Injectable()
export class PackageMoveService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PackageService) private readonly packages: PackageService,
    @Inject(BookingStateMachine) private readonly machine: BookingStateMachine,
    @Inject(BookingAmendmentHooks) private readonly hooks: BookingAmendmentHooks,
    @Inject(BookingCancellationHooks) private readonly cancellations: BookingCancellationHooks,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** Once per Idempotency-Key: the same key and body give the move already made; another body is a 422. */
  async move(packageId: string, input: MovePackageDates, idempotencyKey: string, actor: AuditActor): Promise<PackageMoveResult> {
    if (!actor.id) throw unauthorised();
    const who = { ...actor, id: actor.id };
    const hashes = { key: sha256Hex(`package-date-move:${who.id}:${idempotencyKey}`), body: sha256Hex(canonicalJson({ packageId, ...input })) };
    for (let attempt = 1; ; attempt++) {
      try {
        return await runTransaction(this.prisma, (tx) => this.moveIn(tx, packageId, input, hashes, who), MOVE_TX_OPTIONS);
      } catch (err) {
        if (!(err instanceof SoldMeanwhile)) throw mapLoadError(err);
        if (attempt >= MAX_ATTEMPTS) throw conflict('busy_try_again', 'This package is being booked right now. Try again.');
      }
    }
  }

  private async moveIn(tx: Tx, packageId: string, input: MovePackageDates, hashes: { key: string; body: string }, actor: Actor): Promise<PackageMoveResult> {
    // 1. Every live booking, locked in id order, and only then the package: the order a payment, a change or a cancellation
    //    of any of them takes. What was sold in between is seen now that nothing more can be sold, and starts this again.
    const states = [...LIVE_STATES];
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM bookings WHERE "packageId" = ${packageId}::uuid AND status::text = ANY(${states}::text[]) ORDER BY id FOR UPDATE`;
    await lockPackage(tx, packageId, 'update');
    const done = await this.replay(tx, hashes);
    if (done) return done;
    const held = new Set(locked.map((b) => b.id));
    const rows = await tx.booking.findMany({
      where: { packageId, status: { in: states } }, orderBy: { id: 'asc' },
      select: { id: true, reference: true, status: true, currency: true, totalMinor: true, depositMinor: true, currentSnapshotVersion: true, departureDate: true, editionId: true, snapshots: true },
    });
    if (rows.some((b) => !held.has(b.id))) throw new SoldMeanwhile();

    // 2. The package: its version, its new dates and what it needs to stay on sale. Its edition must still take sales.
    const pkg = await tx.package.findFirst({ where: { id: packageId, deletedAt: null }, select: { editionId: true } });
    if (!pkg) throw notFound('package_not_found', 'Package not found');
    await assertEditionTakesSales(tx, pkg.editionId);
    const dates: PackageDates = { checkInDate: input.checkInDate, checkOutDate: input.checkOutDate, balanceDueDate: input.balanceDueDate };
    const { before } = await this.packages.moveDatesIn(tx, actor, packageId, { ...dates, version: input.version, reason: input.reason });
    const at = await dbNow(tx);
    const today = todayInBrisbane(at);
    if (rows.length > 0 && dates.balanceDueDate !== before.balanceDueDate && dates.balanceDueDate < today) {
      throw unprocessable('balance_due_in_past', 'The new balance date has already passed: every booking would be overdue at once');
    }

    // 3. Anything in the way stops all of it, before a booking is written.
    const moving = rows.map((b): Moving & { row: (typeof rows)[number] } => {
      const current = snapshotBreakdownSchema.parse(b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.priceBreakdown);
      return { id: b.id, reference: b.reference, status: b.status as BookingStatus, departure: b.departureDate.toISOString().slice(0, 10), before: current, after: snapshotBreakdownSchema.parse(onTripDates(current, dates)), row: b };
    });
    const blockers: MoveBlockerView[] = [];
    for (const m of moving) for (const reason of await this.blockersOf(tx, m, today)) blockers.push({ bookingId: m.id, reference: m.reference, reason });
    if (blockers.length > 0) throw conflict('package_move_blocked', 'Some bookings cannot be moved, so nothing was changed. Sort them out first.', { bookings: rows.length, blockers });

    // 4. The record of the move, and every booking with it.
    const move = await tx.packageDateMove.create({
      data: {
        packageId, fromCheckInDate: toDate(before.checkInDate), fromCheckOutDate: toDate(before.checkOutDate), fromBalanceDueDate: toDate(before.balanceDueDate),
        toCheckInDate: toDate(dates.checkInDate), toCheckOutDate: toDate(dates.checkOutDate), toBalanceDueDate: toDate(dates.balanceDueDate),
        bookings: rows.length, actorUserId: actor.id, requestKeyHash: hashes.key, requestBodyHash: hashes.body,
      },
      select: { id: true },
    });
    for (const m of moving) await this.moveBooking(tx, m, m.row, move.id, input.reason, hashes, actor, at);

    // 5. Nobody writes to the customers: staff do, from one task.
    if (rows.length > 0) {
      const edition = await tx.raceEdition.findUniqueOrThrow({ where: { id: pkg.editionId }, select: { year: true, race: { select: { name: true, slug: true } } } });
      const name = (edition.race.name as Record<string, string> | null)?.['en-AU'] ?? edition.race.slug;
      await this.tasks.createSystemIn(tx, { ...packageMovedTaskText(`${name} ${edition.year}`, before, dates, moving), entityType: 'Package', entityId: packageId, sourceRef: `bookings:package_moved:${move.id}` });
    }
    return { created: true, moveId: move.id, movedBookings: rows.length };
  }

  /** The move this key already made. Read with the package locked, so two requests with one key never both move it. */
  private async replay(tx: Tx, hashes: { key: string; body: string }): Promise<PackageMoveResult | null> {
    const row = await tx.packageDateMove.findUnique({ where: { requestKeyHash: hashes.key }, select: { id: true, requestBodyHash: true, bookings: true } });
    if (!row) return null;
    if (row.requestBodyHash !== hashes.body) throw unprocessable('idempotency_key_reused', 'This Idempotency-Key was used with a different request body');
    return { created: false, moveId: row.id, movedBookings: row.bookings };
  }

  /** Why this booking cannot move, all the reasons at once (plan section 4). */
  private async blockersOf(tx: Tx, m: Moving, today: string): Promise<PackageMoveBlocker[]> {
    const out: PackageMoveBlocker[] = [];
    if (m.departure <= today) out.push('trip_started');
    else if (m.after.departureDate <= today) out.push('new_dates_too_soon');
    // The travel voucher can be downloaded from here on, and nothing records whether it was.
    if (m.status === 'balance_paid') out.push('paid_in_full');
    if ((await this.hooks.money.facts(tx, m.id)).liveAttempt) out.push('payment_in_progress');
    const money = await this.cancellations.money.facts(tx, m.id);
    if (money.refundInFlight) out.push('refund_in_progress');
    if (money.disputeOpen) out.push('dispute_open');
    if (await activeCancellationRequest(tx, m.id, today)) out.push('cancellation_requested');
    return out;
  }

  /** A new snapshot with the new dates, the booking's move to it, its plan and the record of the change. */
  private async moveBooking(
    tx: Tx, m: Moving, b: { currency: string; totalMinor: bigint; depositMinor: bigint; currentSnapshotVersion: number; snapshots: Prisma.BookingSnapshotGetPayload<object>[] },
    moveId: string, reason: string, hashes: { key: string; body: string }, actor: Actor, at: Date,
  ): Promise<void> {
    const from = b.currentSnapshotVersion;
    const to = from + 1;
    const current = b.snapshots.find((s) => s.version === from)!;
    await tx.bookingSnapshot.create({
      data: {
        bookingId: m.id, version: to, kind: 'amendment', configuration: snapshotConfigurationSchema.parse(current.configuration), priceBreakdown: m.after as unknown as Prisma.InputJsonObject,
        totalMinor: current.totalMinor, depositMinor: current.depositMinor, currency: current.currency, priceVersionId: current.priceVersionId, engineVersion: current.engineVersion, cancellationPolicyId: current.cancellationPolicyId,
      },
    });
    const moved = await this.machine.moveToSnapshot(tx, m.id, from, {
      totalMinor: current.totalMinor, depositMinor: current.depositMinor, departureDate: toDate(m.after.departureDate), returnDate: toDate(m.after.returnDate), balanceDueDate: toDate(m.after.balanceDueDate), at,
      ...(m.status === 'requested' ? { requestExpiresBy: startOfDayInBrisbane(m.after.departureDate) } : {}),
    });
    if (moved !== 1) throw conflict('version_conflict', 'Someone else changed one of these bookings. Reload and try again.');

    const booking = (await readBookingForPayments(tx, { id: m.id }, true))!;
    const money = await this.hooks.money.moveDates(tx, booking, { actor, toVersion: to, balanceDueDate: m.after.balanceDueDate, lastDay: addDays(m.after.departureDate, -1) });
    const basis = await amendmentBasisOf(tx, m.id, b.snapshots.find((s) => s.version === 1)!, current.depositMinor);
    const row = await tx.bookingAmendment.create({
      data: {
        bookingId: m.id, currency: b.currency, fromVersion: from, toVersion: to, initiatedBy: 'staff', actorUserId: actor.id, reasonCode: 'other', changes: ['dates'], packageDateMoveId: moveId,
        previousTotalMinor: current.totalMinor, newTotalMinor: current.totalMinor, priceDifferenceMinor: 0n,
        collectedMinor: money.collectedMinor, outstandingMinor: money.outstandingMinor, creditPendingMinor: money.creditPendingMinor,
        basisPriceVersionId: basis.priceVersionId, basisAt: basis.at, requestKeyHash: hashes.key, requestBodyHash: hashes.body,
      },
      select: { id: true },
    });
    const view = (d: SnapshotBreakdown, version: number) => ({ currentSnapshotVersion: version, departureDate: d.departureDate, returnDate: d.returnDate, balanceDueDate: d.balanceDueDate, customerId: booking.customerId });
    await this.audit.record(tx, {
      actor, action: BOOKING_EVENTS.datesMoved, entityType: 'Booking', entityId: m.id, model: 'Booking', reason,
      before: view(m.before, from), after: view(m.after, to), context: { packageDateMoveId: moveId, amendmentId: row.id },
    });
    await this.outbox.publish(tx, {
      type: BOOKING_EVENTS.datesMoved, aggregateType: 'Booking', aggregateId: m.id, aggregateVersion: to,
      payload: { bookingId: m.id, packageDateMoveId: moveId, amendmentId: row.id, fromVersion: from, toVersion: to }, actorType: actor.type, actorId: actor.id,
    });
  }
}
