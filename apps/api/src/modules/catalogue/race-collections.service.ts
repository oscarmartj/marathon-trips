import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { LEAVING_SOON_DAYS } from '@mt/shared';
import type { createCollectionSchema, setCollectionRacesSchema, updateCollectionSchema } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound, unprocessable } from '../../platform/http/api-error';
import { NO_CLAIMS, assertClaimFree } from '../../platform/claims';
import { LEAVING_SOON, hasName, leavingSoonWhere, publicText, type PublicCollection } from './race-collections';
import { Tx, assertVersion, orConflict, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };

/** The same filter the public race list uses: published, not demo, not deleted (kept here to avoid importing the public service). */
const PUBLIC_RACE = { status: 'published', isDemo: false, deletedAt: null } satisfies Prisma.RaceWhereInput;
const SLUG_TAKEN = ['collection_slug_taken', 'Another collection already uses this slug'] as const;
const AUDIT_CLASSES = { raceIds: 'nopii' } as const;

/**
 * Task 17.3: race collections. Staff create, edit, order, publish and fill them (existing catalogue permissions, optimistic
 * versions, audit). The public side lists published collections that hold at least one publicly visible race, plus the
 * automatic "Leaving soon". A collection never makes a draft, demo or deleted race visible: every public read applies the
 * public race filter again.
 */
