import type { BookingStatus } from '@mt/shared';
import type { PackageDates } from './sold-terms';

/** In the order staff should call them: who has paid most first. */
const ORDER: ReadonlyArray<readonly [BookingStatus, string]> = [
  ['balance_paid', 'Paid in full'], ['confirmed', 'Confirmed'], ['deposit_paid', 'Deposit paid, not confirmed'], ['approved', 'Approved, deposit not paid'], ['requested', 'Requests not reviewed'],
];

const long = (iso: string): string => new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00.000Z`));

const TELL: readonly string[] = [
  'These bookings moved to the new dates, at the same price, and nobody was told: contact each customer.',
  'Documents downloaded before show the old dates, and payment links sent before may no longer work: ask the customer to download the documents again and send a new link if they need one.',
  'Quotes sent with the old dates can no longer be accepted: make new ones.',
];

/** The task that follows a move of a package (task 22.1): references, states and dates only, never a name or an address. */
export function packageMovedTaskText(
  trip: string, from: PackageDates, to: PackageDates, bookings: ReadonlyArray<{ reference: string; status: BookingStatus }>,
  first: { worseOff: readonly string[]; paidInFull: readonly string[]; timed: ReadonlyArray<{ name: string; departure: string }> },
): { title: string; description: string } {
  const n = bookings.length;
  const same = from.checkInDate === to.checkInDate && from.checkOutDate === to.checkOutDate && from.balanceDueDate === to.balanceDueDate;
  const lines = ORDER.flatMap(([status, label]) => {
    const refs = bookings.filter((b) => b.status === status).map((b) => b.reference);
    return refs.length === 0 ? [] : [`${label} (${refs.length}): ${refs.join(', ')}`];
  });
  return {
    title: n === 0 ? `${trip} moved: correct the times of its extras` : `${trip} moved: tell the customers of ${n} ${n === 1 ? 'booking' : 'bookings'}`,
    description: [
      // Who may lose money, and who may travel on the wrong day, before anything else.
      ...(first.worseOff.length > 0 ? [`These customers are worse off (other or fewer nights, a payment due sooner or a dearer cancellation): contact them first (${first.worseOff.length}): ${first.worseOff.join(', ')}`] : []),
      ...(first.paidInFull.length > 0 ? [`Paid in full, now or before a change: send the voucher again, the one already issued shows the old dates (${first.paidInFull.length}): ${first.paidInFull.join(', ')}`] : []),
      same
        ? `The package was already on ${long(to.checkInDate)} – ${long(to.checkOutDate)}, with the balance due on ${long(to.balanceDueDate)}. These bookings still had other dates.`
        : `The package moved from ${long(from.checkInDate)} – ${long(from.checkOutDate)} to ${long(to.checkInDate)} – ${long(to.checkOutDate)}. The balance is due on ${long(to.balanceDueDate)} (before: ${long(from.balanceDueDate)}).`,
      ...(n === 0 ? [] : TELL),
      ...(first.timed.length > 0 ? [`These extras have a time written by hand, which did not move. Correct it on the package: ${first.timed.map((x) => `${x.name} (${x.departure})`).join('; ')}.`] : []),
      'If the race day moved too, change it on the edition. Check the hotels, transfers and other suppliers.',
      '', ...lines,
    ].join('\n'),
  };
}
