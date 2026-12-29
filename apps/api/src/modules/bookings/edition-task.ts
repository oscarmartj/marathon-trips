import type { BookingStatus } from '@mt/shared';
import type { TasksService } from '../../platform/common/tasks/tasks.service';
import type { EditionStatusHook } from '../catalogue';
import type { Tx } from './support';

/** Bookings a called-off edition leaves to somebody, in the order they are listed: what holds money or a place first. */
const LIVE: ReadonlyArray<readonly [BookingStatus, string]> = [
  ['balance_paid', 'Paid in full'], ['confirmed', 'Confirmed'], ['deposit_paid', 'Deposit paid, not confirmed'], ['approved', 'Approved, deposit not paid'], ['requested', 'Requests not reviewed'],
];
/** References listed at most; the title always carries the whole number. */
export const EDITION_TASK_LIMIT = 200;

/** The reference of the one open task about a called-off edition (the audit's context takes 80 characters). */
export const editionCancelledRef = (editionId: string): string => `bookings:edition_cancelled:${editionId}`;

/** The task's words, from references and states only: never a name, an address or an amount. */
export function editionTaskText(trip: string, bookings: ReadonlyArray<{ reference: string; status: BookingStatus }>): { title: string; description: string } {
  const n = bookings.length;
  let room = EDITION_TASK_LIMIT;
  const lines = LIVE.flatMap(([status, label]) => {
    const refs = bookings.filter((b) => b.status === status).map((b) => b.reference);
    const shown = refs.slice(0, room);
    room -= shown.length;
    return shown.length === 0 ? [] : [`${label} (${refs.length}): ${shown.join(', ')}${shown.length < refs.length ? '…' : ''}`];
  });
  return {
    title: `${trip} was called off: ${n} ${n === 1 ? 'booking' : 'bookings'} to sort out`,
    description: [
      'This edition was called off and sells nothing any more. Its bookings were not changed and nobody was told: contact these customers.',
      'Staff must resolve each booking: customers cannot cancel by themselves, and no payment can be started. Decline the requests. For the others, cancel them as called off by us to keep nothing, or decide otherwise on the booking page, and refund what is due.',
      ...(n > EDITION_TASK_LIMIT ? [`Only the first ${EDITION_TASK_LIMIT} are listed here: the bookings list has them all.`] : []),
      '', ...lines,
    ].join('\n'),
  };
}

/**
 * Task 21.4: calling an edition off opens one staff task that lists its live bookings, in the same transaction. The
 * edition's row is already written there, so every sale in progress has committed and is on the list. It reads without
 * locks. Back in draft the task stays open, because everything it says still holds, and says so; announcing the edition
 * again closes it. Calling it off again replaces the open task with one that is up to date.
 */
export const editionCancelledHook = (tasks: TasksService): EditionStatusHook => async (tx: Tx, change) => {
  if (change.to === 'draft') {
    await tasks.noteSystemIn(tx, editionCancelledRef(change.editionId), 'This edition went back to draft. It still sells nothing and takes no payment until it is announced again.');
    return;
  }
  if (change.to !== 'cancelled') {
    await tasks.noteSystemIn(tx, editionCancelledRef(change.editionId), 'This edition was reopened: it was announced again, so its packages sell and its bookings can be paid. What follows no longer applies.', { close: true });
    return;
  }
  const rows = await tx.booking.findMany({
    where: { editionId: change.editionId, status: { in: LIVE.map(([s]) => s) } }, select: { reference: true, status: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  await tasks.closeSystemIn(tx, editionCancelledRef(change.editionId));
  if (rows.length === 0) return;
  const e = await tx.raceEdition.findUniqueOrThrow({ where: { id: change.editionId }, select: { year: true, race: { select: { name: true, slug: true } } } });
  const name = (e.race.name as Record<string, string> | null)?.['en-AU'] ?? e.race.slug;
  await tasks.createSystemIn(tx, { ...editionTaskText(`${name} ${e.year}`, rows as Array<{ reference: string; status: BookingStatus }>), entityType: 'RaceEdition', entityId: change.editionId, sourceRef: editionCancelledRef(change.editionId) });
};
