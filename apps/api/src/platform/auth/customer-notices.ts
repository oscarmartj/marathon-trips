import type { Prisma } from '../../generated/prisma/client';
import type { MailService } from '../mail/mail.service';
import { CUSTOMER_MAIL, type CustomerNotice } from './customer-security-mail';

/**
 * Queues a security notice to the account's own address, in the caller's transaction (it commits with the change it
 * reports). `occasion` makes the dedupe key: one notice per change.
 */
export async function queueNotice(mail: MailService, tx: Prisma.TransactionClient, user: { id: string; email: string }, notice: CustomerNotice, occasion: string): Promise<void> {
  const t = CUSTOMER_MAIL[notice];
  await mail.enqueue({
    to: user.email, templateKey: t.key, templateVersion: t.version, locale: 'en-AU',
    dedupeKey: `auth:${notice}:${user.id}:${occasion}`, relatedEntityType: 'User', relatedEntityId: user.id,
  }, tx);
}

export interface LockedUser {
  id: string;
  email: string;
  kind: string;
  status: string;
  totpEnabledAt: Date | null;
  totpResetDueAt: Date | null;
}

/**
 * The user's row lock: every change to a customer's factors or sessions takes it first (plan 5.1, 5.4), and so does the
 * magic-link sign-in (its upsert), so a sign-in, an activation and a "sign out the others" never interleave.
 */
export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<LockedUser | null> {
  const [u] = await tx.$queryRaw<LockedUser[]>`
    SELECT id::text AS id, email::text AS email, kind::text AS kind, status::text AS status, "totpEnabledAt", "totpResetDueAt"
      FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  return u ?? null;
}
