import { Prisma } from '../../generated/prisma/client';
import { ApiError, conflict, notFound } from '../../platform/http/api-error';

export type Tx = Prisma.TransactionClient;

/** JSON-safe copy of a row for responses and audit snapshots: dates as ISO strings. */
export function view<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Runs a write and turns a unique-constraint failure into a 409 with fixed wording. */
export async function orConflict<T>(code: string, message: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict(code, message);
    throw err;
  }
}

export const versionConflict = (): ApiError => conflict('version_conflict', 'Someone else changed this. Reload and try again.');

/** 404 when the row is missing, 409 when its version is not the one the caller read. */
export function assertVersion(row: { version: number } | null, expected: number, what = 'Not found'): asserts row is { version: number } {
  if (!row) throw notFound('not_found', what);
  if (row.version !== expected) throw versionConflict();
}

/** Keeps only the keys whose value is not undefined (an omitted field in a PATCH body). */
export function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The entries of `changes` whose value is not the one the row has. Content fields are single values; a date may come as text. */
export function differences(row: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const plain = (v: unknown, other: unknown): unknown => (v instanceof Date ? v.toISOString() : typeof v === 'string' && other instanceof Date ? new Date(v).toISOString() : (v ?? null));
  return Object.fromEntries(Object.entries(changes).filter(([k, v]) => v !== undefined && plain(v, row[k]) !== plain(row[k], v)));
}

/** Splits plain text into paragraphs at blank lines. The web renders each as a <p>; nothing is ever treated as HTML. */
export function paragraphs(text: string): string[] {
  return text.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
}
