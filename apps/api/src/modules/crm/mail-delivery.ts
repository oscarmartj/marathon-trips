import type { BookingStatus } from '../../generated/prisma/client';
import type { TasksService } from '../../platform/common/tasks/tasks.service';
import type { MailDelivery, QueuedMail } from '../../platform/mail/templates';
import type { Prisma } from '../../generated/prisma/client';
import type { BookingMailState } from './emails';

/** The booking statuses in which the news of each email still holds. */
const STILL_TRUE: Record<BookingMailState, readonly BookingStatus[]> = {
  requested: ['requested'],
  approved: ['approved'],
  declined: ['declined'],
  cancelled: ['cancelled', 'refunded'],
  expired: ['expired'],
};

const bookingReference = async (tx: Prisma.TransactionClient, email: QueuedMail) =>
  email.relatedEntityId ? ((await tx.booking.findUnique({ where: { id: email.relatedEntityId }, select: { reference: true } }))?.reference ?? null) : null;

/**
 * Task 24.2: a late booking email goes out only while the booking is still where the email says. An approval that reaches
 * the customer late leaves them less time, so staff get a task and can extend the deadline.
 */
export function bookingDelivery(state: BookingMailState, tasks: TasksService): MailDelivery {
  return {
    reference: bookingReference,
    isStale: async ({ tx, email, now, late }) => {
      if (!email.relatedEntityId || (!late && state !== 'approved')) return false;
      const b = await tx.booking.findUnique({ where: { id: email.relatedEntityId }, select: { status: true, approvalExpiresAt: true } });
      // An approval past its deadline says nothing true, however soon after queueing: the sweep may not have run yet.
      if (state === 'approved' && b?.approvalExpiresAt && b.approvalExpiresAt <= now) return true;
      return late && (!b || !STILL_TRUE[state].includes(b.status));
    },
    ...(state === 'approved'
      ? {
          afterLateSend: async ({ tx, email }) => {
            const b = email.relatedEntityId ? await tx.booking.findUnique({ where: { id: email.relatedEntityId }, select: { id: true, reference: true, approvalExpiresAt: true } }) : null;
            if (!b) return;
            await tasks.createSystemIn(tx, {
              title: `Check the deadline of booking ${b.reference}: its approval email reached the customer late`,
              dueAt: b.approvalExpiresAt, entityType: 'Booking', entityId: b.id, sourceRef: `mail:late_approval:${b.id}`,
            });
          },
        }
      : {}),
  };
}

/** A quote is never sent once its deadline has passed. */
export const quoteDelivery: MailDelivery = {
  reference: async (tx, email) => (email.relatedEntityId ? ((await tx.quote.findUnique({ where: { id: email.relatedEntityId }, select: { reference: true } }))?.reference ?? null) : null),
  isStale: async ({ tx, email, now }) => {
    const q = email.relatedEntityId ? await tx.quote.findUnique({ where: { id: email.relatedEntityId }, select: { expiresAt: true } }) : null;
    return !!q?.expiresAt && q.expiresAt <= now;
  },
};
