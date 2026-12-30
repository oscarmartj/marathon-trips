import type { TasksService } from '../../platform/common/tasks/tasks.service';
import type { EditionDatesHook } from '../catalogue';
import { LIVE_STATES } from './state-machine';

const long = (iso: string | null): string => (iso ? new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00.000Z`)) : 'no date');
const enAU = (name: unknown): string | null => (name as Record<string, string> | null)?.['en-AU'] ?? null;

/**
 * Task 22.1: the race day of an edition changed and its packages have live bookings, which keep their dates until somebody
 * moves the package. One open task per edition says so, always about the last change; with no live bookings there is none.
 */
export const editionDatesHook = (tasks: TasksService): EditionDatesHook => async (tx, change) => {
  const rows = await tx.booking.groupBy({ by: ['packageId'], where: { editionId: change.editionId, status: { in: [...LIVE_STATES] } }, _count: { _all: true }, orderBy: { packageId: 'asc' } });
  const packages = rows.map((r) => ({ packageId: r.packageId, bookings: r._count._all }));
  const bookings = packages.reduce((n, p) => n + p.bookings, 0);
  await tasks.closeSystemIn(tx, `bookings:edition_dates:${change.editionId}`);
  if (bookings === 0) return { bookings, packages };
  const e = await tx.raceEdition.findUniqueOrThrow({ where: { id: change.editionId }, select: { year: true, race: { select: { name: true, slug: true } } } });
  const names = new Map((await tx.package.findMany({ where: { id: { in: packages.map((p) => p.packageId) } }, select: { id: true, name: true, slug: true } })).map((p) => [p.id, enAU(p.name) ?? p.slug]));
  await tasks.createSystemIn(tx, {
    title: `${enAU(e.race.name) ?? e.race.slug} ${e.year}: the race day changed, ${bookings} ${bookings === 1 ? 'booking keeps its dates' : 'bookings keep their dates'}`,
    description: [
      `The race day changed from ${long(change.from.startDate)} to ${long(change.to.startDate)}. The packages and their bookings did not move, and nobody was told.`,
      'If the trip moves too, open each package, enter its new dates and move it together with its bookings. Check the day-by-day itinerary of the edition as well.',
      '', ...packages.map((p) => `${names.get(p.packageId)}: ${p.bookings} ${p.bookings === 1 ? 'booking' : 'bookings'}`),
    ].join('\n'),
    entityType: 'RaceEdition', entityId: change.editionId, sourceRef: `bookings:edition_dates:${change.editionId}`,
  });
  return { bookings, packages };
};
