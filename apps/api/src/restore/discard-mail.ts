import type { Prisma } from '../generated/prisma/client';
import { SYSTEM_ACTOR, type AuditService } from '../platform/audit/audit.service';
import type { PrismaService } from '../platform/database/prisma.service';

/** What a discarded email keeps as its reason: the panel tells it apart from a blocked address with this. */
export const DISCARDED_AFTER_RESTORE = 'discarded_after_restore';

/**
 * Why nothing may be discarded now, or null. With the background workers on, an email can be on its way out while it is
 * discarded. `env` is what the process was started with, before the console order switches its own workers off.
 */
export function discardRefusal(env: { JOBS_WORKERS?: string }): string | null {
  return env.JOBS_WORKERS === 'off'
    ? null
    : 'The background workers are on, so email may be going out. Start the API with JOBS_WORKERS=off (docs/deploy/guide.md) and run this again; nothing was changed.';
}

/** The mail the order may touch. Any further condition on what is safe to discard belongs here and nowhere else. */
function queuedBefore(opts: { before: Date; kinds: string[] }): Prisma.OutboundEmailWhereInput {
  return { status: 'queued', createdAt: { lt: opts.before }, ...(opts.kinds.length ? { templateKey: { in: opts.kinds } } : {}) };
}

/** An email with a live claim (task 24.2) may be on its way out, so it is not recorded as never sent: it is left. */
function discardable(opts: { before: Date; kinds: string[] }, now: Date): Prisma.OutboundEmailWhereInput {
  return { AND: [queuedBefore(opts), { OR: [{ claimedUntil: null }, { claimedUntil: { lte: now } }] }] };
}

export interface DiscardResult {
  /** When the oldest and the newest of the emails were created; null when there is none. */
  oldest: Date | null;
  newest: Date | null;
  total: number;
  /** Left queued because a send claimed them in the last few minutes. */
  beingSent: number;
  kinds: Array<{ kind: string; count: number }>;
}

/**
 * `mail:discard-queued` (task 24.4): mail that was queued in a restored backup may have been sent already, or be about
 * something that has changed since. Only `queued` mail created before the cut-off; the caller makes sure the cut-off is
 * not after the restore. A discarded email is `suppressed`, so the job waiting for it does nothing, and its dedupe key
 * stays: the same fact does not queue it again.
 */
export async function discardQueuedMail(
  prisma: PrismaService,
  audit: AuditService,
  opts: { before: Date; kinds: string[]; apply: boolean },
): Promise<DiscardResult> {
  const now = new Date();
  const where = discardable(opts, now);
  return prisma.$transaction(async (tx) => {
    const rows = await tx.outboundEmail.findMany({ where, select: { id: true, templateKey: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
    const beingSent = await tx.outboundEmail.count({ where: { AND: [queuedBefore(opts), { claimedUntil: { gt: now } }] } });
    const span = { oldest: rows[0]?.createdAt ?? null, newest: rows.at(-1)?.createdAt ?? null };
    const by = new Map<string, number>();
    for (const r of rows) by.set(r.templateKey, (by.get(r.templateKey) ?? 0) + 1);
    const kinds = [...by].map(([kind, count]) => ({ kind, count })).sort((a, b) => a.kind.localeCompare(b.kind));
    if (!opts.apply || rows.length === 0) return { total: rows.length, beingSent, kinds, ...span };
    const done = await tx.outboundEmail.updateMany({ where: { AND: [where, { id: { in: rows.map((r) => r.id) } }] }, data: { status: 'suppressed', error: DISCARDED_AFTER_RESTORE, claimedUntil: null } });
    await audit.record(tx, {
      actor: SYSTEM_ACTOR, action: 'mail.queued.discarded', entityType: 'OutboundEmail', entityId: '00000000-0000-0000-0000-000000000000',
      after: { count: done.count, kinds: kinds.map((k) => `${k.kind}:${k.count}`), before: opts.before.toISOString() },
      fieldClasses: { count: 'nopii', kinds: 'nopii', before: 'nopii' },
    });
    return { total: done.count, beingSent, kinds, ...span };
  });
}
