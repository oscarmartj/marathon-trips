import type { EntityDef } from '../../platform/entities/entity-registry';
import { bookingTable, customerTable } from './tables';
import type { Tx } from './support';

const ERASED = '[redacted]';

/**
 * The team's notes on a customer and on their bookings (task 2.5) are free text and can hold anything. They are staff
 * notes, so they are not part of these exports (task 5.5: the privacy module adds them to the owner's `full` export);
 * erasure redacts all of them, deleted ones included (the privacy module does it again for every registered entity).
 */
const bookingIdsOf = (tx: Tx, customerId: string) => tx.booking.findMany({ where: { customerId }, select: { id: true } }).then((rows) => rows.map((r) => r.id));
async function redactNotes(tx: Tx, entityType: 'Customer' | 'Booking', ids: string[]) {
  if (ids.length > 0) await tx.note.updateMany({ where: { entityType, entityId: { in: ids } }, data: { body: ERASED } });
}

/**
 * A change of a booking keeps the rows it replaced (task 6.3). They are personal data the customer may have, so the export
 * lists every one and says which are still current, and otherwise which booking version removed it and when (task 22.7).
 * Every version has a snapshot, so the snapshot's time is when the version was made.
 */
async function versionTimes(tx: Tx, customerId: string) {
  const rows = await tx.bookingSnapshot.findMany({ where: { booking: { customerId } }, select: { bookingId: true, version: true, createdAt: true } });
  return new Map(rows.map((r) => [`${r.bookingId}:${r.version}`, r.createdAt]));
}

/** Current rows first, then by the version that removed them; otherwise in the order given. */
function labelled<T extends { bookingId: string }>(rows: T[], removedBy: (row: T) => number | null, madeAt: ReadonlyMap<string, Date>) {
  return rows
    .map((row) => {
      const version = removedBy(row);
      return { ...row, current: version === null, removedInBookingVersion: version, removedAt: version === null ? null : madeAt.get(`${row.bookingId}:${version}`) ?? null };
    })
    .sort((a, b) => (a.removedInBookingVersion ?? 0) - (b.removedInBookingVersion ?? 0));
}

/**
 * How each bookings table reaches its customer, and what export and erasure do (plan 0.1, 4.9; task 5.5 runs them).
 * Snapshots, places, rooms, extras and claims hold no personal data: they export which booking they belong to and whether
 * they are current, and erasure leaves them alone.
 */
