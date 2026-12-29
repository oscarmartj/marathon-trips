import { Inject, Injectable } from '@nestjs/common';
import type { BookingStatus, SaleStatus } from '@mt/shared';
import type { AuditActor } from '../../platform/audit/audit.service';
import { notFound } from '../../platform/http/api-error';
import { editionTakesSales, effectiveSaleStatus, lockEditionTakesSales } from '../catalogue';
import { todayInBrisbane } from './request.service';
import { BOOKING_SETTINGS } from './settings';
import { BookingStateMachine } from './state-machine';
import type { TransitionResult } from './state-machine';
import { Tx, dbNow } from './support';

/**
 * Why a booking request cannot be confirmed on its own (task 10.4; plan docs/plans/10.4-instant-booking.md, section 4).
 * The order is the order of the checks.
 */
export const INSTANT_INELIGIBILITY = ['not_requested', 'not_catalogue', 'instant_off', 'edition_closed', 'package_not_on_sale', 'request_expired', 'departed', 'nothing_to_pay', 'stock_not_held'] as const;
export type InstantIneligibility = (typeof INSTANT_INELIGIBILITY)[number];

/** What the check reads, with the booking locked by the caller and its package shared. */
export interface InstantFacts {
  status: BookingStatus;
  /** A catalogue booking, not a bespoke one (a booking made from a quote is approved at once, so never a request). */
  fromCatalogue: boolean;
  instantBooking: boolean;
  /** Task 21.4: its edition was called off or finished. */
  editionClosed: boolean;
  packageDeleted: boolean;
  saleStatus: string;
  requestExpiresAt: Date;
  /** YYYY-MM-DD. */
  departureDate: string;
  totalMinor: bigint;
  depositMinor: bigint;
  /** Stock claims of the request that are no longer held (none, for a request). */
  claimsNotHeld: number;
}

/** Pure: the first reason a request cannot be confirmed on its own at `at`, or null when it can. */
export function instantEligibility(f: InstantFacts, at: Date): InstantIneligibility | null {
  if (f.status !== 'requested') return 'not_requested';
  if (!f.fromCatalogue) return 'not_catalogue';
  if (!f.instantBooking) return 'instant_off';
  if (f.editionClosed) return 'edition_closed';
  if (f.packageDeleted || f.saleStatus !== 'open') return 'package_not_on_sale';
  if (f.requestExpiresAt.getTime() <= at.getTime()) return 'request_expired';
  if (f.departureDate <= todayInBrisbane(at)) return 'departed';
  if (f.totalMinor <= 0n || f.depositMinor <= 0n) return 'nothing_to_pay';
  if (f.claimsNotHeld > 0) return 'stock_not_held';
  return null;
}

export interface InstantCheck {
  reason: InstantIneligibility | null;
  at: Date;
  /** When the request stops holding its stock (an attempt must end before it, plan review of the code, point 4). */
  requestExpiresAt: Date;
  /** The package setting, read with the check (task 10.4, D3: always true while instant booking is on). */
  autoConfirmOnDeposit: boolean;
}

/**
 * The instant approval of a booking request (task 10.4, plan sections 4 and 5). Payments calls it in the transaction
 * that records a payment the gateway confirmed, with the booking (and the payment) locked: the package is shared here,
 * so an owner switching instant booking off (or closing the edition, task 21.4) waits or is waited for. Nothing here moves stock.
 */
@Injectable()
export class BookingInstantApproval {
  constructor(@Inject(BookingStateMachine) private readonly machine: BookingStateMachine) {}

  /** The check, in the caller's transaction; `share` locks the package (the caller must hold the booking). */
  async check(tx: Tx, bookingId: string, share: boolean): Promise<InstantCheck> {
    type Row = Omit<InstantFacts, 'editionClosed' | 'saleStatus'> & { saleStatus: SaleStatus; editionStatus: string; editionCancelledAt: Date | null; editionId: string; autoConfirmOnDeposit: boolean };
    const rows = share
      ? await tx.$queryRaw<Row[]>`
          SELECT b.status::text AS status, (b.kind = 'catalogue') AS "fromCatalogue", p."instantBooking", p."deletedAt" IS NOT NULL AS "packageDeleted",
                 p."saleStatus"::text AS "saleStatus", e.status::text AS "editionStatus", e."cancelledAt" AS "editionCancelledAt", b."editionId"::text AS "editionId", p."autoConfirmOnDeposit", b."requestExpiresAt", to_char(b."departureDate", 'YYYY-MM-DD') AS "departureDate",
                 b."totalMinor", b."depositMinor", (SELECT count(*)::int FROM inventory_claims c WHERE c."bookingId" = b.id AND c.status <> 'held') AS "claimsNotHeld"
            FROM bookings b JOIN packages p ON p.id = b."packageId" JOIN race_editions e ON e.id = b."editionId" WHERE b.id = ${bookingId}::uuid FOR SHARE OF p`
      : await tx.$queryRaw<Row[]>`
          SELECT b.status::text AS status, (b.kind = 'catalogue') AS "fromCatalogue", p."instantBooking", p."deletedAt" IS NOT NULL AS "packageDeleted",
                 p."saleStatus"::text AS "saleStatus", e.status::text AS "editionStatus", e."cancelledAt" AS "editionCancelledAt", b."editionId"::text AS "editionId", p."autoConfirmOnDeposit", b."requestExpiresAt", to_char(b."departureDate", 'YYYY-MM-DD') AS "departureDate",
                 b."totalMinor", b."depositMinor", (SELECT count(*)::int FROM inventory_claims c WHERE c."bookingId" = b.id AND c.status <> 'held') AS "claimsNotHeld"
            FROM bookings b JOIN packages p ON p.id = b."packageId" JOIN race_editions e ON e.id = b."editionId" WHERE b.id = ${bookingId}::uuid`;
    const f = rows[0];
    if (!f) throw notFound('booking_not_found', 'Booking not found');
    // Task 21.4: with the package shared, the edition too (Package → Edition), read again under its own lock.
    const edition = { status: f.editionStatus, cancelledAt: f.editionCancelledAt };
    const editionOpen = share ? await lockEditionTakesSales(tx, f.editionId) : editionTakesSales(edition);
    const at = await dbNow(tx);
    return { reason: instantEligibility({ ...f, editionClosed: !editionOpen, saleStatus: effectiveSaleStatus(edition, f.saleStatus) }, at), at, requestExpiresAt: f.requestExpiresAt, autoConfirmOnDeposit: f.autoConfirmOnDeposit };
  }

  /**
   * The approval itself, through the state machine (event `instant_approve`: the approval's hooks run, the booking is
   * marked approvedInstantly and `bookings.booking.approved_instantly` is published). The approval's hours are read with
   * the caller's transaction: settings must not be read on another connection inside it.
   */
  async approve(tx: Tx, bookingId: string, actor: AuditActor): Promise<TransitionResult> {
    return this.machine.transition(tx, bookingId, 'instant_approve', { actor, approvalHours: await this.approvalHours(tx) });
  }

  /** The hours an approval lasts, read with the caller's transaction (the plan approval makes is dated from it). */
  async approvalHours(tx: Tx): Promise<number> {
    const row = await tx.setting.findUnique({ where: { key: BOOKING_SETTINGS.approvalExpiryHours.key }, select: { value: true } });
    return row ? BOOKING_SETTINGS.approvalExpiryHours.schema.parse(row.value) : BOOKING_SETTINGS.approvalExpiryHours.fallback;
  }
}
