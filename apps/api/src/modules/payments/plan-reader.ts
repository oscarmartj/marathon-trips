import { Inject, Injectable } from '@nestjs/common';
import type { PaymentPlanView } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../platform/database/prisma.service';
import { BookingInstantApproval, readBookingForPayments } from '../bookings';
import { approvalEndsAt } from '../pricing';
import { PaymentAttemptsService } from './core/attempts.service';
import { planItems } from './core/schedule';

/**
 * The payment plan as the customer reads it, at checkout and in their account (task 22.8). A request that a payment would
 * confirm on its own has no plan yet, only a preview of it: its dates are the ones the approval will write, so they never
 * fall after the trip leaves either. The amounts are the preview's.
 */
@Injectable()
export class PaymentPlanReader {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PaymentAttemptsService) private readonly attempts: PaymentAttemptsService,
    @Inject(BookingInstantApproval) private readonly instant: BookingInstantApproval,
  ) {}

  async planView(reference: string): Promise<PaymentPlanView> {
    const plan = await this.attempts.planView(reference);
    if (!plan.instant) return plan;
    const db = this.prisma as unknown as Prisma.TransactionClient;
    const b = await readBookingForPayments(db, { reference });
    if (!b) return plan;
    const approvalExpiresAt = approvalEndsAt(new Date(), await this.instant.approvalHours(db), b.departureDate.toISOString().slice(0, 10));
    const due = new Map(planItems({ ...b, approvalExpiresAt }).map((i) => [i.sequence, i.dueDate]));
    return { ...plan, items: plan.items.map((i) => ({ ...i, dueDate: due.get(i.sequence) ?? i.dueDate })) };
  }
}
