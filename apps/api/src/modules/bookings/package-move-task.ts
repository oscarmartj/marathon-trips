import type { BookingStatus } from '@mt/shared';
import type { PackageDates } from './sold-terms';

/** In the order staff should call them: who has paid most first. */
const ORDER: ReadonlyArray<readonly [BookingStatus, string]> = [
  ['balance_paid', 'Paid in full'], ['confirmed', 'Confirmed'], ['deposit_paid', 'Deposit paid, not confirmed'], ['approved', 'Approved, deposit not paid'], ['requested', 'Requests not reviewed'],
];

const long = (iso: string): string => new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00.000Z`));

/** The task that follows a move of a package (task 22.1): references, states and dates only, never a name or an address. */
export function packageMovedTaskText(trip: string, from: PackageDates, to: PackageDates, bookings: ReadonlyArray<{ reference: string; status: BookingStatus }>): { title: string; description: string } {
  const n = bookings.length;
  const lines = ORDER.flatMap(([status, label]) => {
    const refs = bookings.filter((b) => b.status === status).map((b) => b.reference);
    return refs.length === 0 ? [] : [`${label} (${refs.length}): ${refs.join(', ')}`];
  });
  return {
    title: `${trip} moved: tell the customers of ${n} ${n === 1 ? 'booking' : 'bookings'}`,
    description: [
      `The package moved from ${long(from.checkInDate)} – ${long(from.checkOutDate)} to ${long(to.checkInDate)} – ${long(to.checkOutDate)}. The balance is due on ${long(to.balanceDueDate)} (before: ${long(from.balanceDueDate)}).`,
      'These bookings moved with it, at the same price, and nobody was told: contact each customer.',
      'Documents downloaded before show the old dates, and payment links sent before may no longer work: ask the customer to download the documents again and send a new link if they need one.',
      'Quotes sent with the old dates can no longer be accepted: make new ones.',
      'If the race day moved too, change it on the edition. Check the hotels, transfers and other suppliers.',
      '', ...lines,
    ].join('\n'),
  };
}
