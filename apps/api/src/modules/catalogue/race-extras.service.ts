import { Inject, Injectable } from '@nestjs/common';
import { assertClaimFree } from '../../platform/claims';
import { raceAllowed } from './claims';
import type { z } from 'zod';
import type { SaleStatus, createRaceExtraSchema, updateRaceExtraSchema } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { conflict, notFound } from '../../platform/http/api-error';
import { CatalogueChangeGuards, PackageOpenGates } from './open-gates';
import { LIVE_SALE_STATUSES } from './transitions';
import { Tx, lockPackage, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };
type RaceExtraRow = Prisma.RaceExtraGetPayload<object>;

/** The fields of a catalogue entry that every offer copies (migration 0049 keeps the copy). */
export const ENTRY_FIELDS = ['kind', 'name', 'description', 'pricingUnit', 'availableTo'] as const;
export type EntryChanges = Partial<Pick<RaceExtraRow, (typeof ENTRY_FIELDS)[number]>>;

/** Stable JSON text: jsonb does not keep key order, so two equal LocalizedText values may come back in another order. */
const stable = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
    : JSON.stringify(v);
export const sameValue = (a: unknown, b: unknown): boolean => stable(a) === stable(b);

/** Only the entry fields of `input` that differ from `before` (a body with the same values changes nothing). */
export function changedEntryFields(before: Pick<RaceExtraRow, (typeof ENTRY_FIELDS)[number]>, input: Record<string, unknown>): EntryChanges {
  const out: Record<string, unknown> = {};
  for (const k of ENTRY_FIELDS) if (input[k] !== undefined && !sameValue(input[k], before[k])) out[k] = input[k];
  return out as EntryChanges;
}

/**
 * Task 16.1a: a race's catalogue of extras (plan docs/plans/16.1a-race-extras-catalogue.md). Packages of the race offer
 * its entries; an offer copies the entry's descriptive and price-meaning fields (the database keeps the copy), and its
 * price lives in the package's price version. A change of the price meaning is refused once any offer was priced in a
 * published version or booked (plan review, point 1), and otherwise passes every package's own change guards.
 */
