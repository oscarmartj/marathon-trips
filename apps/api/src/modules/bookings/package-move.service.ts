import { Inject, Injectable } from '@nestjs/common';
import type { BookingStatus, MovePackageDates, PackageMoveBlocker, PackageMoveWorse } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { canonicalJson, sha256Hex } from '../../platform/crypto/hmac';
import { PrismaService } from '../../platform/database/prisma.service';
import { runTransaction } from '../../platform/database/transaction';
import { OutboxService } from '../../platform/events/outbox.service';
import { SettingsService } from '../../platform/flags/flags.service';
import { conflict, notFound, unauthorised, unprocessable } from '../../platform/http/api-error';
import { PackageService, assertEditionTakesSales, lockPackage } from '../catalogue';
import type { ChangeGuard } from '../catalogue';
import { CancellationPolicyService, PricingError, balanceDueOn, daysBetween, latestDeadlines, quoteCancellation } from '../pricing';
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
import { PACKAGE_MOVE_SETTINGS } from './settings';
import { onTripDates, packageDatesOf } from './sold-terms';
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

/**
 * A customer who would be worse off, why, and everything the reasons speak of before and after the move: what cancelling
 * today keeps (minor units), the first and last day, the nights, and what falls due sooner.
 */
export interface WorseOffView {
  bookingId: string;
  reference: string;
  why: PackageMoveWorse[];
  currency: string;
  penaltyBeforeMinor: string;
  penaltyAfterMinor: string;
  departureBefore: string;
  departureAfter: string;
  returnBefore: string;
  returnAfter: string;
  nightsBefore: number;
  nightsAfter: number;
  dueSooner: Array<{ amountMinor: string; before: string; after: string }>;
}
/** A booking that is or once was paid in full: its customer may hold a travel voucher with the old dates. */
export interface PaidInFullView {
  bookingId: string;
  reference: string;
}
/** What a person has to say yes to, by name, before a package moves; `digest` stands for exactly these lists. */
interface Confirmation {
  worseOff: WorseOffView[];
  paidInFull: PaidInFullView[];
  digest: string;
}

type Actor = AuditActor & { id: string };
/** A booking of the package, with its current snapshot and the breakdown it would have on the new dates. */
interface Moving {
  id: string;
  reference: string;
  status: BookingStatus;
  currency: string;
  /** Its departure as it stands. */
  departure: string;
  before: SnapshotBreakdown;
  after: SnapshotBreakdown;
}

