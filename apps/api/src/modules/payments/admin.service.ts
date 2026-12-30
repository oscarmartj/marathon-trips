import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound } from '../../platform/http/api-error';
import { allocateByPayment } from './core/allocation';
import { PaymentCoverageService } from './core/coverage.service';
import { ProviderGateway } from './core/gateway';
import { bookingCash } from './core/payable';
import { moneySummary, summaryJson } from './core/summary';

const str = (v: bigint) => v.toString();
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Read-only panel views (plan 3.1, section 7): no raw bodies, no headers, no secret column, amounts as strings. */
@Injectable()
export class PaymentAdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentCoverageService) private readonly coverage: PaymentCoverageService,
  ) {}

  async bookingPayments(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId }, select: { id: true, reference: true, status: true, currency: true, approvalExpiresAt: true } });
    if (!booking) throw notFound('booking_not_found', 'Booking not found');
    const schedule = await this.prisma.paymentSchedule.findUnique({
      where: { bookingId },
      select: { id: true, version: true, items: { orderBy: [{ planVersion: 'asc' }, { sequence: 'asc' }], select: { id: true, kind: true, sequence: true, planVersion: true, amountMinor: true, dueDate: true, state: true, supersededInVersion: true } } },
    });
    const payments = await this.prisma.payment.findMany({
      where: { bookingId }, orderBy: { attemptNumber: 'asc' },
      select: { id: true, attemptNumber: true, origin: true, method: true, mode: true, adapterKey: true, amountMinor: true, currency: true, status: true, providerPaymentRef: true, payerReference: true, version: true, failureCode: true, pendingExpiresAt: true, succeededAt: true, createdAt: true, targetScheduleItemId: true },
    });
    const events = await this.prisma.webhookEvent.findMany({ where: { bookingId }, orderBy: { receivedAt: 'asc' }, select: { id: true, paymentId: true, type: true, status: true, receivedAt: true, processedAt: true, errorCode: true } });
    const refunds = await this.prisma.refund.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' }, select: { id: true, paymentId: true, origin: true, purpose: true, mode: true, amountMinor: true, currency: true, status: true, providerRefundRef: true, failureCode: true, createdAt: true, succeededAt: true } });
    // The ledger of the booking, read only (task 3.3): nothing in the API writes or edits it.
    const ledger = await this.prisma.ledgerTransaction.findMany({
      where: { bookingId }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, occurredAt: true, kind: true, mode: true, paymentId: true, refundId: true, reversesTransactionId: true, idempotencyKey: true, description: true, entries: { orderBy: { accountCode: 'asc' }, select: { accountCode: true, currency: true, amountMinor: true } } },
    });
    const money = await this.coverage.money(this.prisma, bookingId);
    // Task 22.2: money on hold fills nothing, here as in the figures above.
    const succeeded = await this.prisma.payment.findMany({ where: { bookingId, mode: this.gateway.mode, status: 'succeeded', NOT: { mismatch: { is: { state: 'held' } } } }, select: { id: true, amountMinor: true, succeededAt: true } });
    const { approvalExpiresAt, ...rest } = booking;
    // Task 19.7: paid, still owed and what is due next, worked out here so the panel only formats them.
    const active = (schedule?.items ?? []).filter((i) => i.state === 'active');
    const summary = summaryJson(moneySummary(active, money.collectedMinor));
    return {
      summary,
      booking: { ...rest, mode: this.gateway.mode, depositDueBy: booking.status === 'approved' && approvalExpiresAt ? approvalExpiresAt.toISOString() : null },
      coverage: { depositCovered: money.depositCovered, totalCovered: money.totalCovered, depositThresholdMinor: str(money.depositThresholdMinor), collectedMinor: str(money.collectedMinor) },
      allocation: {
        items: money.allocation.items.map((i) => ({ sequence: i.sequence, amountMinor: str(i.amountMinor), paidMinor: str(i.paidMinor) })),
        overpaidMinor: str(money.allocation.overpaidMinor),
        byPayment: allocateByPayment(money.allocation.items, succeeded.map((p) => ({ id: p.id, amountMinor: p.amountMinor, succeededAt: p.succeededAt! }))).map((x) => ({ ...x, amountMinor: str(x.amountMinor) })),
      },
      schedule: schedule ? { id: schedule.id, version: schedule.version, items: schedule.items.map((i) => ({ ...i, amountMinor: str(i.amountMinor), dueDate: day(i.dueDate) })) } : null,
      payments: payments.map((p) => ({ ...p, amountMinor: str(p.amountMinor) })),
      webhookEvents: events,
      refunds: refunds.map((r) => ({ ...r, amountMinor: str(r.amountMinor) })),
      ledger: ledger.map((t) => ({ ...t, entries: t.entries.map((e) => ({ ...e, amountMinor: str(e.amountMinor) })) })),
    };
  }

  /**
   * Task 19.7: paid and still owed for each booking of a customer (the newest 100, as the customer record lists them),
   * for the customer page. Only ids and amounts: the caller also holds bookings.customer.read (checked by the route).
   */
  async customerBalances(customerId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw notFound('customer_not_found', 'Customer not found');
    const bookings = await this.prisma.booking.findMany({ where: { customerId }, orderBy: { id: 'desc' }, take: 100, select: { id: true, currency: true } });
    // One query for every plan item (review 19.7, note 4), and the cash of at most BALANCE_CONCURRENCY bookings at a time,
    // so a customer with many bookings never floods the connection pool. The numbers are bookingCash()'s, as on the booking.
    const ids = bookings.map((b) => b.id);
    const rows = ids.length === 0 ? [] : await this.prisma.paymentScheduleItem.findMany({ where: { bookingId: { in: ids }, state: 'active' }, select: { bookingId: true, kind: true, sequence: true, amountMinor: true, dueDate: true } });
    const byBooking = new Map<string, typeof rows>();
    for (const r of rows) byBooking.set(r.bookingId, [...(byBooking.get(r.bookingId) ?? []), r]);
    const cash = await mapBounded(bookings, BALANCE_CONCURRENCY, (b) => bookingCash(this.prisma, b.id, this.gateway.mode));
    const items = bookings.map((b, i) => ({ bookingId: b.id, currency: b.currency, ...summaryJson(moneySummary(byBooking.get(b.id) ?? [], cash[i]!.allocatableMinor)) }));
    return { items };
  }
}

/** How many bookings' cash is read at once for the customer page. */
export const BALANCE_CONCURRENCY = 4;

/** `fn` over `items` with at most `limit` calls in flight; results in the order of `items`. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
