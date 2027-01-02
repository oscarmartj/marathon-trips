// What the customer can pay now (plan 3.1, section 4.3): the only place this is computed. "Collected" is net (task 3.3):
// succeeded payments less succeeded refunds, in this environment's mode; a reversed refund no longer counts. Payable
// amounts, coverage and the ledger all read this one number. The method is not an input: no surcharge can depend on it.
import { Prisma } from '../../../generated/prisma/client';

export interface ActiveItem {
  sequence: number;
  amountMinor: bigint;
}

export interface Payable {
  /** Sum of active items. */
  owedMinor: bigint;
  collectedMinor: bigint;
  outstandingMinor: bigint;
  /** The item a payment would cover up to, and its amount; null when nothing is due or the sequence is unknown. */
  next: { sequence: number; amountMinor: bigint } | null;
}

const max0 = (x: bigint) => (x > 0n ? x : 0n);

export function payable(items: readonly ActiveItem[], allocatableMinor: bigint, upToSequence?: number): Payable {
  // A receivable (money out beyond money in, task 4.5) is never asked for here: the customer owes the items, and what
  // is owed beyond them is a task for Oscar (plan 4.5, 14.5).
  const collectedMinor = max0(allocatableMinor);
  const sorted = [...items].sort((a, b) => a.sequence - b.sequence);
  const owed = sorted.reduce((s, i) => s + i.amountMinor, 0n);
  const outstanding = max0(owed - collectedMinor);
  let target: number | undefined = upToSequence;
  if (target === undefined) {
    // The first item not yet covered.
    let cumulative = 0n;
    for (const i of sorted) {
      cumulative += i.amountMinor;
      if (cumulative > collectedMinor) {
        target = i.sequence;
        break;
      }
    }
  }
  const upTo = target === undefined ? undefined : sorted.filter((i) => i.sequence <= target!);
  if (target === undefined || !sorted.some((i) => i.sequence === target) || !upTo) return { owedMinor: owed, collectedMinor, outstandingMinor: outstanding, next: null };
  const cumulative = upTo.reduce((s, i) => s + i.amountMinor, 0n);
  const amount = max0(cumulative - collectedMinor) < outstanding ? max0(cumulative - collectedMinor) : outstanding;
  return { owedMinor: owed, collectedMinor, outstandingMinor: outstanding, next: amount > 0n ? { sequence: target, amountMinor: amount } : null };
}

/** Where 3.2 plugs in the allocation table without touching routes or tests. */
export interface CollectedAmountSource {
  collected(db: import('../../../generated/prisma/client').Prisma.TransactionClient, bookingId: string, mode: 'test' | 'live'): Promise<bigint>;
}

/** The money of one booking in one mode (task 4.5, plan section 2). */
export interface BookingCash {
  /** Succeeded payments less succeeded refunds less chargebacks withdrawn and not reinstated: the cash we hold. */
  collectedMinor: bigint;
  /** App refunds requested or pending: already promised back, so no plan item may use them. */
  reservedMinor: bigint;
  /** Task 22.2: collected for another amount than we asked, and waiting for staff to accept it or give it back. */
  heldMinor: bigint;
  /** collected − reserved − held: what the allocation fills the plan with (negative is a receivable). */
  allocatableMinor: bigint;
  /** A succeeded payment exists (a voided transfer does not count). */
  everCollected: boolean;
}

/**
 * Task 22.2 (plan 22.2, section 3): what a booking's payments of another amount still hold for staff, in SQL: each one less
 * what was given back, is being given back or was charged back, so a refund of it is never taken off twice. `booking` is
 * the id's expression. Every reader that works out the money in SQL uses this one.
 */
export const heldSql = (booking: Prisma.Sql, mode: 'test' | 'live'): Prisma.Sql => Prisma.sql`COALESCE((
  SELECT sum(GREATEST(0, hp."amountMinor"
    - COALESCE((SELECT sum(hr."amountMinor") FROM refunds hr WHERE hr."paymentId" = hp.id AND (hr.status = 'succeeded'
        OR (hr.origin = 'app' AND (hr.status IN ('requested', 'pending') OR (hr.status = 'failed' AND hr."failureCode" = 'late_pending_at_gateway'))))), 0)
    - COALESCE((SELECT sum(hd."amountMinor") FROM disputes hd WHERE hd."paymentId" = hp.id AND hd."fundsWithdrawnAt" IS NOT NULL AND hd."fundsReinstatedAt" IS NULL), 0)))
  FROM payment_mismatches hm JOIN payments hp ON hp.id = hm."paymentId"
  WHERE hm."bookingId" = ${booking} AND hm.state = 'held' AND hp.status = 'succeeded' AND hp.mode = ${mode}::"PaymentMode"), 0)::bigint`;

type Db = import('../../../generated/prisma/client').Prisma.TransactionClient;

