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

export async function bookingCash(db: import('../../../generated/prisma/client').Prisma.TransactionClient, bookingId: string, mode: 'test' | 'live'): Promise<BookingCash> {
  const [r] = await db.$queryRaw<Array<{ paid: bigint; payments: bigint; refunded: bigint; reserved: bigint; withdrawn: bigint; held: bigint }>>`
    SELECT
      (SELECT COALESCE(sum("amountMinor"), 0) FROM payments WHERE "bookingId" = ${bookingId}::uuid AND mode = ${mode}::"PaymentMode" AND status = 'succeeded')::bigint AS paid,
      (SELECT count(*) FROM payments WHERE "bookingId" = ${bookingId}::uuid AND mode = ${mode}::"PaymentMode" AND status = 'succeeded')::bigint AS payments,
      (SELECT COALESCE(sum("amountMinor"), 0) FROM refunds WHERE "bookingId" = ${bookingId}::uuid AND mode = ${mode}::"PaymentMode" AND status = 'succeeded')::bigint AS refunded,
      (SELECT COALESCE(sum("amountMinor"), 0) FROM refunds WHERE "bookingId" = ${bookingId}::uuid AND mode = ${mode}::"PaymentMode" AND ((origin = 'app' AND status IN ('requested', 'pending')) OR (origin = 'app' AND status = 'failed' AND "failureCode" = 'late_pending_at_gateway')))::bigint AS reserved,
      (SELECT COALESCE(sum("amountMinor"), 0) FROM disputes WHERE "bookingId" = ${bookingId}::uuid AND mode = ${mode}::"PaymentMode" AND "fundsWithdrawnAt" IS NOT NULL AND "fundsReinstatedAt" IS NULL)::bigint AS withdrawn,
      ${heldSql(Prisma.sql`${bookingId}::uuid`, mode)} AS held`;
  const collected = r!.paid - r!.refunded - r!.withdrawn;
  return { collectedMinor: collected, reservedMinor: r!.reserved, heldMinor: r!.held, allocatableMinor: collected - r!.reserved - r!.held, everCollected: r!.payments > 0n };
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