@Injectable()
export class RaceExtrasService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PackageOpenGates) private readonly gates: PackageOpenGates,
    @Inject(CatalogueChangeGuards) private readonly changeGuards: CatalogueChangeGuards,
  ) {}

  /** The race's entries, newest last. Offers (package ids and slugs) only when `withOffers` (catalogue.package.read). */
  async list(raceId: string, withOffers: boolean) {
    const race = await this.prisma.race.findFirst({ where: { id: raceId, deletedAt: null }, select: { id: true } });
    if (!race) throw notFound('race_not_found', 'Race not found');
    const rows = await this.prisma.raceExtra.findMany({
      where: { raceId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        offers: {
          // Offers of a deleted package count as withdrawn and are not shown.
          where: { package: { deletedAt: null } },
          select: { id: true, mandatory: true, deletedAt: true, package: { select: { id: true, slug: true, edition: { select: { year: true } } } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    return view(
      rows.map(({ offers, ...r }) => ({
        ...entryView(r),
        liveOffers: offers.filter((o) => o.deletedAt === null).length,
        ...(withOffers
          ? { offers: offers.map((o) => ({ extraId: o.id, packageId: o.package.id, packageSlug: o.package.slug, editionYear: o.package.edition.year, mandatory: o.mandatory, withdrawn: o.deletedAt !== null })) }
          : {}),
      })),
    );
  }

  async create(actor: Actor, raceId: string, input: z.infer<typeof createRaceExtraSchema>) {
    const row = await this.prisma.$transaction(async (tx) => this.createIn(tx, actor, raceId, input));
    return view(entryView(row));
  }

  /** Creates an entry in `tx` (also used by the package route's inline extras until the panel moves, task 16.1b). */
  async createIn(tx: Tx, actor: Actor, raceId: string, input: z.infer<typeof createRaceExtraSchema>, context?: Record<string, string>) {
    const race = await tx.race.findFirst({ where: { id: raceId, deletedAt: null }, select: { id: true } });
    if (!race) throw notFound('race_not_found', 'Race not found');
    assertClaimFree('RaceExtra', input, await raceAllowed(tx, raceId));
    const row = await tx.raceExtra.create({
      data: { raceId, kind: input.kind, name: input.name as Prisma.InputJsonValue, description: input.description as Prisma.InputJsonValue, pricingUnit: input.pricingUnit, availableTo: input.availableTo },
    });
    await this.audit.record(tx, { actor, action: 'catalogue.race_extra.created', entityType: 'RaceExtra', entityId: row.id, after: view(entryView(row)), context });
    return row;
  }

  async update(actor: Actor, raceId: string, id: string, input: z.infer<typeof updateRaceExtraSchema>) {
    const { version, archived, ...fields } = input;
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await this.lockEntry(tx, id, 'update');
      if (!before || before.raceId !== raceId) throw notFound('race_extra_not_found', 'Extra not found in this race');
      if (before.version !== version) throw versionConflict();
      const changes = changedEntryFields(before, fields);
      let after = await this.changeIn(tx, actor, before, changes);
      if (archived !== undefined && archived !== (before.archivedAt !== null)) {
        after = await tx.raceExtra.update({
          where: { id },
          data: archived ? { archivedAt: new Date(), archivedById: actor.id, version: { increment: Object.keys(changes).length > 0 ? 0 : 1 } } : { archivedAt: null, archivedById: null, version: { increment: Object.keys(changes).length > 0 ? 0 : 1 } },
        });
        const offers = await tx.extra.findMany({ where: { raceExtraId: id, deletedAt: null, package: { deletedAt: null } }, select: { id: true, packageId: true } });
        await this.audit.record(tx, {
          actor, action: archived ? 'catalogue.race_extra.archived' : 'catalogue.race_extra.restored', entityType: 'RaceExtra', entityId: id,
          before: view({ archivedAt: before.archivedAt }), after: view({ archivedAt: after.archivedAt }), context: { liveOfferCount: offers.length },
        });
      }
      return after;
    });
    return view(entryView(row));
  }

  /** Locks an entry (FOR SHARE to offer it, FOR UPDATE to change it) and reads it after the lock. */
  async lockEntry(tx: Tx, id: string, mode: 'share' | 'update'): Promise<RaceExtraRow | null> {
    if (mode === 'share') await tx.$queryRaw`SELECT 1 FROM race_extras WHERE id = ${id}::uuid FOR SHARE`;
    else await tx.$queryRaw`SELECT 1 FROM race_extras WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.raceExtra.findUnique({ where: { id } });
  }

  /**
   * Applies changes to an entry locked FOR UPDATE: price-meaning guards across every offer, the update (the database
   * copies it onto every offer and bumps their versions), the audit entry, and the open gates again for every package
   * on sale. Nothing changed = nothing written.
   */
  async changeIn(tx: Tx, actor: Actor, before: RaceExtraRow, changes: EntryChanges): Promise<RaceExtraRow> {
    if (Object.keys(changes).length === 0) return before;
    assertClaimFree('RaceExtra', changes, await raceAllowed(tx, before.raceId));
    const pricingUnitChanged = changes.pricingUnit !== undefined && changes.pricingUnit !== before.pricingUnit;
    const audienceChanged = changes.availableTo !== undefined && changes.availableTo !== before.availableTo;
    const offers = await tx.extra.findMany({
      where: { raceExtraId: before.id },
      select: { id: true, packageId: true, mandatory: true, deletedAt: true, package: { select: { id: true, editionId: true, currency: true, saleStatus: true, deletedAt: true } } },
      orderBy: [{ packageId: 'asc' }, { id: 'asc' }],
    });
    const priceMeaningChanged = pricingUnitChanged || audienceChanged;
    if (priceMeaningChanged) {
      // Same lock as a change to a package's options, in id order so two such changes never deadlock.
      for (const packageId of [...new Set(offers.map((o) => o.packageId))]) await lockPackage(tx, packageId, 'share');
      const fail = async (target: Parameters<CatalogueChangeGuards['firstFailure']>[1]) => {
        const failed = await this.changeGuards.firstFailure(tx, target);
        if (failed) throw conflict(failed.code, failed.message);
      };
      for (const o of offers) {
        const onSale = o.package.deletedAt === null && LIVE_SALE_STATUSES.includes(o.package.saleStatus as SaleStatus);
        await fail({ kind: 'extra_terms', extraId: o.id, packageId: o.packageId, pricingUnitChanged, termsChanged: audienceChanged, onSale });
      }
      await fail({ kind: 'race_extra_terms', raceExtraId: before.id, pricingUnitChanged, audienceChanged, anyMandatory: offers.some((o) => o.mandatory) });
    }
    const res = await tx.raceExtra.updateMany({ where: { id: before.id, version: before.version }, data: { ...(changes as Prisma.RaceExtraUpdateManyMutationInput), version: { increment: 1 } } });
    if (res.count !== 1) throw versionConflict();
    const after = await tx.raceExtra.findUniqueOrThrow({ where: { id: before.id } });
    const pick = (r: RaceExtraRow) => Object.fromEntries(Object.keys(changes).map((k) => [k, r[k as keyof RaceExtraRow]]));
    const reached = offers.filter((o) => o.deletedAt === null && o.package.deletedAt === null);
    await this.audit.record(tx, { actor, action: 'catalogue.race_extra.updated', entityType: 'RaceExtra', entityId: before.id, before: view(pick(before)), after: view(pick(after)), context: { offerCount: reached.length } });
    // One entry per live offer reached, so each package's history shows the change (plan review, recommendation).
    for (const o of reached) {
      await this.audit.record(tx, { actor, action: 'catalogue.extra.entry_changed', entityType: 'Extra', entityId: o.id, before: view(pick(before)), after: view(pick(after)), context: { raceExtra: before.id, package: o.packageId } });
    }
    if (priceMeaningChanged) {
      const onSale = new Map(offers.filter((o) => o.deletedAt === null && o.package.deletedAt === null && LIVE_SALE_STATUSES.includes(o.package.saleStatus as SaleStatus)).map((o) => [o.package.id, o.package]));
      for (const p of onSale.values()) {
        const failed = await this.gates.firstFailure(tx, { id: p.id, editionId: p.editionId, currency: p.currency });
        if (failed) throw conflict(failed.code, failed.message);
      }
    }
    return after;
  }
}

const entryView = (r: RaceExtraRow) => ({
  id: r.id, raceId: r.raceId, kind: r.kind, name: r.name, description: r.description, pricingUnit: r.pricingUnit, availableTo: r.availableTo,
  archived: r.archivedAt !== null, archivedAt: r.archivedAt, version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt,
});
