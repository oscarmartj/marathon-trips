import { Inject, Injectable } from '@nestjs/common';
import { PANEL_SEARCH_GROUP_SIZE, PANEL_SEARCH_PERMISSIONS, PANEL_SEARCH_TYPES } from '@mt/shared';
import type { PanelSearchGroup, PanelSearchResult, PanelSearchType } from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { foldedWordsMatch, searchWords, upperContains } from '../../platform/database/folded-search';
import { PrismaService } from '../../platform/database/prisma.service';

const READ = PANEL_SEARCH_GROUP_SIZE + 1;

/**
 * The search at the top of the panel (task 19.3, plan docs/plans/19.3.md). One bounded, read-only query per kind of record,
 * and only for the kinds whose read permission the caller holds: a kind it may not read is never queried, so the answer
 * says nothing about it, not even whether something matched. Nothing is logged and nothing is audited: the words typed
 * are names and email addresses.
 */
@Injectable()
export class PanelSearchService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async search(auth: AuthContext, q: string): Promise<PanelSearchResult> {
    const words = searchWords(q);
    if (words.length === 0) return { groups: [] };
    const eff = await this.access.effectiveFor(this.prisma, auth);
    const allowed = PANEL_SEARCH_TYPES.filter((type) => PANEL_SEARCH_PERMISSIONS[type].every((key) => eff.keys.has(key)));
    const groups = await Promise.all(allowed.map((type) => this.group(type, words, q)));
    return { groups };
  }

  private async group(type: PanelSearchType, words: string[], q: string): Promise<PanelSearchGroup> {
    switch (type) {
      case 'customers': {
        const rows = await this.prisma.$queryRaw<Array<{ id: string; givenName: string; familyName: string; email: string }>>`
          SELECT c."id", c."givenName", c."familyName", c."email"::text AS "email"
          FROM "customers" c
          WHERE c."deletedAt" IS NULL AND c."anonymisedAt" IS NULL
            AND ${foldedWordsMatch(words, [Prisma.sql`c."givenName"`, Prisma.sql`c."familyName"`, Prisma.sql`c."email"::text`])}
          ORDER BY public.mt_fold(c."familyName"), public.mt_fold(c."givenName"), c."id"
          LIMIT ${READ}`;
        return { type, ...bounded(rows.map((r) => ({ id: r.id, name: `${r.givenName} ${r.familyName}`.trim(), email: r.email }))) };
      }
      case 'bookings': {
        const reference = q.replace(/\s+/g, '');
        const rows = await this.prisma.$queryRaw<Array<{ id: string; reference: string; status: string; raceName: string; year: number }>>`
          SELECT b."id", b."reference", b."status"::text AS "status", COALESCE(r."name"->>'en-AU', '') AS "raceName", e."year"
          FROM "bookings" b
          JOIN "race_editions" e ON e."id" = b."editionId"
          JOIN "races" r ON r."id" = e."raceId"
          WHERE ${upperContains(Prisma.sql`b."reference"`, reference)}
          ORDER BY b."requestedAt" DESC, b."id" DESC
          LIMIT ${READ}`;
        return { type, ...bounded(rows) };
      }
      case 'races': {
        const rows = await this.prisma.$queryRaw<Array<{ id: string; name: string; city: string; status: string }>>`
          SELECT r."id", COALESCE(r."name"->>'en-AU', '') AS "name", r."city", r."status"::text AS "status"
          FROM "races" r
          WHERE r."deletedAt" IS NULL
            AND ${foldedWordsMatch(words, [Prisma.sql`(r."name"->>'en-AU')`, Prisma.sql`r."city"`, Prisma.sql`r."slug"`])}
          ORDER BY public.mt_fold(COALESCE(r."name"->>'en-AU', '')), r."id"
          LIMIT ${READ}`;
        return { type, ...bounded(rows) };
      }
      case 'packages': {
        const rows = await this.prisma.$queryRaw<Array<{ id: string; name: string; raceName: string; year: number; saleStatus: string }>>`
          SELECT p."id", COALESCE(p."name"->>'en-AU', '') AS "name", COALESCE(r."name"->>'en-AU', '') AS "raceName", e."year", p."saleStatus"::text AS "saleStatus"
          FROM "packages" p
          JOIN "race_editions" e ON e."id" = p."editionId"
          JOIN "races" r ON r."id" = e."raceId"
          WHERE p."deletedAt" IS NULL AND r."deletedAt" IS NULL
            AND ${foldedWordsMatch(words, [Prisma.sql`(p."name"->>'en-AU')`, Prisma.sql`p."slug"`, Prisma.sql`(r."name"->>'en-AU')`, Prisma.sql`e."year"::text`])}
          ORDER BY public.mt_fold(COALESCE(r."name"->>'en-AU', '')), e."year" DESC, public.mt_fold(COALESCE(p."name"->>'en-AU', '')), p."id"
          LIMIT ${READ}`;
        return { type, ...bounded(rows) };
      }
      case 'tasks': {
        const rows = await this.prisma.$queryRaw<Array<{ id: string; title: string }>>`
          SELECT t."id", t."title"
          FROM "tasks" t
          WHERE t."deletedAt" IS NULL AND ${foldedWordsMatch(words, [Prisma.sql`t."title"`])}
          ORDER BY t."createdAt" DESC, t."id" DESC
          LIMIT ${READ}`;
        return { type, ...bounded(rows) };
      }
    }
  }
}

function bounded<T>(rows: T[]): { items: T[]; more: boolean } {
  return { items: rows.slice(0, PANEL_SEARCH_GROUP_SIZE), more: rows.length > PANEL_SEARCH_GROUP_SIZE };
}
