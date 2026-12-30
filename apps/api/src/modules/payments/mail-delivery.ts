import type { Prisma } from '../../generated/prisma/client';
import type { MailDelivery, QueuedMail } from '../../platform/mail/templates';

const linkOf = (tx: Prisma.TransactionClient, email: QueuedMail) =>
  email.relatedEntityId
    ? tx.paymentLink.findUnique({ where: { id: email.relatedEntityId }, select: { expiresAt: true, bookingId: true, targetScheduleItem: { select: { dueDate: true } } } })
    : Promise.resolve(null);

const reference = async (tx: Prisma.TransactionClient, email: QueuedMail) => {
  const link = await linkOf(tx, email);
  return link ? ((await tx.booking.findUnique({ where: { id: link.bookingId }, select: { reference: true } }))?.reference ?? null) : null;
};

/** The calendar day in Brisbane, as YYYY-MM-DD: due dates are business days there. */
const brisbaneDay = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(d);

/** Task 24.2: a payment link is never sent once its deadline has passed. */
export const paymentLinkDelivery: MailDelivery = {
  reference,
  isStale: async ({ tx, email, now }) => {
    const link = await linkOf(tx, email);
    return !!link && link.expiresAt <= now;
  },
};

/** A late reminder is also dropped once the day it names has passed. */
export const reminderDelivery: MailDelivery = {
  reference,
  isStale: async ({ tx, email, now, late }) => {
    const link = await linkOf(tx, email);
    if (!link) return false;
    return link.expiresAt <= now || (late && link.targetScheduleItem.dueDate.toISOString().slice(0, 10) < brisbaneDay(now));
  },
};
