import { Prisma } from '../../generated/prisma/client';
import { conflict } from '../http/api-error';
import type { PrismaService } from './prisma.service';

/** SQLSTATEs after which the whole transaction can simply run again (plan 0.1, 6.3). */
const RETRYABLE = new Set(['40001', '40P01']);

/**
 * How many times runTransaction has run a transaction again, by cause, since the process started. Read by tests (task
 * 2.4: requests that lock pools in opposite orders must never deadlock); nothing else depends on it.
 */
export const TRANSACTION_RETRIES = { deadlock: 0, serialisation: 0 };

/** True when `FOR UPDATE NOWAIT` found a row held by someone else (SQLSTATE 55P03), however Prisma wraps it. */
export function isLockNotAvailableError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.message} ${JSON.stringify((err as { meta?: unknown }).meta ?? {})}` : '';
  return /55P03|could not obtain lock/.test(text);
}

/** True for a serialisation failure or a deadlock, however Prisma wraps it (P2034 or the raw SQLSTATE). */
export function isRetryableTransactionError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') return true;
  const text = err instanceof Error ? `${err.message} ${JSON.stringify((err as { meta?: unknown }).meta ?? {})}` : '';
  for (const code of RETRYABLE) if (text.includes(code)) return true;
  return /could not serialize access|deadlock detected/.test(text);
}

/**
 * True when the database refused to write something for an erased customer (trigger mt_customer_not_erased, task 5.5,
 * SQLSTATE MT409), however Prisma wraps it. The API answers 409 customer_closed.
 */
export function isCustomerErasedError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'MT409') return true;
  const text = err instanceof Error ? `${err.message} ${JSON.stringify((err as { meta?: unknown }).meta ?? {})} ${String((err as { cause?: unknown }).cause ?? '')}` : '';
  return /MT409|customer_erased/.test(text);
}

/**
 * Task 24.1: true only when Prisma ran out of time, waiting for a connection to start a transaction or because the
 * transaction expired before a query or its commit. One code (P2028) covers every transaction-manager error, including
 * faults of ours such as a query on a committed transaction, so the text decides too: its last line, because the lines
 * before it can quote source and arguments. The operations are those the installed runtime names. If Prisma words it differently one day, the answer is a 500 again and
 * test/platform/error-traces.test.ts, which provokes real timeouts, fails.
 */
export function isTransactionTimeout(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2028') return false;
  const last = err.message.slice(err.message.lastIndexOf('\n') + 1);
  return /^Transaction API error: (?:Unable to start a transaction in the given time\.|A (?:query|batch query|commit|rollback|start) cannot be executed on an expired transaction\.)/.test(last);
}

export interface RunTransactionOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Including the first. Default 3 (plan 0.1, 6.3). */
  maxAttempts?: number;
  timeout?: number;
  /** How long to wait for a connection from the pool. */
  maxWait?: number;
}

/**
 * Runs `fn` in a transaction and runs it again, after a short random wait, when PostgreSQL aborts it with a
 * serialisation failure or a deadlock. When the attempts run out the caller gets a 409 `busy_try_again`, never a 500
 * and never the raw 40001 (plan 2.2, section 15, point 3). `fn` must be safe to run more than once: everything it
 * writes is in the transaction that is rolled back.
 */
export async function runTransaction<T>(prisma: PrismaService, fn: (tx: Prisma.TransactionClient) => Promise<T>, opts: RunTransactionOptions = {}): Promise<T> {
  const attempts = opts.maxAttempts ?? 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: opts.isolationLevel, timeout: opts.timeout, maxWait: opts.maxWait });
    } catch (err) {
      if (!isRetryableTransactionError(err)) throw err;
      const text = err instanceof Error ? `${err.message} ${JSON.stringify((err as { meta?: unknown }).meta ?? {})}` : '';
      if (/40P01|deadlock detected/.test(text)) TRANSACTION_RETRIES.deadlock++;
      else TRANSACTION_RETRIES.serialisation++;
      if (attempt >= attempts) throw conflict('busy_try_again', 'Many people are doing this at once. Try again.');
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.floor(Math.random() * 20 * attempt)));
    }
  }
}
