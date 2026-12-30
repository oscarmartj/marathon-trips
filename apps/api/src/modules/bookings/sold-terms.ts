import { addDays } from '../pricing';
import type { SoldTerms } from '../pricing';
import type { SnapshotBreakdown } from './snapshot-schema';

/** The dates a package had for a booking: its snapshot's, without the extra nights. */
export interface PackageDates {
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
}

type Dated = Pick<SnapshotBreakdown, 'departureDate' | 'returnDate' | 'balanceDueDate'> & { configuration: { extraNightsBefore: number; extraNightsAfter: number } };

export const packageDatesOf = (b: Dated): PackageDates => ({
  checkInDate: addDays(b.departureDate, b.configuration.extraNightsBefore), checkOutDate: addDays(b.returnDate, -b.configuration.extraNightsAfter), balanceDueDate: b.balanceDueDate,
});

/** The same price on a package with these dates: only the three dates change, and the booking keeps its extra nights. */
export const onTripDates = <T extends Dated>(b: T, d: PackageDates): T => ({
  ...b, departureDate: addDays(d.checkInDate, -b.configuration.extraNightsBefore), returnDate: addDays(d.checkOutDate, b.configuration.extraNightsAfter), balanceDueDate: d.balanceDueDate,
});

/**
 * Task 22.1: what a booking was sold with, from its first snapshot. A change of the booking is priced on this, never on
 * the package as it is now. A booking sold before the deposit terms were kept holds on to the amount of its deposit.
 */
export function soldTermsOf(first: SnapshotBreakdown, depositMinor: bigint): SoldTerms {
  const t = first.depositTerms;
  const deposit = !t ? { mode: 'per_booking' as const, amountMinor: depositMinor } : t.mode === 'percent' ? t : { mode: t.mode, amountMinor: BigInt(t.amountMinor) };
  return { ...packageDatesOf(first), deposit };
}
