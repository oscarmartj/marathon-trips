import type { BookingStatus } from '@mt/shared';
import { editionTakesPayment, lockEditionTakesPayment } from '../catalogue';
import { balanceDueOn } from '../pricing';
import type { Tx } from './support';

/** What the payments module reads about a booking (task 3.1): status, the current snapshot's amounts and the dates. */
export interface BookingForPayments {
  id: string;
  reference: string;
  customerId: string;
  status: BookingStatus;
  currency: string;
  /** From the current snapshot (the booking mirrors it, checked at commit). */
  totalMinor: bigint;
  depositMinor: bigint;
  /** When its balance is really due: the date it was sold with, never after it leaves (task 22.8). */
  balanceDueDate: Date;
  departureDate: Date;
  residenceCountry: string;
  approvalExpiresAt: Date | null;
  /** The package's setting, read now (plan 3.2, assumption 4): it is not part of the snapshot. */
  autoConfirmOnDeposit: boolean;
  /** Task 10.4: the package's instant booking, read now, and whether the system approved this booking. */
  instantBooking: boolean;
  approvedInstantly: boolean;
  editionId: string;
  /**
   * Task 21.4: its edition closed, so no payment can start for it (409 edition_closed): a called-off edition takes none; a
   * finished one only from a booking whose deposit is already in. Money that arrives anyway is always recorded.
   */
  paymentsClosed: boolean;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

/** Booking states in which the deposit is in: the trip was sold. */
const SOLD: readonly BookingStatus[] = ['deposit_paid', 'confirmed', 'balance_paid', 'completed'];

declare const lockedBooking: unique symbol;

/**
 * A booking read FOR UPDATE in the caller's transaction (plan 3.2, section 11, point 11). Payments needs one to lock a
 * payment, so the global order Booking → Payment (plan 0.1, 6.3) is checked by the compiler.
 */
export type LockedBooking = BookingForPayments & { readonly [lockedBooking]: true };

/**
 * Reads a booking with the amounts of its current snapshot (plan 3.1, section 4.2). `lock` takes the booking row
 * FOR UPDATE, first in the global lock order (plan 0.1, 6.3); without it, a plain read.
 */
export async function readBookingForPayments(tx: Tx, where: { id: string } | { reference: string }, lock: true): Promise<LockedBooking | null>;
export async function readBookingForPayments(tx: Tx, where: { id: string } | { reference: string }, lock?: false): Promise<BookingForPayments | null>;
export async function readBookingForPayments(tx: Tx, where: { id: string } | { reference: string }, lock = false): Promise<BookingForPayments | null> {
  const byId = 'id' in where;
  const value = byId ? where.id : where.reference;
  // Task 6.3: the booking row is locked on its own first. Locking it in the join below would, after waiting for a change
  // that moved `currentSnapshotVersion`, re-check the old snapshot row against the new version and find nothing (READ
  // COMMITTED re-evaluates only the locked row): a 404 for a booking that exists.
  if (lock) await tx.$queryRawUnsafe(`SELECT b.id FROM bookings b WHERE ${byId ? 'b.id = $1::uuid' : 'b.reference = $1'} FOR UPDATE OF b`, value);
  const rows = await tx.$queryRawUnsafe<Array<Omit<BookingForPayments, 'paymentsClosed'> & { editionStatus: string; editionCancelledAt: Date | null }>>(
    `SELECT b.id::text AS id, b.reference, b."customerId"::text AS "customerId", b.status::text AS status, b.currency,
            s."totalMinor", s."depositMinor", b."balanceDueDate", b."departureDate", b."residenceCountry", b."approvalExpiresAt",
            p."autoConfirmOnDeposit", p."instantBooking", b."approvedInstantly",
            b."editionId"::text AS "editionId", e.status::text AS "editionStatus", e."cancelledAt" AS "editionCancelledAt"
       FROM bookings b JOIN booking_snapshots s ON s."bookingId" = b.id AND s.version = b."currentSnapshotVersion"
       JOIN packages p ON p.id = b."packageId" JOIN race_editions e ON e.id = b."editionId"
      WHERE ${byId ? 'b.id = $1::uuid' : 'b.reference = $1'}`,
    value,
  );
  if (!rows[0]) return null;
  const { editionStatus, editionCancelledAt, ...b } = rows[0];
  const balanceDueDate = new Date(`${balanceDueOn(day(b.balanceDueDate), day(b.departureDate))}T00:00:00.000Z`);
  return { ...b, balanceDueDate, paymentsClosed: !editionTakesPayment({ status: editionStatus, cancelledAt: editionCancelledAt }, SOLD.includes(b.status)) };
}

/**
 * Task 21.4: whether a payment can start for this booking, with its edition shared until the caller commits (Booking →
 * Edition), so an edition that is being called off is waited for. `paymentsClosed` is the same answer without the lock.
 */
export const lockPaymentsOpen = (tx: Tx, b: Pick<LockedBooking, 'editionId' | 'status'>): Promise<boolean> => lockEditionTakesPayment(tx, b.editionId, SOLD.includes(b.status));

/** What automations read about a booking (task 7.4): ids and codes for conditions, and what its emails need. */
export interface BookingForAutomations {
  id: string;
  reference: string;
  status: BookingStatus;
  packageId: string;
  editionId: string;
  raceId: string;
  fromQuote: boolean;
  tagIds: string[];
  customer: { id: string; email: string; givenName: string; preferredLocale: string; unavailable: boolean };
  trip: { raceName: unknown; year: number; packageName: unknown };
}

/** A plain read, no lock. Null when the booking does not exist. */
export async function readBookingForAutomations(tx: Tx, id: string): Promise<BookingForAutomations | null> {
  const b = await tx.booking.findUnique({
    where: { id },
    select: {
      id: true, reference: true, status: true, packageId: true, editionId: true, quote: { select: { id: true } },
      customer: { select: { id: true, email: true, givenName: true, preferredLocale: true, anonymisedAt: true, deletedAt: true } },
      package: { select: { name: true } }, edition: { select: { year: true, raceId: true, race: { select: { name: true } } } },
    },
  });
  if (!b) return null;
  const tags = await tx.tagging.findMany({ where: { entityType: 'Booking', entityId: id }, select: { tagId: true }, orderBy: { tagId: 'asc' } });
  return {
    id: b.id, reference: b.reference, status: b.status as BookingStatus, packageId: b.packageId, editionId: b.editionId, raceId: b.edition.raceId,
    fromQuote: !!b.quote, tagIds: tags.map((t) => t.tagId),
    customer: { id: b.customer.id, email: b.customer.email, givenName: b.customer.givenName, preferredLocale: b.customer.preferredLocale, unavailable: !!(b.customer.anonymisedAt || b.customer.deletedAt) },
    trip: { raceName: b.edition.race.name, year: b.edition.year, packageName: b.package.name },
  };
}

/** Bookings whose balance falls due on one date for one edition (task 7.3). Counts only: no customer and no amount. */
export interface BalancesDueForCalendar {
  editionId: string;
  dueDate: string;
  bookings: number;
}

/** A plain read, no lock. Bookings with a deposit paid or confirmed still owe their balance; the others do not. */
export async function readBalancesDueForCalendar(tx: Tx, from: string, to: string, editionId?: string): Promise<BalancesDueForCalendar[]> {
  // Task 22.8: a balance is due by the day the booking leaves, which extra nights may put before the package's date.
  const range = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) };
  const rows = await tx.booking.groupBy({
    by: ['editionId', 'balanceDueDate', 'departureDate'],
    where: { status: { in: ['deposit_paid', 'confirmed'] }, OR: [{ balanceDueDate: range }, { departureDate: range }], ...(editionId ? { editionId } : {}) },
    _count: { _all: true },
  });
  const due = new Map<string, BalancesDueForCalendar>();
  for (const r of rows) {
    const dueDate = balanceDueOn(day(r.balanceDueDate), day(r.departureDate));
    if (dueDate < from || dueDate > to) continue;
    const key = `${dueDate}:${r.editionId}`;
    due.set(key, { editionId: r.editionId, dueDate, bookings: (due.get(key)?.bookings ?? 0) + r._count._all });
  }
  return [...due.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, d]) => d);
}
