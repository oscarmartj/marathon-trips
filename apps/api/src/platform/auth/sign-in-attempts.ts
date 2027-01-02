import type { Prisma } from '../../generated/prisma/client';
import { emailHash, hmacHex } from '../crypto/hmac';
import type { PrismaService } from '../database/prisma.service';
import { tooManyRequests } from '../http/api-error';
import { COUNT_WINDOW_SECONDS } from './attempt-limiter';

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
export const attemptKeys = (key: string, email: string, client: string): AttemptKeys => ({ accountKey: emailHash(key, email), sourceKey: sourceKeyOf(key, client) });
export const sourceKeyOf = (key: string, client: string): string => hmacHex(key, `sign-in-source:${client}`);

/**
 * Counts a password attempt before the password is checked (G2, M2), for addresses with and without an account alike.
 *
 * The progressive delay is per account and source: a source that keeps failing waits (429), nobody else does. How many
 * answers an account gives in 24 hours is limited per source and overall. Past either limit nobody is refused, because a
 * refusal would let a third party keep the owner out; instead `answered` is false and the caller must not reveal whether
 * the password was right until a second factor has been accepted.
 *
 * Review round 1: single statements on rows found by their key, each its own transaction, so the cost does not grow with the
 * attack and no connection is held between them. Past the overall limit only the source's own row is written, so attempts
 * from different places do not queue for one row. An interruption half-way can only lose an answer, never add one.
 */
export async function claimPasswordAttempt(db: Db, keys: AttemptKeys, now: Date = new Date()): Promise<{ answered: boolean }> {
  const { accountKey, sourceKey } = keys;
  const since = new Date(now.getTime() - ANSWER_WINDOW_MS);
  // The delay of delaySeconds(): none for two failures in a row, then 1 s doubling to 15 minutes; an hour of silence resets it.
  const [source] = await db.$queryRaw<Array<{ answers: number }>>`
    INSERT INTO staff_sign_in_sources AS s ("accountKey", "sourceKey", failures, "lastAttemptAt")
    VALUES (${accountKey}, ${sourceKey}, 1, ${now}::timestamptz)
    ON CONFLICT ("accountKey", "sourceKey") DO UPDATE SET
      failures = CASE WHEN s."lastAttemptAt" <= ${now}::timestamptz - ${COUNT_WINDOW_SECONDS} * interval '1 second' THEN 1 ELSE s.failures + 1 END,
      "nextAllowedAt" = CASE WHEN s.failures >= 2 AND s."lastAttemptAt" > ${now}::timestamptz - ${COUNT_WINDOW_SECONDS} * interval '1 second'
        THEN ${now}::timestamptz + make_interval(secs => LEAST(power(2, LEAST(s.failures + 1, 20) - 3), 900)) END,
      "lastAttemptAt" = ${now}::timestamptz
      WHERE s."nextAllowedAt" IS NULL OR s."nextAllowedAt" <= ${now}::timestamptz
    RETURNING (SELECT count(*)::int FROM unnest(s."answeredAt") a WHERE a > ${since}::timestamptz) AS answers`;
  if (!source) {
    const row = await db.staffSignInSource.findUnique({ where: { accountKey_sourceKey: keys }, select: { nextAllowedAt: true } });
    throw tooManyRequests(row?.nextAllowedAt ? (row.nextAllowedAt.getTime() - now.getTime()) / 1000 : 1);
  }
  if (source.answers >= ANSWERS_PER_SOURCE_PER_DAY) return { answered: false };
  // Read without a lock first: past the limit, which is where an attack spends its time, nothing waits for this row.
  const [given] = await db.$queryRaw<Array<{ answers: number }>>`
    SELECT (SELECT count(*)::int FROM unnest("answeredAt") a WHERE a > ${since}::timestamptz) AS answers FROM staff_sign_in_accounts WHERE "accountKey" = ${accountKey}`;
  if ((given?.answers ?? 0) >= ANSWERS_PER_ACCOUNT_PER_DAY) return { answered: false };
  // The count is checked again on the locked row, so parallel guesses cannot pass it. The lists never outgrow the limits.
  const account = await db.$executeRaw`
    INSERT INTO staff_sign_in_accounts AS s ("accountKey", "answeredAt", "lastAnswerAt") VALUES (${accountKey}, ARRAY[${now}::timestamptz], ${now}::timestamptz)
    ON CONFLICT ("accountKey") DO UPDATE SET "lastAnswerAt" = ${now}::timestamptz,
      "answeredAt" = ARRAY(SELECT a FROM unnest(s."answeredAt") a WHERE a > ${since}::timestamptz) || ${now}::timestamptz
      WHERE (SELECT count(*) FROM unnest(s."answeredAt") a WHERE a > ${since}::timestamptz) < ${ANSWERS_PER_ACCOUNT_PER_DAY}`;
  if (account !== 1) return { answered: false };
  const own = await db.$executeRaw`
    UPDATE staff_sign_in_sources s SET "answeredAt" = ARRAY(SELECT a FROM unnest(s."answeredAt") a WHERE a > ${since}::timestamptz) || ${now}::timestamptz
    WHERE "accountKey" = ${accountKey} AND "sourceKey" = ${sourceKey}
      AND (SELECT count(*) FROM unnest(s."answeredAt") a WHERE a > ${since}::timestamptz) < ${ANSWERS_PER_SOURCE_PER_DAY}`;
  return { answered: own === 1 };
}

