import type { Prisma } from '../../generated/prisma/client';
import { emailHash, hmacHex } from '../crypto/hmac';
import type { PrismaService } from '../database/prisma.service';
import { tooManyRequests } from '../http/api-error';
import { COUNT_WINDOW_SECONDS, delaySeconds } from './attempt-limiter';

type Db = Prisma.TransactionClient | PrismaService;

/** Answers about a staff password ("right" or "wrong") one source may get about one account in any 24 hours (task 22.4). */
export const ANSWERS_PER_SOURCE_PER_DAY = 20;
/** The same for all sources together. */
export const ANSWERS_PER_ACCOUNT_PER_DAY = 60;
export const ANSWER_WINDOW_MS = 24 * 3600_000;

/** What an attempt is counted under. Only HMACs reach the database: neither the address typed nor the client's IP. */
export interface AttemptKeys {
  accountKey: string;
  sourceKey: string;
}

/** `client` comes from rateLimitKey(req.ip): an IPv4 address or an IPv6 /64, as the trusted proxy reported it. */
export const attemptKeys = (key: string, email: string, client: string): AttemptKeys => ({
  accountKey: emailHash(key, email), sourceKey: hmacHex(key, `sign-in-source:${client}`),
});

/**
 * Counts a password attempt before the password is checked (G2, M2), for addresses with and without an account alike.
 *
 * The progressive delay is per account and source: a source that keeps failing waits (429), nobody else does. How many
 * answers an account gives in 24 hours is limited per source and overall. Past either limit nobody is refused, because a
 * refusal would let a third party keep the owner out; instead `answered` is false and the caller must not reveal whether
 * the password was right until a second factor has been accepted.
 */
export async function claimPasswordAttempt(prisma: PrismaService, keys: AttemptKeys, now: Date = new Date()): Promise<{ id: string; answered: boolean }> {
  return prisma.$transaction(async (tx) => {
    // One account at a time, so parallel guesses queue here instead of all reading the same count.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`staff-sign-in:${keys.accountKey}`}, 0))`;
    const last = await tx.staffSignInAttempt.findFirst({
      where: { ...keys, createdAt: { gt: new Date(now.getTime() - COUNT_WINDOW_SECONDS * 1000) } },
      orderBy: [{ createdAt: 'desc' }, { failures: 'desc' }], select: { failures: true, nextAllowedAt: true },
    });
    if (last?.nextAllowedAt && last.nextAllowedAt > now) throw tooManyRequests((last.nextAllowedAt.getTime() - now.getTime()) / 1000);
    const since = new Date(now.getTime() - ANSWER_WINDOW_MS);
    const [given] = await tx.$queryRaw<Array<{ account: number; source: number }>>`
      SELECT count(*)::int AS account, (count(*) FILTER (WHERE "sourceKey" = ${keys.sourceKey}))::int AS source
        FROM staff_sign_in_attempts WHERE "accountKey" = ${keys.accountKey} AND answered AND "createdAt" > ${since}::timestamptz`;
    const failures = (last?.failures ?? 0) + 1;
    const delay = delaySeconds(failures);
    return tx.staffSignInAttempt.create({
      data: {
        ...keys, failures, createdAt: now, nextAllowedAt: delay > 0 ? new Date(now.getTime() + delay * 1000) : null,
        answered: (given?.source ?? 0) < ANSWERS_PER_SOURCE_PER_DAY && (given?.account ?? 0) < ANSWERS_PER_ACCOUNT_PER_DAY,
      },
      select: { id: true, answered: true },
    });
  });
}

/** Gives back an attempt whose password was right: its answer and the delay it set. Earlier failures stay counted. */
export async function refundPasswordAttempt(db: Db, id: string): Promise<void> {
  await db.staffSignInAttempt.deleteMany({ where: { id } });
}

/**
 * After a complete sign-in: this source starts from zero for this account, no other source does. The answers it used stay
 * counted, so someone who shares the address gains no guesses each time the person signs in.
 */
export async function clearSourceDelay(db: Db, keys: AttemptKeys): Promise<void> {
  await db.staffSignInAttempt.updateMany({ where: { ...keys }, data: { failures: 0, nextAllowedAt: null } });
}

/** New credentials (reset or set-up): guesses at the old ones no longer count. */
export async function forgetAttempts(db: Db, key: string, email: string): Promise<void> {
  await db.staffSignInAttempt.deleteMany({ where: { accountKey: emailHash(key, email) } });
}

/** Daily maintenance: nothing reads a row older than the answer window. */
export async function purgeAttempts(db: Db, now: Date): Promise<number> {
  return (await db.staffSignInAttempt.deleteMany({ where: { createdAt: { lte: new Date(now.getTime() - ANSWER_WINDOW_MS) } } })).count;
}