/** Another booking was sold between locking the bookings and locking the package. */
class SoldMeanwhile extends Error {}

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const enAU = (name: unknown): string | null => (name as Record<string, string> | null)?.['en-AU'] ?? null;
const sameDates = (a: PackageDates, b: PackageDates): boolean => a.checkInDate === b.checkInDate && a.checkOutDate === b.checkOutDate && a.balanceDueDate === b.balanceDueDate;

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
 * before but for its three dates, through the versioning of its amendments (6.3): no price is worked out here. Customers
 * who end up worse off, and bookings that may have a voucher, move only when a person confirms them by name. Locks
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
    @Inject(CancellationPolicyService) private readonly policies: CancellationPolicyService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  /** Once per Idempotency-Key: the same key and body give the move already made; another body is a 422. */
  async move(packageId: string, input: MovePackageDates, idempotencyKey: string, actor: AuditActor): Promise<PackageMoveResult> {
    if (!actor.id) throw unauthorised();
    const who = { ...actor, id: actor.id };
    const hashes = { key: sha256Hex(`package-date-move:${who.id}:${idempotencyKey}`), body: sha256Hex(canonicalJson({ packageId, ...input })) };
    // Read before the transaction, as every setting.
    const paidInFullBlocks = await this.settings.get(PACKAGE_MOVE_SETTINGS.paidInFullBlocks.key, PACKAGE_MOVE_SETTINGS.paidInFullBlocks.fallback);
    for (let attempt = 1; ; attempt++) {
      try {
        return await runTransaction(this.prisma, (tx) => this.moveIn(tx, packageId, input, hashes, who, paidInFullBlocks), MOVE_TX_OPTIONS);
      } catch (err) {
        if (!(err instanceof SoldMeanwhile)) throw mapLoadError(err);
        if (attempt >= MAX_ATTEMPTS) throw conflict('busy_try_again', 'This package is being booked right now. Try again.');
      }
    }
  }

  /** How many live bookings a package has, and how many have other dates than the package itself (sold before task 22.1). */
  async datesOf(packageId: string): Promise<{ liveBookings: number; outOfStep: number }> {
    const pkg = await this.prisma.package.findFirst({ where: { id: packageId, deletedAt: null }, select: { checkInDate: true, checkOutDate: true, balanceDueDate: true } });
    if (!pkg) throw notFound('package_not_found', 'Package not found');
    const dates = { checkInDate: ymd(pkg.checkInDate), checkOutDate: ymd(pkg.checkOutDate), balanceDueDate: ymd(pkg.balanceDueDate) };
    const rows = await this.prisma.booking.findMany({ where: { packageId, status: { in: [...LIVE_STATES] } }, select: { currentSnapshotVersion: true, snapshots: { select: { version: true, priceBreakdown: true } } } });
    const behind = rows.filter((b) => !sameDates(packageDatesOf(b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.priceBreakdown as unknown as SnapshotBreakdown), dates));
    return { liveBookings: rows.length, outOfStep: behind.length };
  }

  private async moveIn(tx: Tx, packageId: string, input: MovePackageDates, hashes: { key: string; body: string }, actor: Actor, paidInFullBlocks: boolean): Promise<PackageMoveResult> {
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
    const { before, changed } = await this.packages.moveDatesIn(tx, actor, packageId, { ...dates, version: input.version, reason: input.reason });
    const at = await dbNow(tx);
    const today = todayInBrisbane(at);

    // 3. The bookings that do not have these dates yet: usually all of them, or, for a package that moved before task 22.1,
    //    only those left behind.
    const moving = rows.map((b): Moving & { row: (typeof rows)[number] } => {
      const current = snapshotBreakdownSchema.parse(b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.priceBreakdown);
      return { id: b.id, reference: b.reference, status: b.status as BookingStatus, currency: b.currency, departure: b.departureDate.toISOString().slice(0, 10), before: current, after: snapshotBreakdownSchema.parse(onTripDates(current, dates)), row: b };
    }).filter((m) => !sameDates(packageDatesOf(m.before), dates));
    if (!changed && moving.length === 0) throw unprocessable('package_dates_unchanged', 'The package and its bookings already have these dates');
    if (dates.balanceDueDate < today && moving.some((m) => m.status !== 'balance_paid' && m.before.balanceDueDate !== dates.balanceDueDate)) {
      throw unprocessable('balance_due_in_past', 'The new balance date has already passed: every booking would be overdue at once');
    }

    // 4. Anything in the way stops all of it, before a booking is written. Then whoever is worse off, or already has a
    //    voucher, moves only if a person said yes to exactly that list.
    const blockers: MoveBlockerView[] = [];
    for (const m of moving) for (const reason of await this.blockersOf(tx, m, today, paidInFullBlocks)) blockers.push({ bookingId: m.id, reference: m.reference, reason });
    if (blockers.length > 0) throw conflict('package_move_blocked', 'Some bookings cannot be moved, so nothing was changed. Sort them out first.', { bookings: moving.length, blockers });
    const ask = await this.confirmationOf(tx, packageId, dates, moving, today);
    if ((ask.worseOff.length > 0 || ask.paidInFull.length > 0 || input.confirmationDigest !== undefined) && input.confirmationDigest !== ask.digest) {
      throw conflict('package_move_needs_confirmation', input.confirmationDigest === undefined ? 'This move needs a yes for the bookings listed: nothing was changed.' : 'The bookings to confirm have changed since they were shown: nothing was changed. Look at them again.', {
        bookings: moving.length, worseOff: ask.worseOff, paidInFull: ask.paidInFull, confirmationDigest: ask.digest, stale: input.confirmationDigest !== undefined,
      });
    }

    // 5. The record of the move, and every booking with it.
    const move = await tx.packageDateMove.create({
      data: {
        packageId, fromCheckInDate: toDate(before.checkInDate), fromCheckOutDate: toDate(before.checkOutDate), fromBalanceDueDate: toDate(before.balanceDueDate),
        toCheckInDate: toDate(dates.checkInDate), toCheckOutDate: toDate(dates.checkOutDate), toBalanceDueDate: toDate(dates.balanceDueDate),
        bookings: moving.length, actorUserId: actor.id, requestKeyHash: hashes.key, requestBodyHash: hashes.body,
      },
      select: { id: true },
    });
    for (const m of moving) await this.moveBooking(tx, m, m.row, move.id, input.reason, hashes, actor, at, ask);

    // 6. Nobody writes to the customers: staff do, from one task.
    // Times written by hand on the extras stay as they are: somebody has to correct them.
    const extras = !changed ? [] : await tx.extra.findMany({ where: { packageId, deletedAt: null }, select: { name: true, schedule: true }, orderBy: { createdAt: 'asc' } });
    const timed = extras.flatMap((x) => {
      const departure = (x.schedule as { departure?: string } | null)?.departure?.trim();
      return departure ? [{ name: enAU(x.name) ?? 'Extra', departure }] : [];
    });
    if (moving.length > 0 || timed.length > 0) {
      const edition = await tx.raceEdition.findUniqueOrThrow({ where: { id: pkg.editionId }, select: { year: true, race: { select: { name: true, slug: true } } } });
      const name = enAU(edition.race.name) ?? edition.race.slug;
      await this.tasks.createSystemIn(tx, { ...packageMovedTaskText(`${name} ${edition.year}`, before, dates, moving, { worseOff: ask.worseOff.map((w) => w.reference), paidInFull: ask.paidInFull.map((x) => x.reference), timed }), entityType: 'Package', entityId: packageId, sourceRef: `bookings:package_moved:${move.id}` });
    }
    return { created: true, moveId: move.id, movedBookings: moving.length };
  }

  /** The move this key already made. Read with the package locked, so two requests with one key never both move it. */
  private async replay(tx: Tx, hashes: { key: string; body: string }): Promise<PackageMoveResult | null> {
    const row = await tx.packageDateMove.findUnique({ where: { requestKeyHash: hashes.key }, select: { id: true, requestBodyHash: true, bookings: true } });
    if (!row) return null;
    if (row.requestBodyHash !== hashes.body) throw unprocessable('idempotency_key_reused', 'This Idempotency-Key was used with a different request body');
    return { created: false, moveId: row.id, movedBookings: row.bookings };
  }

  /** Why this booking cannot move, all the reasons at once (plan section 4). */
  private async blockersOf(tx: Tx, m: Moving, today: string, paidInFullBlocks: boolean): Promise<PackageMoveBlocker[]> {
    const out: PackageMoveBlocker[] = [];
    if (m.departure <= today) out.push('trip_started');
    else if (m.after.departureDate <= today) out.push('new_dates_too_soon');
    if (paidInFullBlocks && m.status === 'balance_paid') out.push('paid_in_full');
    if ((await this.hooks.money.facts(tx, m.id)).liveAttempt) out.push('payment_in_progress');
    const money = await this.cancellations.money.facts(tx, m.id);
    if (money.refundInFlight) out.push('refund_in_progress');
    if (money.disputeOpen) out.push('dispute_open');
    if (await activeCancellationRequest(tx, m.id, today)) out.push('cancellation_requested');
    return out;
  }

  /**
   * Who has to be named and confirmed. Worse off, for any of these reasons:
   * - cancelling today would keep more of the customer's money after the move (the same engine as a cancellation);
   * - the trip leaves earlier, so every later step of the penalty comes sooner, even if the stay only grows;
   * - the stay loses a night it had. The same number of nights on other days counts: the customer booked those days;
   * - something they still owe falls due earlier, in the plan the move would write.
   * A move that only adds nights at the end, or only delays what is owed, asks nothing.
   * Paid in full, now or once: see `mayHoldVoucher`. The digest covers the dates, the references and every amount, so a yes
   * given for another list, or on another day's tier, is refused.
   */
  private async confirmationOf(tx: Tx, packageId: string, dates: PackageDates, moving: readonly (Moving & { row: { currentSnapshotVersion: number; snapshots: Prisma.BookingSnapshotGetPayload<object>[] } })[], today: string): Promise<Confirmation> {
    const worseOff: WorseOffView[] = [];
    for (const m of moving) {
      const snapshot = m.row.snapshots.find((s) => s.version === m.row.currentSnapshotVersion)!;
      const policy = await this.policies.frozen(tx, snapshot.cancellationPolicyId);
      const money = await this.cancellations.money.facts(tx, m.id);
      const places = m.before.configuration.rooms.reduce((n, r) => n + r.travellers.length, 0);
      const penaltyOn = (departureDate: string): bigint => {
        try {
          return quoteCancellation({
            policy, status: m.status, operatorCancelled: false, departureDate, effectiveDate: today, baseTotalMinor: snapshot.totalMinor, places, currency: m.currency, heldMinor: money.collectedMinor - money.disputedMinor,
          }).penaltyMinor;
        } catch (err) {
          // Fails closed, as a cancellation does: a penalty that cannot be worked out is never taken as no change.
          if (err instanceof PricingError) throw conflict(err.code, `The cancellation policy of booking ${m.reference} cannot be applied, so nothing was changed`);
          throw err;
        }
      };
      const [before, after] = [penaltyOn(m.departure), penaltyOn(m.after.departureDate)];
      const [nightsBefore, nightsAfter] = [daysBetween(m.departure, m.before.returnDate), daysBetween(m.after.departureDate, m.after.returnDate)];
      const losesNight = m.after.departureDate > m.departure || m.after.returnDate < m.before.returnDate;
      const dueSooner = await this.hooks.moveDue.dueSooner(tx, m.id, { balanceDueDate: balanceDueOn(m.after.balanceDueDate, m.after.departureDate), departureDate: m.after.departureDate });
      const why: PackageMoveWorse[] = [];
      if (after > before) why.push('penalty_higher_today');
      if (m.after.departureDate < m.departure) why.push('penalty_rises_sooner');
      if (nightsAfter < nightsBefore) why.push('fewer_nights');
      else if (losesNight) why.push('other_nights');
      if (dueSooner.length > 0) why.push('payment_due_sooner');
      if (why.length > 0) {
        worseOff.push({
          bookingId: m.id, reference: m.reference, why, currency: m.currency, penaltyBeforeMinor: before.toString(), penaltyAfterMinor: after.toString(), departureBefore: m.departure, departureAfter: m.after.departureDate,
          returnBefore: m.before.returnDate, returnAfter: m.after.returnDate, nightsBefore, nightsAfter, dueSooner: dueSooner.map((d) => ({ ...d, amountMinor: d.amountMinor.toString() })),
        });
      }
    }
    const vouchers = await this.mayHoldVoucher(tx, moving);
    const paidInFull = moving.filter((m) => vouchers.has(m.id)).map((m) => ({ bookingId: m.id, reference: m.reference }));
    return { worseOff, paidInFull, digest: sha256Hex(canonicalJson({ packageId, dates, worseOff, paidInFull })) };
  }

  /**
   * The bookings whose customer may hold a travel voucher. It can be downloaded from the moment a booking is paid in full,
   * and stays with the customer if a later change makes the booking owe money again. Travel documents are made when they are
   * downloaded and nothing records it, so what tells is the audit of the state machine: was it ever `balance_paid`? The
   * documents that are stored, receipts and notes, say nothing about the days of the trip.
   */
  private async mayHoldVoucher(tx: Tx, moving: readonly Moving[]): Promise<Set<string>> {
    const once = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT "entityId"::text AS id FROM audit_logs
      WHERE "entityType" = 'Booking' AND "entityId" = ANY(${moving.map((m) => m.id)}::uuid[]) AND action = 'bookings.booking.status_changed'
        AND changes -> '_context' ->> 'to' = 'balance_paid'`;
    return new Set([...moving.filter((m) => m.status === 'balance_paid').map((m) => m.id), ...once.map((r) => r.id)]);
  }

  /** A new snapshot with the new dates, the booking's move to it, its plan and the record of the change. */
  private async moveBooking(
    tx: Tx, m: Moving, b: { currency: string; totalMinor: bigint; depositMinor: bigint; currentSnapshotVersion: number; snapshots: Prisma.BookingSnapshotGetPayload<object>[] },
    moveId: string, reason: string, hashes: { key: string; body: string }, actor: Actor, at: Date, ask: Confirmation,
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
      // As for a sale: the deposit is due the day its approval expires.
      ...(m.status === 'approved' ? { approvalExpiresBy: latestDeadlines(m.after.departureDate).approvalEnds } : {}),
    });
    if (moved !== 1) throw conflict('version_conflict', 'Someone else changed one of these bookings. Reload and try again.');

    const booking = (await readBookingForPayments(tx, { id: m.id }, true))!;
    const money = await this.hooks.money.moveDates(tx, booking, { actor, toVersion: to, balanceDueDate: balanceDueOn(m.after.balanceDueDate, m.after.departureDate), departureDate: m.after.departureDate });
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
    const worse = ask.worseOff.find((w) => w.bookingId === m.id);
    const paidInFull = ask.paidInFull.some((x) => x.bookingId === m.id);
    const view = (d: SnapshotBreakdown, version: number) => ({ currentSnapshotVersion: version, departureDate: d.departureDate, returnDate: d.returnDate, balanceDueDate: d.balanceDueDate, customerId: booking.customerId });
    await this.audit.record(tx, {
      actor, action: BOOKING_EVENTS.datesMoved, entityType: 'Booking', entityId: m.id, model: 'Booking', reason,
      before: view(m.before, from), after: { ...view(m.after, to), ...(worse ? { confirmedWorseOff: worse.why } : {}) }, fieldClasses: { confirmedWorseOff: 'nopii' }, context: {
        packageDateMoveId: moveId, amendmentId: row.id,
        // What a person said yes to for this booking: its reasons (above), its amounts, and the list it was part of.
        ...(worse ? { penaltyBeforeMinor: worse.penaltyBeforeMinor, penaltyAfterMinor: worse.penaltyAfterMinor } : {}),
        ...(paidInFull ? { confirmedPaidInFull: true } : {}),
        ...(worse || paidInFull ? { confirmationDigest: ask.digest } : {}),
      },
    });
    await this.outbox.publish(tx, {
      type: BOOKING_EVENTS.datesMoved, aggregateType: 'Booking', aggregateId: m.id, aggregateVersion: to,
      payload: { bookingId: m.id, packageDateMoveId: moveId, amendmentId: row.id, fromVersion: from, toVersion: to }, actorType: actor.type, actorId: actor.id,
    });
  }
}