export const BOOKING_ENTITIES: EntityDef[] = [
  {
    entityType: 'Customer', model: 'Customer', customerLink: { kind: 'self' }, table: customerTable,
    handlers: {
      export: (tx: Tx, customerId) =>
        tx.customer.findMany({ where: { id: customerId }, select: { email: true, givenName: true, familyName: true, phone: true, countryOfResidence: true, preferredLocale: true, createdAt: true } }),
      anonymise: async (tx: Tx, customerId) => {
        await redactNotes(tx, 'Customer', [customerId]);
        await tx.customer.updateMany({
          where: { id: customerId },
          data: { givenName: ERASED, familyName: ERASED, phone: null, countryOfResidence: 'ZZ', email: `erased+${customerId}@invalid`, customFields: {}, anonymisedAt: new Date() },
        });
      },
    },
  },
  {
    entityType: 'Booking', model: 'Booking', customerLink: { kind: 'column', column: 'customerId' }, table: bookingTable,
    handlers: {
      export: (tx: Tx, customerId) =>
        tx.booking.findMany({ where: { customerId }, select: { reference: true, status: true, departureDate: true, returnDate: true, residenceCountry: true, requestedAt: true }, orderBy: { requestedAt: 'asc' } }),
      anonymise: async (tx: Tx, customerId) => {
        await redactNotes(tx, 'Booking', await bookingIdsOf(tx, customerId));
        await tx.booking.updateMany({ where: { customerId }, data: { residenceCountry: 'ZZ', customFields: {}, requestContactHmac: null } });
        await tx.booking.updateMany({ where: { customerId, statusReason: { not: null } }, data: { statusReason: ERASED } });
      },
    },
  },
  {
    entityType: 'BookingTraveller', model: 'BookingTraveller', customerLink: { kind: 'column', column: 'customerId' },
    handlers: {
      export: async (tx: Tx, customerId) => {
        const rows = await tx.bookingTraveller.findMany({ where: { customerId }, select: { bookingId: true, slot: true, participationType: true, removedInVersion: true }, orderBy: [{ bookingId: 'asc' }, { slot: 'asc' }] });
        return labelled(rows, (r) => r.removedInVersion, await versionTimes(tx, customerId)).map(({ removedInVersion: _, ...r }) => r);
      },
      anonymise: async () => undefined,
    },
  },
  {
    // Task 6.3: a change holds no personal data (codes, versions and amounts); export lists it, erasure leaves it.
    entityType: 'BookingAmendment', model: 'BookingAmendment', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.bookingAmendment.findMany({
        where: { booking: { customerId } },
        select: { bookingId: true, fromVersion: true, toVersion: true, initiatedBy: true, changes: true, previousTotalMinor: true, newTotalMinor: true, priceDifferenceMinor: true, currency: true, createdAt: true },
        orderBy: [{ bookingId: 'asc' }, { toVersion: 'asc' }],
      }),
      anonymise: async () => undefined,
    },
  },
  {
    // Task 6.4: a cancellation holds no personal data (codes, dates and amounts); export lists it, erasure leaves it.
    entityType: 'Cancellation', model: 'Cancellation', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.cancellation.findMany({
        where: { booking: { customerId } },
        select: { bookingId: true, requestedBy: true, basis: true, businessDate: true, daysBeforeDeparture: true, policyPenaltyMinor: true, penaltyMinor: true, waivedMinor: true, refundableMinor: true, currency: true, createdAt: true },
        orderBy: { bookingId: 'asc' },
      }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'CancellationRequest', model: 'CancellationRequest', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.cancellationRequest.findMany({ where: { booking: { customerId } }, select: { bookingId: true, requestedBy: true, businessDate: true, blockedReason: true, createdAt: true }, orderBy: [{ bookingId: 'asc' }, { businessDate: 'asc' }] }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'BookingSnapshot', model: 'BookingSnapshot', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      // A snapshot is one version of the booking: the next version replaces it.
      export: async (tx: Tx, customerId) => {
        const rows = await tx.bookingSnapshot.findMany({ where: { booking: { customerId } }, select: { id: true, bookingId: true, version: true, booking: { select: { currentSnapshotVersion: true } } }, orderBy: { id: 'asc' } });
        return labelled(rows, (r) => (r.version === r.booking.currentSnapshotVersion ? null : r.version + 1), await versionTimes(tx, customerId))
          .map(({ version: _, booking: __, ...r }) => r);
      },
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'BookingRoom', model: 'BookingRoom', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: async (tx: Tx, customerId) => {
        const rows = await tx.bookingRoom.findMany({ where: { booking: { customerId } }, select: { id: true, bookingId: true, removedInVersion: true }, orderBy: { id: 'asc' } });
        return labelled(rows, (r) => r.removedInVersion, await versionTimes(tx, customerId)).map(({ removedInVersion: _, ...r }) => r);
      },
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'BookingExtra', model: 'BookingExtra', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: async (tx: Tx, customerId) => {
        const rows = await tx.bookingExtra.findMany({ where: { booking: { customerId } }, select: { id: true, bookingId: true, removedInVersion: true }, orderBy: { id: 'asc' } });
        return labelled(rows, (r) => r.removedInVersion, await versionTimes(tx, customerId)).map(({ removedInVersion: _, ...r }) => r);
      },
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'InventoryClaim', model: 'InventoryClaim', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      // A stock hold is also released by a cancellation or an expiry, so it has a release time and no removing version.
      export: async (tx: Tx, customerId) => {
        const rows = await tx.inventoryClaim.findMany({ where: { booking: { customerId } }, select: { id: true, bookingId: true, status: true, releasedAt: true }, orderBy: { id: 'asc' } });
        return rows
          .map(({ status, releasedAt, ...r }) => ({ ...r, current: status === 'held', removedAt: releasedAt }))
          .sort((a, b) => Number(b.current) - Number(a.current));
      },
      anonymise: async () => undefined,
    },
  },
];
