import { Inject, Injectable } from '@nestjs/common';
import type { BookingOverview, BookingOverviewTraveller, NextActionKind } from '@mt/shared';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound } from '../../platform/http/api-error';
import { withBalanceDue } from '../pricing';
import { BOOKINGS_CRM_PERMISSIONS } from './manifest';
import type { SnapshotBreakdown, SnapshotConfiguration } from './snapshot-schema';
import { toDate } from './support';
import { panelEmailStatus } from '../../restore/email-status';

const day = (d: Date) => d.toISOString().slice(0, 10);
const json = (v: unknown) => (v ?? {}) as Record<string, string>;
/** What a traveller's erased name reads as (privacy, task 5.5). */
const ERASED = '[redacted]';
const EMAIL_LIMIT = 50;

/**
 * The booking summary of the panel (task 19.7, plan docs/plans/19.7.md, section 3.1): the trip, rooms, travellers, extras
 * and price of the booking's current snapshot, never the catalogue's prices, with names looked up by the snapshot's ids.
 * Traveller names and emails are personal data: only with bookings.customer.read. Reads only.
 */
@Injectable()
export class BookingOverviewService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async overview(id: string, auth: AuthContext): Promise<BookingOverview> {
    const b = await this.prisma.booking.findUnique({
      where: { id },
      select: {
        id: true, reference: true, status: true, currency: true, departureDate: true, returnDate: true,
        requestExpiresAt: true, approvalExpiresAt: true, currentSnapshotVersion: true,
        package: { select: { name: true, edition: { select: { year: true, race: { select: { name: true } } } } } },
        customer: { select: { anonymisedAt: true, deletedAt: true } },
        travellers: { where: { removedInVersion: null }, select: { slot: true, isLead: true } },
        cancellations: { select: { refundableMinor: true } },
      },
    });
    if (!b) throw notFound('booking_not_found', 'Booking not found');
    const snapshot = await this.prisma.bookingSnapshot.findUnique({
      where: { bookingId_version: { bookingId: id, version: b.currentSnapshotVersion } },
      select: { version: true, configuration: true, priceBreakdown: true },
    });
    if (!snapshot) throw notFound('booking_not_found', 'Booking not found');
    const price = withBalanceDue(snapshot.priceBreakdown as unknown as SnapshotBreakdown);
    const config = snapshot.configuration as unknown as SnapshotConfiguration;
    const personalData = (await this.access.effectiveFor(this.prisma, auth)).keys.has(BOOKINGS_CRM_PERMISSIONS.customerRead);

    const roomIds = [...new Set(config.rooms.map((r) => r.roomOptionId))];
    const extraIds = [...new Set(config.extras.map((e) => e.extraId))];
    const distanceIds = [...new Set(config.rooms.flatMap((r) => r.travellers.map((t) => t.raceDistanceId)).filter((x): x is string => x !== null))];
    const [rooms, extras, distances] = await Promise.all([
      this.prisma.roomOption.findMany({ where: { id: { in: roomIds } }, select: { id: true, name: true, roomType: true, packageHotel: { select: { hotel: { select: { name: true } } } } } }),
      this.prisma.extra.findMany({ where: { id: { in: extraIds } }, select: { id: true, name: true } }),
      this.prisma.raceDistance.findMany({ where: { id: { in: distanceIds } }, select: { id: true, name: true } }),
    ]);
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const extraById = new Map(extras.map((e) => [e.id, e]));
    const distanceById = new Map(distances.map((d) => [d.id, json(d.name)['en-AU'] ?? Object.values(json(d.name))[0] ?? null]));
    const lead = new Set(b.travellers.filter((t) => t.isLead).map((t) => t.slot));

    // Names are read only when the session may see them: without the permission the query is not even made.
    const names = personalData ? await this.names(id) : new Map<number, { name: string | null; erased: boolean }>();
    const closed = b.customer.anonymisedAt !== null || b.customer.deletedAt !== null;
    const travellers: BookingOverviewTraveller[] = config.rooms
      .flatMap((r) => r.travellers)
      .sort((x, y) => x.slot - y.slot)
      .map((t) => {
        const n = names.get(t.slot);
        return {
          slot: t.slot, kind: t.participationType, distance: t.raceDistanceId ? distanceById.get(t.raceDistanceId) ?? null : null, isLead: lead.has(t.slot),
          name: personalData && !closed && n && !n.erased ? n.name : null,
          erased: personalData && (closed || (n?.erased ?? false)),
        };
      });