@Injectable()
export class RaceCollectionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private snapshot(c: { slug: string; name: unknown; description: unknown; displayOrder: number; published: boolean }) {
    return { slug: c.slug, name: c.name, description: c.description, displayOrder: c.displayOrder, published: c.published };
  }

  // ---- Panel ----

  /** Every collection (published or not) with how many races it holds, and the automatic one for reference. */
  async list() {
    const rows = await this.prisma.raceCollection.findMany({ orderBy: [{ displayOrder: 'asc' }, { slug: 'asc' }], include: { _count: { select: { races: { where: { race: { deletedAt: null } } } } } } });
    const leaving = await this.prisma.race.count({ where: { ...PUBLIC_RACE, ...leavingSoonWhere(new Date()) } });
    return view({
      items: rows.map(({ _count, ...c }) => ({ ...c, raceCount: _count.races })),
      automatic: { slug: LEAVING_SOON.slug, name: LEAVING_SOON.name, description: LEAVING_SOON.description, windowDays: LEAVING_SOON_DAYS, raceCount: leaving },
    });
  }

  async get(id: string) {
    const c = await this.prisma.raceCollection.findUnique({
      where: { id },
      include: { races: { where: { race: { deletedAt: null } }, orderBy: { race: { slug: 'asc' } }, include: { race: { select: { id: true, slug: true, name: true, status: true, isDemo: true } } } } },
    });
    if (!c) throw notFound('collection_not_found', 'Collection not found');
    const { races, ...rest } = c;
    return view({ ...rest, races: races.map((m) => m.race) });
  }

  async create(actor: Actor, input: z.infer<typeof createCollectionSchema>) {
    const { reason, ...data } = input;
    assertClaimFree('RaceCollection', data, NO_CLAIMS, { code: 'collection_claim_text' });
    const id = await this.prisma.$transaction(async (tx) => {
      const row = await orConflict(...SLUG_TAKEN, () => tx.raceCollection.create({ data }));
      await this.audit.record(tx, { actor, action: 'catalogue.collection.created', entityType: 'RaceCollection', entityId: row.id, reason, before: null, after: view(this.snapshot(row)) });
      return row.id;
    });
    return this.get(id);
  }

  async update(actor: Actor, id: string, input: z.infer<typeof updateCollectionSchema>) {
    const { version, reason, ...fields } = input;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.raceCollection.findUnique({ where: { id } });
      assertVersion(before, version, 'Collection not found');
      const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      // Task 22.5: what changes is checked; publishing checks everything the collection says.
      const publishing = data.published === true && !before.published;
      assertClaimFree('RaceCollection', publishing ? { ...before, ...data } : data, NO_CLAIMS, { code: 'collection_claim_text', previous: publishing ? null : before });
      const res = await orConflict(...SLUG_TAKEN, () => tx.raceCollection.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } }));
      if (res.count !== 1) throw versionConflict();
      const after = await tx.raceCollection.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.collection.updated', entityType: 'RaceCollection', entityId: id, reason, before: view(this.snapshot(before as typeof after)), after: view(this.snapshot(after)) });
    });
    return this.get(id);
  }

  /** Replaces the races of a collection with exactly the given ones. Every id must be a live race (a draft is allowed: it stays hidden until published). */
  async setRaces(actor: Actor, id: string, input: z.infer<typeof setCollectionRacesSchema>) {
    const { version, reason, raceIds } = input;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.raceCollection.findUnique({ where: { id }, include: { races: { select: { raceId: true } } } });
      assertVersion(before, version, 'Collection not found');
      const live = await tx.race.count({ where: { id: { in: raceIds }, deletedAt: null } });
      if (live !== raceIds.length) throw unprocessable('collection_race_not_found', 'One of the races does not exist');
      const res = await tx.raceCollection.updateMany({ where: { id, version }, data: { version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await tx.raceCollectionRace.deleteMany({ where: { collectionId: id, raceId: { notIn: raceIds } } });
      await tx.raceCollectionRace.createMany({ data: raceIds.map((raceId) => ({ collectionId: id, raceId })), skipDuplicates: true });
      const was = (before as typeof before & { races: Array<{ raceId: string }> }).races.map((r) => r.raceId).sort();
      await this.audit.record(tx, { actor, action: 'catalogue.collection.races_set', entityType: 'RaceCollection', entityId: id, reason, before: { raceIds: was }, after: { raceIds: [...raceIds].sort() }, fieldClasses: AUDIT_CLASSES });
    });
    return this.get(id);
  }

  /** Deletes the collection and its memberships (never a race). */
  async remove(actor: Actor, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx: Tx) => {
      const before = await tx.raceCollection.findUnique({ where: { id } });
      if (!before) throw notFound('collection_not_found', 'Collection not found');
      await tx.raceCollectionRace.deleteMany({ where: { collectionId: id } });
      await tx.raceCollection.delete({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.collection.deleted', entityType: 'RaceCollection', entityId: id, before: view(this.snapshot(before)), after: null });
    });
  }

  // ---- Public ----

  /**
   * Published collections with at least one publicly visible race, in the owner's order (then slug), then "Leaving soon"
   * when a race is leaving soon. A collection name without its en-AU text, or that makes a claim, is not shown.
   */
  async publicList(now = new Date()): Promise<{ items: PublicCollection[] }> {
    const [rows, counts, leaving] = await Promise.all([
      this.prisma.raceCollection.findMany({ where: { published: true }, orderBy: [{ displayOrder: 'asc' }, { slug: 'asc' }] }),
      this.prisma.raceCollectionRace.groupBy({ by: ['collectionId'], where: { collection: { published: true }, race: PUBLIC_RACE }, _count: { _all: true } }),
      this.prisma.race.count({ where: { ...PUBLIC_RACE, ...leavingSoonWhere(now) } }),
    ]);
    const byId = new Map(counts.map((c) => [c.collectionId, c._count._all]));
    const items: PublicCollection[] = rows.flatMap((c) => {
      const raceCount = byId.get(c.id) ?? 0;
      const name = publicText(c.name);
      return raceCount > 0 && hasName(name) ? [{ slug: c.slug, name, description: publicText(c.description), automatic: false, raceCount }] : [];
    });
    if (leaving > 0) items.push({ slug: LEAVING_SOON.slug, name: { ...LEAVING_SOON.name }, description: { ...LEAVING_SOON.description }, automatic: true, raceCount: leaving });
    return { items };
  }
}
