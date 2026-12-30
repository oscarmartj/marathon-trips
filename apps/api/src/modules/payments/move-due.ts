import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { readBookingForPayments } from '../bookings';
import type { DueSooner, MoveDuePort } from '../bookings';
import { ProviderGateway } from './core/gateway';
import { netCollectedSource } from './core/payable';
import { movedPlanItems } from './core/schedule';
import type { ActivePlanItem } from './core/schedule';

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/** What is left to pay of a plan, in the order it is paid. */
function owed(items: readonly ActivePlanItem[], collectedMinor: bigint): Array<{ dueDate: string; amountMinor: bigint }> {
  let paid = collectedMinor > 0n ? collectedMinor : 0n;
  return [...items].sort((a, b) => a.sequence - b.sequence).flatMap((i) => {
    const covered = i.amountMinor < paid ? i.amountMinor : paid;
    paid -= covered;
    return i.amountMinor > covered ? [{ dueDate: i.dueDate, amountMinor: i.amountMinor - covered }] : [];
  });
}

/**
 * Pure: the money that has to be paid on an earlier day with the new plan than with the old one. Both owe the same amount;
 * the first dollar due is compared with the first dollar due, and so on, however the items are cut.
 */
export function dueSooner(before: readonly ActivePlanItem[], after: readonly ActivePlanItem[], collectedMinor: bigint): DueSooner[] {
  const [old, now] = [owed(before, collectedMinor), owed(after, collectedMinor)];
  const out: DueSooner[] = [];
  while (old.length > 0 && now.length > 0) {
    const [a, b] = [old[0]!, now[0]!];
    const amountMinor = a.amountMinor < b.amountMinor ? a.amountMinor : b.amountMinor;
    if (b.dueDate < a.dueDate) out.push({ amountMinor, before: a.dueDate, after: b.dueDate });
    a.amountMinor -= amountMinor;
    b.amountMinor -= amountMinor;
    if (a.amountMinor === 0n) old.shift();
    if (b.amountMinor === 0n) now.shift();
  }
  return out;
}

/** What a customer would have to pay sooner if the package moved (task 22.8), from the very plan the move would write. */
@Injectable()
export class PackageMoveDue implements MoveDuePort {
  constructor(@Inject(ProviderGateway) private readonly gateway: ProviderGateway) {}

  async dueSooner(tx: Prisma.TransactionClient, bookingId: string, to: { balanceDueDate: string; departureDate: string }): Promise<DueSooner[]> {
    const b = await readBookingForPayments(tx, { id: bookingId });
    if (!b) return [];
    const active = await tx.paymentScheduleItem.findMany({ where: { bookingId, state: 'active' }, select: { kind: true, sequence: true, amountMinor: true, dueDate: true } });
    // A request has no plan yet: what it would owe later is its balance, on the date it was made with.
    const before: ActivePlanItem[] = b.status === 'requested'
      ? [{ kind: 'balance', sequence: 1, amountMinor: b.totalMinor - b.depositMinor, dueDate: ymd(b.balanceDueDate) }]
      : active.map((i) => ({ ...i, dueDate: ymd(i.dueDate) }));
    const after = movedPlanItems(before, to.balanceDueDate, to.departureDate);
    return after ? dueSooner(before, after, await netCollectedSource.collected(tx, bookingId, this.gateway.mode)) : [];
  }
}
