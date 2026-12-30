import { SYSTEM_ACTOR, type AuditService } from '../platform/audit/audit.service';
import type { PrismaService } from '../platform/database/prisma.service';

export interface DiscardResult {
  total: number;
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
  const where = { status: 'queued' as const, createdAt: { lt: opts.before }, ...(opts.kinds.length ? { templateKey: { in: opts.kinds } } : {}) };
  return prisma.$transaction(async (tx) => {
    const rows = await tx.outboundEmail.findMany({ where, select: { id: true, templateKey: true } });
    const by = new Map<string, number>();
    for (const r of rows) by.set(r.templateKey, (by.get(r.templateKey) ?? 0) + 1);
    const kinds = [...by].map(([kind, count]) => ({ kind, count })).sort((a, b) => a.kind.localeCompare(b.kind));
    if (!opts.apply || rows.length === 0) return { total: rows.length, kinds };
    const done = await tx.outboundEmail.updateMany({ where: { ...where, id: { in: rows.map((r) => r.id) } }, data: { status: 'suppressed', error: 'discarded_after_restore' } });
    await audit.record(tx, {
      actor: SYSTEM_ACTOR, action: 'mail.queued.discarded', entityType: 'OutboundEmail', entityId: '00000000-0000-0000-0000-000000000000',
      after: { count: done.count, kinds: kinds.map((k) => `${k.kind}:${k.count}`), before: opts.before.toISOString() },
      fieldClasses: { count: 'nopii', kinds: 'nopii', before: 'nopii' },
    });
    return { total: done.count, kinds };
  });
}