/** Gives back an answered attempt (made at `at`) whose password was right: its answer and the delay it set. Earlier failures stay counted. */
export async function refundPasswordAttempt(db: Db, keys: AttemptKeys, at: Date): Promise<void> {
  // One occurrence only: two attempts may share a millisecond.
  await db.$executeRaw`
    UPDATE staff_sign_in_accounts SET "answeredAt" = "answeredAt"[:array_position("answeredAt", ${at}::timestamptz) - 1] || "answeredAt"[array_position("answeredAt", ${at}::timestamptz) + 1:]
    WHERE "accountKey" = ${keys.accountKey} AND ${at}::timestamptz = ANY ("answeredAt")`;
  await db.$executeRaw`
    UPDATE staff_sign_in_sources SET failures = GREATEST(failures - 1, 0), "nextAllowedAt" = NULL,
      "answeredAt" = "answeredAt"[:array_position("answeredAt", ${at}::timestamptz) - 1] || "answeredAt"[array_position("answeredAt", ${at}::timestamptz) + 1:]
    WHERE "accountKey" = ${keys.accountKey} AND "sourceKey" = ${keys.sourceKey} AND ${at}::timestamptz = ANY ("answeredAt")`;
}

/**
 * After a complete sign-in: this source starts from zero for this account, no other source does. The answers it used stay
 * counted, so someone who shares the address gains no guesses each time the person signs in.
 */
export async function clearSourceDelay(db: Db, keys: AttemptKeys): Promise<void> {
  await db.staffSignInSource.updateMany({ where: { ...keys }, data: { failures: 0, nextAllowedAt: null } });
}

/** New credentials (reset or set-up): guesses at the old ones no longer count. */
export async function forgetAttempts(db: Db, key: string, email: string): Promise<void> {
  const where = { accountKey: emailHash(key, email) };
  await db.staffSignInSource.deleteMany({ where });
  await db.staffSignInAccount.deleteMany({ where });
}

/** Daily maintenance: nothing reads a row whose last attempt is older than the answer window. */
export async function purgeAttempts(db: Db, now: Date): Promise<number> {
  const before = new Date(now.getTime() - ANSWER_WINDOW_MS);
  const sources = await db.staffSignInSource.deleteMany({ where: { lastAttemptAt: { lte: before } } });
  const accounts = await db.staffSignInAccount.deleteMany({ where: { lastAnswerAt: { lte: before } } });
  return sources.count + accounts.count;
}
