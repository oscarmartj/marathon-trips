import { Prisma } from '../../generated/prisma/client';
import type { AttemptKeys } from './sign-in-attempts';

/** An hour ends for the summary once nothing that began in it can still be writing. */
export const HOUR_CLOSES_AFTER_MS = 5 * 60_000;
export const HOUR_MS = 3600_000;

/** What an hour of attempts on one account left out of the audit. */
export interface UnwrittenHour {
  accountKey: string;
  hour: Date;
  attempts: number;
  sources: number;
}

/**
 * Counts one attempt the audit does not write (task 22.8), unless it was `written`. A part of the statement that writes the
 * audit row, so the text the database gets is the same in both cases. A row per source, so sources do not wait for each other.
 */
export const countUnwritten = ({ accountKey, sourceKey }: AttemptKeys, written: boolean): Prisma.Sql => Prisma.sql`
  INSERT INTO staff_sign_in_unwritten AS u ("accountKey", hour, "sourceKey", attempts)
  SELECT ${accountKey}::text, date_trunc('hour', clock_timestamp(), 'UTC'), ${sourceKey}::text, 1 WHERE NOT ${written}::boolean
  ON CONFLICT ("accountKey", hour, "sourceKey") DO UPDATE SET attempts = u.attempts + 1`;

/** Takes the counts of every hour that is over, each hour of each account once: the caller writes them in the same transaction. */
export async function takeUnwritten(tx: Prisma.TransactionClient, now: Date): Promise<UnwrittenHour[]> {
  const before = new Date(Math.floor((now.getTime() - HOUR_CLOSES_AFTER_MS) / HOUR_MS) * HOUR_MS);
  // One job at a time, so an hour is never split between two.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('auth.sign_in_summary'))`;
  return tx.$queryRaw<UnwrittenHour[]>`
    WITH taken AS (DELETE FROM staff_sign_in_unwritten WHERE hour < ${before}::timestamptz RETURNING "accountKey", hour, attempts)
    SELECT "accountKey", hour, sum(attempts)::int AS attempts, count(*)::int AS sources FROM taken GROUP BY "accountKey", hour ORDER BY hour, "accountKey"`;
}