    return {
      id: b.id, reference: b.reference, status: b.status, currency: b.currency, departureDate: day(b.departureDate), returnDate: day(b.returnDate),
      trip: {
        raceName: json(b.package.edition.race.name), editionYear: b.package.edition.year, packageName: json(b.package.name),
        extraNightsBefore: config.extraNightsBefore, extraNightsAfter: config.extraNightsAfter,
      },
      rooms: config.rooms.map((r) => {
        const o = roomById.get(r.roomOptionId);
        return { hotelName: o?.packageHotel.hotel.name ?? null, roomName: o ? json(o.name) : null, roomType: o?.roomType ?? null, occupancy: r.occupancy, travellerSlots: r.travellers.map((t) => t.slot) };
      }),
      travellers,
      extras: config.extras.map((e) => ({ name: extraById.has(e.extraId) ? json(extraById.get(e.extraId)!.name) : null, quantity: e.quantity, travellers: e.travellerSlots.length })),
      price: {
        snapshotVersion: snapshot.version,
        subtotals: { accommodation: price.subtotals.accommodation, participation: price.subtotals.participation, extras: price.subtotals.extras },
        surchargesMinor: price.surchargesMinor, discountsMinor: price.discountsMinor, totalMinor: price.totalMinor,
        depositMinor: price.depositMinor, balanceMinor: price.balanceMinor, balanceDueDate: price.balanceDueDate,
      },
      nextAction: nextAction(b.status, {
        requestExpiresAt: b.requestExpiresAt, approvalExpiresAt: b.approvalExpiresAt, balanceDueDate: toDate(price.balanceDueDate), departureDate: b.departureDate,
        refundableMinor: b.cancellations.reduce((s, c) => (c.refundableMinor > s ? c.refundableMinor : s), 0n),
      }),
      personalData,
      emails: personalData ? await this.emails(id) : null,
    };
  }

  private async names(bookingId: string): Promise<Map<number, { name: string | null; erased: boolean }>> {
    const rows = await this.prisma.traveller.findMany({ where: { bookingId }, select: { slot: true, givenName: true, familyName: true, anonymisedAt: true } });
    return new Map(rows.map((r) => {
      const erased = r.anonymisedAt !== null || r.givenName === ERASED || r.familyName === ERASED;
      return [r.slot, { name: erased ? null : `${r.givenName} ${r.familyName}`.trim() || null, erased }];
    }));
  }

  /** Emails about this booking or its payment links, newest first: subject and status, never the address. */
  private async emails(bookingId: string): Promise<NonNullable<BookingOverview['emails']>> {
    const links = await this.prisma.paymentLink.findMany({ where: { bookingId }, select: { id: true } });
    const rows = await this.prisma.outboundEmail.findMany({
      where: {
        OR: [
          { relatedEntityType: 'Booking', relatedEntityId: bookingId },
          ...(links.length > 0 ? [{ relatedEntityType: 'PaymentLink', relatedEntityId: { in: links.map((l) => l.id) } }] : []),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: EMAIL_LIMIT,
      select: { id: true, subject: true, templateKey: true, status: true, error: true, sentAt: true, createdAt: true },
    });
    return rows.map((r) => ({ id: r.id, subject: r.subject, templateKey: r.templateKey, status: panelEmailStatus(r), sentAt: r.sentAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString() }));
  }
}

/** The one thing to do next on a booking, from its status (plan section 3.4). A display hint: the API decides at each action. */
export function nextAction(
  status: string,
  d: { requestExpiresAt: Date | null; approvalExpiresAt: Date | null; balanceDueDate: Date; departureDate: Date; refundableMinor: bigint },
): { kind: NextActionKind; by: string | null } {
  switch (status) {
    case 'requested': return { kind: 'review_request', by: d.requestExpiresAt?.toISOString() ?? null };
    case 'approved': return { kind: 'await_deposit', by: d.approvalExpiresAt?.toISOString() ?? null };
    case 'deposit_paid': return { kind: 'confirm', by: null };
    case 'confirmed': return { kind: 'collect_balance', by: day(d.balanceDueDate) };
    case 'balance_paid': return { kind: 'ready', by: day(d.departureDate) };
    case 'cancelled': return { kind: d.refundableMinor > 0n ? 'check_refund' : 'closed', by: null };
    default: return { kind: 'closed', by: null };
  }
}
