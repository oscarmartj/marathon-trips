import type { PrismaService } from '../platform/database/prisma.service';

/** The time scripts/backup/restore.sh wrote on the database it restored into, or null: not restored, or restored by other means. */
export async function restoredAt(prisma: Pick<PrismaService, '$queryRaw'>): Promise<Date | null> {
  const [row] = await prisma.$queryRaw<Array<{ v: string | null }>>`SELECT current_setting('mt.restored_at', true) AS v`;
  const at = row?.v ? new Date(row.v) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/**
 * Task 24.13: mail created before this may have been sent after the backup the database came from. The time of the restore
 * or, for a database restored by other means, the latest cut-off `mail:discard-queued` was run with; null when neither.
 */
export async function restoreCutOff(db: Pick<PrismaService, '$queryRaw'>): Promise<Date | null> {
  const recorded = await restoredAt(db);
  if (recorded) return recorded;
  const [row] = await db.$queryRaw<Array<{ at: Date | null }>>`
    SELECT max((changes->'before'->>'after')::timestamptz) AS at FROM audit_logs
     WHERE "entityType" = 'OutboundEmail' AND "entityId" = '00000000-0000-0000-0000-000000000000' AND action = 'mail.queued.discarded'`;
  return row?.at ?? null;
}
