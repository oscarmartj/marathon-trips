import type { PrismaService } from '../platform/database/prisma.service';

/** The time scripts/backup/restore.sh wrote on the database it restored into, or null: not restored, or restored by other means. */
export async function restoredAt(prisma: PrismaService): Promise<Date | null> {
  const [row] = await prisma.$queryRaw<Array<{ v: string | null }>>`SELECT current_setting('mt.restored_at', true) AS v`;
  const at = row?.v ? new Date(row.v) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}
