import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../platform/database/prisma.service';
import { ProviderGateway } from './gateway';
import { allocatableByBooking, allocatableSql, payable } from './payable';
import { PAYABLE_STATES } from './payable-states';

/** How far ahead "falls due soon" looks, in days. */
export const PENDING_HORIZON_DAYS = 14;
const CANDIDATES = 500;
const dayMs = 86_400_000;

export interface PendingCollection {
  bookingId: string;
  reference: string;
  kind: 'deposit' | 'balance' | 'instalment' | 'adjustment' | 'penalty';
  sequence: number;
  /** YYYY-MM-DD */
  dueDate: string;
  /** The amount a payment up to this item would be, as the payment page states it (minor units, a string of digits). */
  amountDueMinor: string;
  currency: string;
  overdue: boolean;
}

export interface PendingCollections {
  overdue: number;
  dueSoon: number;
  /** The first `limit` by due date. */
  items: PendingCollection[];
  /** More bookings were due than the sweep looks at, so the counts are a floor. */
  truncated: boolean;
}

const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);

/**
 * What customers still owe soon, for the staff start page (task 5.6). Money is parked, so this only reads the payment plan
 * and what was paid towards it (allocatableSql: refunds, chargebacks and money on hold taken off); the amount per booking is
 * `payable()`, the same function the payment page and the payment links use, and nothing is added up in the browser.
 */
@Injectable()
export class PaymentPendingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
  ) {}

  /**
   * `bookingIds` narrows the list to those bookings (tests, as the ledger check's): the same selection, without the
   * 500-booking window that a database shared with other suites can fill before a test's own booking.
   */
  async collections(today: string, limit: number, opts: { bookingIds?: string[] } = {}): Promise<PendingCollections> {
    const horizon = addDays(today, PENDING_HORIZON_DAYS);
    // Only lines the money collected does not cover yet count (a paid deposit must not crowd out the balance), so the
    // limit applies to work that is still owed.
    const candidates = await this.prisma.$queryRaw<Array<{ id: string }>>`
      WITH lines AS (
        SELECT i."bookingId", i."dueDate", sum(i."amountMinor") OVER (PARTITION BY i."bookingId" ORDER BY i.sequence) AS cumulative
        FROM payment_schedule_items i WHERE i.state = 'active'
      ), open AS MATERIALIZED (
        SELECT b.id, ${allocatableSql(Prisma.sql`b.id`, this.gateway.mode)} AS paid FROM bookings b
        WHERE b.status::text = ANY(${[...PAYABLE_STATES]}::text[])
          ${opts.bookingIds ? Prisma.sql`AND b.id = ANY(${opts.bookingIds}::uuid[])` : Prisma.empty}
      )
      SELECT b.id::text AS id FROM open b JOIN lines l ON l."bookingId" = b.id
      WHERE l."dueDate" <= ${horizon}::date AND l.cumulative > GREATEST(b.paid, 0)
      GROUP BY b.id ORDER BY min(l."dueDate"), b.id LIMIT ${CANDIDATES + 1}`;
    const truncated = candidates.length > CANDIDATES;
    const ids = candidates.slice(0, CANDIDATES).map((c) => c.id);
    if (ids.length === 0) return { overdue: 0, dueSoon: 0, items: [], truncated: false };
    const [bookings, items, collected] = await Promise.all([
      this.prisma.booking.findMany({ where: { id: { in: ids } }, select: { id: true, reference: true, currency: true } }),
      this.prisma.paymentScheduleItem.findMany({ where: { bookingId: { in: ids }, state: 'active' }, select: { bookingId: true, kind: true, sequence: true, amountMinor: true, dueDate: true } }),
      allocatableByBooking(this.prisma, ids, this.gateway.mode),
    ]);
    const out: PendingCollection[] = [];
    for (const b of bookings) {
      const own = items.filter((i) => i.bookingId === b.id);
      const next = payable(own, collected.get(b.id) ?? 0n).next;
      const item = next ? own.find((i) => i.sequence === next.sequence) : undefined;
      if (!next || !item) continue;
      const dueDate = item.dueDate.toISOString().slice(0, 10);
      if (dueDate > horizon) continue;
      out.push({ bookingId: b.id, reference: b.reference, kind: item.kind, sequence: item.sequence, dueDate, amountDueMinor: next.amountMinor.toString(), currency: b.currency, overdue: dueDate < today });
    }
    out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.reference.localeCompare(b.reference));
    return { overdue: out.filter((o) => o.overdue).length, dueSoon: out.filter((o) => !o.overdue).length, items: out.slice(0, limit), truncated };
  }
}
