import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { listBookingsQuerySchema } from '@mt/shared';
import type { AuditActor } from '../../platform/audit/audit.service';
import { foldedWordsMatch, listWords, upperContains } from '../../platform/database/folded-search';
import { PrismaService } from '../../platform/database/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { runTransaction } from '../../platform/database/transaction';
import { notFound } from '../../platform/http/api-error';
import { REQUEST_TX_OPTIONS, mapLoadError } from './request.service';
import { BookingStateMachine } from './state-machine';
import type { StaffBookingEvent } from './state-machine';
import { jsonOf } from './support';
import { staffView } from './views';
import { cancellationView } from './cancellation.service';


/** The panel's API for bookings (plan 2.4, section 7), with the inbox's search and counts (task 2.5). */
@Injectable()
export class BookingAdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(BookingStateMachine) private readonly machine: BookingStateMachine,
  ) {}

  async list(q: z.infer<typeof listBookingsQuerySchema>) {
    const rows = await this.prisma.booking.findMany({
      where: {
        status: q.status, packageId: q.packageId, editionId: q.editionId, customerId: q.customerId,
        ...(q.q ? { id: { in: await this.matchingPage(q.q, q) } } : {}),
        ...(q.cursor ? { AND: [{ id: { lt: q.cursor } }] } : {}),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      select: {
        id: true, reference: true, status: true, packageId: true, editionId: true, currency: true, totalMinor: true, requestedAt: true, requestExpiresAt: true, version: true,
        customer: { select: { id: true, givenName: true, familyName: true, email: true } },
      },
    });
    const more = rows.length > q.limit;
    const items = more ? rows.slice(0, q.limit) : rows;
    return { items: jsonOf(items), nextCursor: more ? items[items.length - 1]!.id : null };
  }

  /**
   * One page of ids of the bookings whose reference holds the text, or whose customer's given name, family name or email
   * holds every word of it (at most six), without regard to case or accents ("Fernandez" finds "Fernández"; task 19.3).
   * The list's filters, order, cursor and size are applied here too, so the page is complete however many bookings match
   * (task 19.fix-4).
   */
  private async matchingPage(text: string, q: z.infer<typeof listBookingsQuerySchema>): Promise<string[]> {
    const eq = (column: Prisma.Sql, value: string | undefined, cast: Prisma.Sql) => (value ? Prisma.sql`${column} = ${value}::${cast}` : Prisma.sql`TRUE`);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT b."id" FROM "bookings" b JOIN "customers" c ON c."id" = b."customerId"
      WHERE ${eq(Prisma.sql`b."status"`, q.status, Prisma.sql`"BookingStatus"`)}
        AND ${eq(Prisma.sql`b."packageId"`, q.packageId, Prisma.sql`uuid`)}
        AND ${eq(Prisma.sql`b."editionId"`, q.editionId, Prisma.sql`uuid`)}
        AND ${eq(Prisma.sql`b."customerId"`, q.customerId, Prisma.sql`uuid`)}
        AND ${q.cursor ? Prisma.sql`b."id" < ${q.cursor}::uuid` : Prisma.sql`TRUE`}
        AND (${upperContains(Prisma.sql`b."reference"`, text)}
             OR (${foldedWordsMatch(listWords(text), [Prisma.sql`c."givenName"`, Prisma.sql`c."familyName"`, Prisma.sql`c."email"::text`])}))
      ORDER BY b."id" DESC LIMIT ${q.limit + 1}`;
    return rows.map((r) => r.id);
  }

  /** How many bookings are in each state, for the inbox's tabs. */
  async summary() {
    const rows = await this.prisma.booking.groupBy({ by: ['status'], _count: { _all: true } });
    return { counts: Object.fromEntries(rows.map((r) => [r.status, r._count._all])) as Record<string, number> };
  }

  async get(id: string) {
    const v = await staffView(this.prisma, id);
    if (!v) throw notFound('booking_not_found', 'Booking not found');
    // Task 6.4: the cancellation record, when there is one (what it kept and what may go back).
    const c = await this.prisma.cancellation.findUnique({ where: { bookingId: id } });
    return { ...v, cancellation: c ? cancellationView(c) : null };
  }

  async transition(id: string, event: StaffBookingEvent, input: { actor: AuditActor; version: number; reason?: string }) {
    try {
      await runTransaction(this.prisma, (tx) => this.machine.transition(tx, id, event, input), REQUEST_TX_OPTIONS);
    } catch (err) {
      throw mapLoadError(err);
    }
    return this.get(id);
  }
}
