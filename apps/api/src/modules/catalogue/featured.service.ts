import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { MAX_FEATURED_RACES } from '@mt/shared';
import type { reorderFeaturedRacesSchema, setRaceFeaturedSchema } from '@mt/shared';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { conflict } from '../../platform/http/api-error';
import { Tx, assertVersion, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };

/** One lock for every change to the featured list, so two changes never interleave (task 15.1). */
export async function lockFeatured(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('catalogue.featured_races'))`;
}

/**
 * Writes the given races at positions 1..n in one statement. The current positions are first moved out of the way
 * (+500), so the unique index is never hit in the middle and nobody can read a half-written order. Races left out lose their position.
 */
export async function writeFeaturedOrder(tx: Tx, raceIds: string[]): Promise<void> {
  await tx.$executeRaw`UPDATE races SET "featuredRank" = "featuredRank" + 500 WHERE "featuredRank" IS NOT NULL`;
  if (raceIds.length > 0) {
    await tx.$executeRaw`UPDATE races r SET "featuredRank" = o.rank::int, "updatedAt" = now() FROM unnest(${raceIds}::uuid[]) WITH ORDINALITY AS o(id, rank) WHERE r.id = o.id`;
  }
  // Whatever is still out of the way (+500) was left out of the list.
  await tx.$executeRaw`UPDATE races SET "featuredRank" = NULL, "updatedAt" = now() WHERE "featuredRank" > 500`;
}

/** The featured races in order, in the caller's transaction. */
export const featuredIds = async (tx: Tx): Promise<string[]> =>
  (await tx.race.findMany({ where: { featuredRank: { not: null } }, orderBy: { featuredRank: 'asc' }, select: { id: true } })).map((r) => r.id);

/** Closes the gap after a race leaves the list: the rest keep their order at 1..n. Caller holds the lock. */
export async function compactFeatured(tx: Tx): Promise<void> {
  await writeFeaturedOrder(tx, await featuredIds(tx));
}

/** The home page's featured races, chosen in the panel (task 15.1). */
@Injectable()
export class FeaturedRacesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list() {
    const rows = await this.prisma.race.findMany({
      where: { featuredRank: { not: null }, deletedAt: null }, orderBy: { featuredRank: 'asc' },
      select: { id: true, slug: true, name: true, city: true, countryCode: true, status: true, featuredRank: true, version: true },
    });
    return view({ items: rows, max: MAX_FEATURED_RACES });
  }

  /** Features a race (last position) or removes it (the rest close up). Only a published, non-demo, live race can be featured. */
  async setFeatured(actor: Actor, id: string, input: z.infer<typeof setRaceFeaturedSchema>) {
    await this.prisma.$transaction(async (tx) => {
      await lockFeatured(tx);
      const before = await tx.race.findFirst({ where: { id, deletedAt: null } });
      assertVersion(before, input.version, 'Race not found');
      const current = before as typeof before & { featuredRank: number | null; status: string; isDemo: boolean };
      const ids = await featuredIds(tx);
      if (input.featured) {
        if (current.isDemo) throw conflict('demo_cannot_be_featured', 'Demo data cannot be featured');
        if (current.status !== 'published') throw conflict('race_not_published', 'Only a published race can be featured');
        if (current.featuredRank === null) {
          if (ids.length >= MAX_FEATURED_RACES) throw conflict('featured_limit_reached', `You can feature at most ${MAX_FEATURED_RACES} races. Remove one first.`);
          ids.push(id);
        }
      } else {
        const at = ids.indexOf(id);
        if (at >= 0) ids.splice(at, 1);
      }
      const res = await tx.race.updateMany({ where: { id, version: input.version }, data: { version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await writeFeaturedOrder(tx, ids);
      const after = await tx.race.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, {
        actor, action: input.featured ? 'catalogue.race.featured' : 'catalogue.race.unfeatured', entityType: 'Race', entityId: id, reason: input.reason,
        before: { featuredRank: current.featuredRank }, after: { featuredRank: after.featuredRank },
      });
    });
    return this.list();
  }

  /** Puts the featured races in a new order. The list must be exactly the races featured now, else the screen is out of date. */
  async reorder(actor: Actor, input: z.infer<typeof reorderFeaturedRacesSchema>) {
    await this.prisma.$transaction(async (tx) => {
      await lockFeatured(tx);
      const before = await featuredIds(tx);
      const wanted = input.raceIds;
      const same = wanted.length === before.length && new Set(wanted).size === wanted.length && wanted.every((x) => before.includes(x));
      if (!same) throw conflict('featured_set_changed', 'The featured list changed. Reload and try again.');
      await writeFeaturedOrder(tx, wanted);
      for (const [i, raceId] of wanted.entries()) {
        const was = before.indexOf(raceId) + 1;
        if (was !== i + 1) await this.audit.record(tx, { actor, action: 'catalogue.race.featured_reordered', entityType: 'Race', entityId: raceId, reason: input.reason, before: { featuredRank: was }, after: { featuredRank: i + 1 } });
      }
    });
    return this.list();
  }

  /** Public: the featured races in order. Same filters as the public catalogue; the caller shapes each race. */
  async publicIds(): Promise<string[]> {
    const rows = await this.prisma.race.findMany({
      where: { featuredRank: { not: null }, status: 'published', isDemo: false, deletedAt: null }, orderBy: { featuredRank: 'asc' }, select: { id: true }, take: MAX_FEATURED_RACES,
    });
    return rows.map((r) => r.id);
  }
}