/**
 * The money of a booking in SQL, one expression per part (task 22.2). `booking` is the id's expression. Whoever needs what a
 * plan has been paid takes it from here (checked by a test): adding the payments up again forgets refunds, chargebacks or
 * money on hold sooner or later.
 */
export const cashSql = (booking: Prisma.Sql, mode: 'test' | 'live') => ({
  paid: Prisma.sql`COALESCE((SELECT sum(cp."amountMinor") FROM payments cp WHERE cp."bookingId" = ${booking} AND cp.mode = ${mode}::"PaymentMode" AND cp.status = 'succeeded'), 0)::bigint`,
  refunded: Prisma.sql`COALESCE((SELECT sum(cr."amountMinor") FROM refunds cr WHERE cr."bookingId" = ${booking} AND cr.mode = ${mode}::"PaymentMode" AND cr.status = 'succeeded'), 0)::bigint`,
  withdrawn: Prisma.sql`COALESCE((SELECT sum(cd."amountMinor") FROM disputes cd WHERE cd."bookingId" = ${booking} AND public.mt_disputes_count_for_booking(cd."paymentId") AND cd.mode = ${mode}::"PaymentMode" AND cd."fundsWithdrawnAt" IS NOT NULL AND cd."fundsReinstatedAt" IS NULL), 0)::bigint`,
  reserved: Prisma.sql`COALESCE((SELECT sum(cr."amountMinor") FROM refunds cr WHERE cr."bookingId" = ${booking} AND cr.mode = ${mode}::"PaymentMode" AND cr.origin = 'app'
    AND (cr.status IN ('requested', 'pending') OR (cr.status = 'failed' AND cr."failureCode" = 'late_pending_at_gateway'))), 0)::bigint`,
  held: heldSql(booking, mode),
});

/** `allocatableMinor` of bookingCash in SQL, for a query about many bookings. */
export const allocatableSql = (booking: Prisma.Sql, mode: 'test' | 'live'): Prisma.Sql => {
  const c = cashSql(booking, mode);
  return Prisma.sql`(${c.paid} - ${c.refunded} - ${c.withdrawn} - ${c.reserved} - ${c.held})::bigint`;
};

export async function bookingCash(db: Db, bookingId: string, mode: 'test' | 'live'): Promise<BookingCash> {
  const id = Prisma.sql`${bookingId}::uuid`;
  const c = cashSql(id, mode);
  const [r] = await db.$queryRaw<Array<{ paid: bigint; payments: bigint; refunded: bigint; reserved: bigint; withdrawn: bigint; held: bigint }>>`
    SELECT ${c.paid} AS paid, ${c.refunded} AS refunded, ${c.reserved} AS reserved, ${c.withdrawn} AS withdrawn, ${c.held} AS held,
      (SELECT count(*) FROM payments WHERE "bookingId" = ${id} AND mode = ${mode}::"PaymentMode" AND status = 'succeeded')::bigint AS payments`;
  const collected = r!.paid - r!.refunded - r!.withdrawn;
  return { collectedMinor: collected, reservedMinor: r!.reserved, heldMinor: r!.held, allocatableMinor: collected - r!.reserved - r!.held, everCollected: r!.payments > 0n };
}

/** What each of many bookings has paid towards its plan: `allocatableMinor` of bookingCash, in one query. */
export async function allocatableByBooking(db: Pick<Db, '$queryRaw'>, bookingIds: readonly string[], mode: 'test' | 'live'): Promise<Map<string, bigint>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ id: string; allocatable: bigint }>>`
    SELECT b.id::text AS id, ${allocatableSql(Prisma.sql`b.id`, mode)} AS allocatable FROM bookings b WHERE b.id = ANY(${[...bookingIds]}::uuid[])`;
  return new Map(rows.map((x) => [x.id, x.allocatable]));
}

/**
 * Task 22.2: money of this booking was collected for another amount or currency and staff have not decided yet (or what
 * they decided has not gone through). The customer is not asked to pay again meanwhile, and the booking does not expire.
 * One definition for every reader, in the database (migration 0070), as the bookings' expiry reads it too.
 */
export async function moneyOnHold(db: Pick<Db, '$queryRaw'>, bookingId: string): Promise<boolean> {
  const [r] = await db.$queryRaw<Array<{ held: boolean }>>`SELECT public.mt_booking_money_on_hold(${bookingId}::uuid) AS held`;
  return r?.held === true;
}

/**
 * What the plan is filled with (task 4.5): `allocatable` of bookingCash. Negative when money out exceeded money in
 * (a receivable); payable() never asks for that part.
 */
export const netCollectedSource: CollectedAmountSource = {
  async collected(db, bookingId, mode) {
    return (await bookingCash(db, bookingId, mode)).allocatableMinor;
  },
};
