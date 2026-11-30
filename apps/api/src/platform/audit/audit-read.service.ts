import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_PAGE_MAX } from '@mt/shared';
import { unprocessable } from '../http/api-error';
import { PrismaService } from '../database/prisma.service';

/** A page stops growing at about this many bytes of JSON (task 11.3): fifty rows of rows from before 11.3 can be large. */
export const AUDIT_PAGE_BYTE_BUDGET = 1_048_576;

export interface AuditHistoryRow {
  id: string;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  action: string;
  changes: unknown;
}

export interface AuditHistoryPage {
  items: AuditHistoryRow[];
  /** Pass it back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

const encodeCursor = (at: string, id: string): string => Buffer.from(`${at}|${id}`, 'utf8').toString('base64url');

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [at, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const date = at ? new Date(at) : null;
  if (rest.length > 0 || !date || Number.isNaN(date.getTime()) || date.toISOString() !== at || !id || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw unprocessable('invalid_cursor', 'The cursor is not valid');
  }
  return { at: date, id };
}

/**
 * History of a record (plan 4.4): `changes` only; personal values in AuditPiiValue are never returned here.
 * Pages by cursor, newest first (`occurredAt desc, id desc`), at most AUDIT_PAGE_MAX rows and about
 * AUDIT_PAGE_BYTE_BUDGET bytes a page (task 11.3).
 */
@Injectable()
export class AuditReadService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async history(entityType: string, entityId: string, opts: { limit?: number; cursor?: string } = {}): Promise<AuditHistoryPage> {
    const limit = Math.min(Math.max(opts.limit ?? AUDIT_PAGE_MAX, 1), AUDIT_PAGE_MAX);
    const after = opts.cursor ? decodeCursor(opts.cursor) : null;
    const rows = await this.prisma.auditLog.findMany({
      where: {
        entityType, entityId,
        ...(after ? { OR: [{ occurredAt: { lt: after.at } }, { occurredAt: after.at, id: { lt: after.id } }] } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: { id: true, occurredAt: true, actorType: true, actorId: true, action: true, changes: true },
    });
    const items: AuditHistoryRow[] = [];
    let bytes = 0;
    let more = rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const row = { ...r, occurredAt: r.occurredAt.toISOString() };
      bytes += JSON.stringify(row).length;
      // Always at least one row, so a page can never be empty while rows remain.
      if (items.length > 0 && bytes > AUDIT_PAGE_BYTE_BUDGET) { more = true; break; }
      items.push(row);
    }
    const last = items[items.length - 1];
    return { items, nextCursor: more && last ? encodeCursor(last.occurredAt, last.id) : null };
  }
}
