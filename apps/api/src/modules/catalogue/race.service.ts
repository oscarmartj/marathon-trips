import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type {
  adminRaceQuerySchema, createEditionSchema, createRaceSchema, distanceSchema, setClaimSchema, updateDistanceSchema, updateEditionSchema, updateRaceSchema,
} from '@mt/shared';
import { monthOfIsoDate, raceGeoProblem } from '@mt/shared/geo';
import type { ClaimKind, EditionStatus, RaceStatus } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor, AuditContext } from '../../platform/audit/audit.service';
import { CustomFieldsService } from '../../platform/common/custom-fields/custom-fields.service';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { claimsReport } from './claims-report';
import { PrismaService } from '../../platform/database/prisma.service';
import { runTransaction } from '../../platform/database/transaction';
import { OutboxService } from '../../platform/events/outbox.service';
import { conflict, notFound, unprocessable } from '../../platform/http/api-error';
import { CatalogueChangeGuards, EditionStatusHooks } from './open-gates';
import { RaceMediaService } from './race-media.service';
import { NO_CLAIMS, assertClaimFree, claimTextRefused, claimsIn, type ClaimModel } from '../../platform/claims';
import { raceAllowed } from './claims';
import { compactFeatured, lockFeatured } from './featured.service';
import { EDITION_TRANSITIONS, RACE_TRANSITIONS, canMove } from './transitions';
import { Tx, assertVersion, defined, fromDate, orConflict, orInUse, toDate, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };
const MAX_LISTED_TEXTS = 40;

/** A change of an edition's status may wait for the sales in progress (each at most 15 s, REQUEST_TX_OPTIONS in bookings). */
const EDITION_STATUS_TX = { isolationLevel: 'ReadCommitted' as const, timeout: 20_000, maxWait: 5_000 };

/** The country and time zone of a race must be a known pair (task 14.2); a 422 with the reason as its code. */
export function assertRaceGeo(countryCode: string, timeZone: string): void {
  const problem = raceGeoProblem(countryCode, timeZone);
  if (problem === 'country_code_unknown') throw unprocessable(problem, 'This country code is not one we can use');
  if (problem === 'time_zone_unknown') throw unprocessable(problem, 'This is not a known IANA time zone');
  if (problem === 'time_zone_country_mismatch') throw unprocessable(problem, 'This time zone does not belong to the chosen country');
}

/** The custom values of a patch that differ from the stored ones: only those are checked for claim words. */
export function changedValues(patch: Record<string, unknown> | undefined, stored: unknown): Record<string, unknown> | undefined {
  const before = (stored ?? {}) as Record<string, unknown>;
  return patch && Object.fromEntries(Object.entries(patch).filter(([k, v]) => !isDeepStrictEqual(before[k], v)));
}

/** Races, their distances and claims, and their editions (plan 5.2). */
@Injectable()
export class RaceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(CatalogueChangeGuards) private readonly changeGuards: CatalogueChangeGuards,
    @Inject(CustomFieldsService) private readonly customFields: CustomFieldsService,
    @Inject(RaceMediaService) private readonly media: RaceMediaService,
    @Inject(EditionStatusHooks) private readonly editionHooks: EditionStatusHooks,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  // ---- Races ----

  async list(q: z.infer<typeof adminRaceQuerySchema>) {
    const cf = await this.customFields.filterWhere('Race', q.cf);
    const where: Prisma.RaceWhereInput = {
      deletedAt: null,
      ...(cf.length ? { AND: cf as Prisma.RaceWhereInput[] } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ slug: { contains: q.q, mode: 'insensitive' } }, { city: { contains: q.q, mode: 'insensitive' } }, { name: { path: ['en-AU'], string_contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.race.count({ where }),
      this.prisma.race.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { _count: { select: { editions: true } } } }),
    ]);
    return view({ items: rows.map(({ _count, ...r }) => ({ ...r, editionCount: _count.editions })), page: q.page, pageSize: q.pageSize, total });
  }

  async get(id: string) {
    const race = await this.prisma.race.findFirst({
      where: { id, deletedAt: null },
      include: { distances: { orderBy: { distanceMetres: 'desc' } }, claims: { orderBy: { kind: 'asc' } }, editions: { orderBy: { year: 'desc' } } },
    });
    if (!race) throw notFound('race_not_found', 'Race not found');
    return view(race);
  }

  async create(actor: Actor, input: z.infer<typeof createRaceSchema>) {
    const row = await orConflict('race_slug_taken', 'A race with this slug already exists', () => this.prisma.$transaction((tx) => this.createIn(tx, actor, input)));
    return this.get(row.id);
  }

  /** Creates a draft race in the caller's transaction (also used by the CSV import). `isDemo` is never taken from input. */
  async createIn(tx: Tx, actor: Actor, input: z.infer<typeof createRaceSchema>, context?: AuditContext) {
    const { reason, customFields, firstEdition, ...data } = input;
    // Task 22.5: a new race has no claim switched on yet.
    assertClaimFree('Race', { ...data, customFields }, NO_CLAIMS);
    assertRaceGeo(data.countryCode, data.timeZone);
    const edition = firstEdition ? this.firstEditionInput(firstEdition) : null;
    const customValues = await this.customFields.forWrite(tx, 'Race', customFields, null, true);
    // The month of the first date wins over any month sent with it, so the two can never disagree.
    const typicalMonth = edition?.startDate ? monthOfIsoDate(edition.startDate) : data.typicalMonth;
    const created = await tx.race.create({ data: { ...data, typicalMonth, customFields: customValues, isDemo: false } });
    await this.audit.record(tx, { actor, action: 'catalogue.race.created', entityType: 'Race', entityId: created.id, reason, after: view(created), context });
    if (edition) await this.createEditionIn(tx, actor, created.id, edition, context);
    return created;
  }

  async update(actor: Actor, id: string, input: z.infer<typeof updateRaceSchema>) {
    const { version, reason, customFields, ...rest } = input;
    const patch = defined(rest);
    await orConflict('race_slug_taken', 'A race with this slug already exists', () =>
      this.prisma.$transaction(async (tx) => {
        const before = await tx.race.findFirst({ where: { id, deletedAt: null } });
        assertVersion(before, version, 'Race not found');
        // Only a changed pair is checked, so a race saved before this rule can still be edited.
        const country = rest.countryCode ?? before.countryCode;
        const zone = rest.timeZone ?? before.timeZone;
        if (country !== before.countryCode || zone !== before.timeZone) assertRaceGeo(country, zone);
        const customValues = await this.customFields.forWrite(tx, 'Race', customFields, before.customFields, false);
        assertClaimFree('Race', { ...patch, customFields: changedValues(customFields, before.customFields) }, await raceAllowed(tx, id), { previous: before });
        const res = await tx.race.updateMany({ where: { id, version }, data: { ...patch, ...(customValues ? { customFields: customValues } : {}), version: { increment: 1 } } });
        if (res.count !== 1) throw versionConflict();
        const after = await tx.race.findUniqueOrThrow({ where: { id } });
        await this.audit.record(tx, { actor, action: 'catalogue.race.updated', entityType: 'Race', entityId: id, reason, before: view(before), after: view(after) });
      }),
    );
    return this.get(id);
  }

  /** draft/published/archived by the table in transitions.ts; demo races never get to `published` (plan 6.1). */
  async setStatus(actor: Actor, id: string, input: { status: RaceStatus; version: number; reason?: string }) {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.race.findFirst({ where: { id, deletedAt: null } });
      assertVersion(before, input.version, 'Race not found');
      if (!canMove(RACE_TRANSITIONS, before.status as RaceStatus, input.status)) throw conflict('transition_not_allowed', 'This status change is not allowed');
      if (input.status === 'published' && before.isDemo) throw conflict('demo_cannot_be_published', 'Demo data cannot be published');
      if (input.status === 'published' && (await tx.raceEdition.count({ where: { raceId: id, startDate: { not: null } } })) === 0) {
        throw conflict('race_needs_date', 'Add an edition with a start date before publishing this race');
      }
      // A race that leaves `published` leaves the home page's featured list with it, and the list closes up (task 15.1).
      const wasFeatured = (before as { featuredRank?: number | null }).featuredRank != null;
      const leaving = wasFeatured && input.status !== 'published';
      if (leaving) await lockFeatured(tx);
      if (input.status === 'published') {
        const distances = await tx.raceDistance.findMany({ where: { raceId: id } });
        await this.assertPublishable(tx, id, [['Race', before], ...distances.map((d) => ['RaceDistance', d] as const)]);
      }
      const res = await tx.race.updateMany({
        where: { id, version: input.version, status: before.status },
        data: { status: input.status, version: { increment: 1 }, ...(leaving ? { featuredRank: null } : {}), ...(input.status === 'published' ? { publishedAt: new Date() } : {}) },
      });
      if (res.count !== 1) throw versionConflict();
      if (leaving) await compactFeatured(tx);
      const after = await tx.race.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, {
        actor, action: 'catalogue.race.status_changed', entityType: 'Race', entityId: id, reason: input.reason,
        before: { status: before.status, ...(leaving ? { featuredRank: (before as { featuredRank?: number | null }).featuredRank } : {}) }, after: { status: after.status, ...(leaving ? { featuredRank: null } : {}) },
      });
      if (input.status === 'published') {
        await this.outbox.publish(tx, { type: 'catalogue.race.published', aggregateType: 'Race', aggregateId: id, aggregateVersion: after.version, actorType: actor.type, actorId: actor.id });
      }
    });
    return this.get(id);
  }

  /** Soft delete; only a draft race with no editions. The slug stays reserved until restore (0.5). */
  async remove(actor: Actor, id: string, reason?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const race = await tx.race.findFirst({ where: { id, deletedAt: null }, include: { _count: { select: { editions: true } } } });
      if (!race) throw notFound('race_not_found', 'Race not found');
      if (race.status !== 'draft') throw conflict('race_not_draft', 'Only a draft race can be deleted');
      if (race._count.editions > 0) throw conflict('race_has_editions', 'Delete or move the editions first');
      const res = await tx.race.updateMany({ where: { id, status: 'draft', deletedAt: null }, data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: 'catalogue.race.deleted', entityType: 'Race', entityId: id, reason, before: { deletedAt: null }, after: { deletedAt: new Date() } });
      // Task 15.2a: the race is hidden, so its images stop being reachable at /media (queued for now, deleted below).
      await this.media.onRaceDeleted(tx, id);
    });
    await this.media.purgeNow();
  }

  /** Task 22.5: every text of what is about to be published, against the race's claims as they are now. */
  private async assertPublishable(tx: Tx, raceId: string, rows: ReadonlyArray<readonly [ClaimModel, object]>): Promise<void> {
    const allowed = await raceAllowed(tx, raceId);
    for (const [model, row] of rows) {
      const [hit] = claimsIn(model, row as Record<string, unknown>, allowed);
      if (hit) throw claimTextRefused(hit.field, hit.word);
    }
  }

  private async liveRace(tx: Tx, id: string) {
    const race = await tx.race.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!race) throw notFound('race_not_found', 'Race not found');
    return race;
  }

  // ---- Distances ----

  async addDistance(actor: Actor, raceId: string, input: z.infer<typeof distanceSchema>) {
    return view(
      await this.prisma.$transaction(async (tx) => {
        await this.liveRace(tx, raceId);
        assertClaimFree('RaceDistance', input, await raceAllowed(tx, raceId));
        const row = await tx.raceDistance.create({ data: { ...input, raceId } });
        await this.audit.record(tx, { actor, action: 'catalogue.distance.created', entityType: 'RaceDistance', entityId: row.id, after: view(row) });
        return row;
      }),
    );
  }

  async updateDistance(actor: Actor, id: string, input: z.infer<typeof updateDistanceSchema>) {
    return view(
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.raceDistance.findFirst({ where: { id, race: { deletedAt: null } } });
        if (!before) throw notFound('distance_not_found', 'Distance not found');
        assertClaimFree('RaceDistance', defined(input), await raceAllowed(tx, before.raceId), { previous: before });
        const after = await tx.raceDistance.update({ where: { id }, data: defined(input) });
        await this.audit.record(tx, { actor, action: 'catalogue.distance.updated', entityType: 'RaceDistance', entityId: id, before: view(before), after: view(after) });
        return after;
      }),
    );
  }

  async removeDistance(actor: Actor, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.raceDistance.findFirst({ where: { id, race: { deletedAt: null } }, include: { _count: { select: { entryOptions: true } } } });
      if (!before) throw notFound('distance_not_found', 'Distance not found');
      if (before._count.entryOptions > 0) throw conflict('distance_in_use', 'A package uses this distance for its race entries');
      const guard = await this.changeGuards.firstFailure(tx, { kind: 'distance', raceDistanceId: id });
      if (guard) throw conflict(guard.code, guard.message);
      const { _count, ...row } = before;
      await orInUse('distance_in_use', 'Something still uses this distance', () => tx.raceDistance.delete({ where: { id } }));
      await this.audit.record(tx, { actor, action: 'catalogue.distance.deleted', entityType: 'RaceDistance', entityId: id, before: view(row) });
    });
  }

  // ---- Claims ----

  /**
   * The only source of any badge on the website (plan 5.2). Turning one on needs a written evidence note; the change is
   * audited with the previous and the new value. `guaranteed_entry` also needs confirmed stock to show (see public reads).
   */
  async setClaim(actor: Actor, raceId: string, kind: ClaimKind, input: z.infer<typeof setClaimSchema>) {
    if (input.enabled && input.evidenceNote.length === 0) throw unprocessable('evidence_required', 'Write down the evidence before turning a claim on');
    return view(
      await this.prisma.$transaction(async (tx) => {
        await this.liveRace(tx, raceId);
        const before = await tx.raceClaim.findUnique({ where: { raceId_kind: { raceId, kind } } });
        const data = {
          enabled: input.enabled,
          evidenceNote: input.evidenceNote,
          enabledAt: input.enabled ? (before?.enabled ? before.enabledAt : new Date()) : null,
          enabledById: input.enabled ? (before?.enabled ? before.enabledById : actor.id) : null,
        };
        const after = before
          ? await tx.raceClaim.update({ where: { id: before.id }, data })
          : await tx.raceClaim.create({ data: { raceId, kind, ...data } });
        if (before?.enabled && !input.enabled) await this.openClaimTextsTask(tx, raceId, kind);
        await this.audit.record(tx, {
          actor, action: 'catalogue.claim.changed', entityType: 'RaceClaim', entityId: after.id, reason: input.reason,
          before: before ? view({ kind, enabled: before.enabled, evidenceNote: before.evidenceNote }) : null,
          after: view({ kind, enabled: after.enabled, evidenceNote: after.evidenceNote }),
        });
        return after;
      }),
    );
  }

  /**
   * Task 22.5: a claim switched off can leave texts that relied on it. The public answers leave them out at once; this task
   * tells staff which to correct. Nothing is unpublished or changed.
   */
  private async openClaimTextsTask(tx: Tx, raceId: string, kind: ClaimKind): Promise<void> {
    const rows = await claimsReport(tx, { raceId });
    if (rows.length === 0) return;
    const race = await tx.race.findUniqueOrThrow({ where: { id: raceId }, select: { slug: true } });
    const listed = rows.slice(0, MAX_LISTED_TEXTS).map((r) => `${r.field} (${r.id}): "${r.word}"`);
    if (rows.length > MAX_LISTED_TEXTS) listed.push(`and ${rows.length - MAX_LISTED_TEXTS} more: run claims:report`);
    await this.tasks.createSystemIn(tx, {
      title: `Claim switched off: correct the texts of race ${race.slug}`,
      description: `These texts use a claim word that is no longer switched on. The website leaves them out until they are corrected.\n${listed.join('\n')}`,
      entityType: 'Race', entityId: raceId, sourceRef: `catalogue:claim_off:${raceId}:${kind}`,
    });
  }

  // ---- Editions ----

  private checkEditionDates(start: string | null, end: string | null, dateStatus: string): void {
    if (start && end && end < start) throw unprocessable('edition_dates_invalid', 'The end date is before the start date');
    if (dateStatus === 'confirmed' && !start) throw unprocessable('edition_confirmed_needs_date', 'A confirmed date needs a start date');
  }

  async createEdition(actor: Actor, raceId: string, input: z.infer<typeof createEditionSchema>) {
    const row = await orConflict('edition_year_taken', 'This race already has an edition for that year', () =>
      this.prisma.$transaction(async (tx) => {
        await this.liveRace(tx, raceId);
        return this.createEditionIn(tx, actor, raceId, input);
      }),
    );
    return view(row);
  }

  /** An edition in the caller's transaction: the checks and the audit entry of `createEdition`, shared with race creation. */
  private async createEditionIn(tx: Tx, actor: Actor, raceId: string, input: z.infer<typeof createEditionSchema>, context?: AuditContext) {
    const { reason, startDate, endDate, ...rest } = input;
    this.checkEditionDates(startDate, endDate, rest.dateStatus);
    assertClaimFree('RaceEdition', rest, await raceAllowed(tx, raceId));
    const created = await tx.raceEdition.create({ data: { ...rest, raceId, startDate: startDate ? toDate(startDate) : null, endDate: endDate ? toDate(endDate) : null } });
    await this.audit.record(tx, { actor, action: 'catalogue.edition.created', entityType: 'RaceEdition', entityId: created.id, reason, after: view(created), context });
    return created;
  }

  /** The edition input for a race created with a date: the year comes from the date text, the end defaults to the start. */
  private firstEditionInput(first: NonNullable<z.infer<typeof createRaceSchema>['firstEdition']>): z.infer<typeof createEditionSchema> {
    const year = Number(first.startDate.slice(0, 4));
    if (year < 2000 || year > 2200) throw unprocessable('edition_year_out_of_range', 'The race date must be between the years 2000 and 2200');
    return { year, startDate: first.startDate, endDate: first.endDate ?? first.startDate, dateStatus: first.dateStatus, notes: {} };
  }

  async getEdition(id: string) {
    const e = await this.prisma.raceEdition.findFirst({
      where: { id, race: { deletedAt: null } },
      include: { packages: { where: { deletedAt: null }, orderBy: { slug: 'asc' } }, pools: { orderBy: { createdAt: 'asc' } } },
    });
    if (!e) throw notFound('edition_not_found', 'Edition not found');
    return view(e);
  }

  async updateEdition(actor: Actor, id: string, input: z.infer<typeof updateEditionSchema>) {
    const { version, reason, startDate, endDate, ...rest } = input;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.raceEdition.findFirst({ where: { id, race: { deletedAt: null } } });
      assertVersion(before, version, 'Edition not found');
      const nextStart = startDate === undefined ? fromDate(before.startDate) : startDate;
      const nextEnd = endDate === undefined ? fromDate(before.endDate) : endDate;
      this.checkEditionDates(nextStart, nextEnd, rest.dateStatus ?? before.dateStatus);
      assertClaimFree('RaceEdition', defined(rest), await raceAllowed(tx, before.raceId), { previous: before });
      const res = await tx.raceEdition.updateMany({
        where: { id, version },
        data: {
          ...defined(rest),
          ...(startDate === undefined ? {} : { startDate: startDate ? toDate(startDate) : null }),
          ...(endDate === undefined ? {} : { endDate: endDate ? toDate(endDate) : null }),
          version: { increment: 1 },
        },
      });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.raceEdition.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.edition.updated', entityType: 'RaceEdition', entityId: id, reason, before: view(before), after: view(after) });
    });
    return this.getEdition(id);
  }

  /**
   * The edition's status by the table in transitions.ts. Task 21.4: a sale in progress holds the edition FOR SHARE
   * (sellability.ts), so this waits for it and the hooks see it; one that comes later finds the new status. The bookings
   * and the packages keep their own status: what a closed edition stops is selling.
   */
  async setEditionStatus(actor: Actor, id: string, input: { status: EditionStatus; version: number; reason?: string }) {
    await runTransaction(this.prisma, async (tx) => {
      const before = await tx.raceEdition.findFirst({ where: { id, race: { deletedAt: null } } });
      assertVersion(before, input.version, 'Edition not found');
      if (!canMove(EDITION_TRANSITIONS, before.status as EditionStatus, input.status)) throw conflict('transition_not_allowed', 'This status change is not allowed');
      if (input.status === 'announced' || input.status === 'active') await this.assertPublishable(tx, before.raceId, [['RaceEdition', before]]);
      // It stays called off while it is a draft again: only announcing it brings its sales and payments back (sellability.ts).
      const calledOff = input.status === 'cancelled' ? { cancelledAt: new Date() } : input.status === 'draft' ? {} : { cancelledAt: null };
      const res = await tx.raceEdition.updateMany({ where: { id, version: input.version, status: before.status }, data: { status: input.status, ...calledOff, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: 'catalogue.edition.status_changed', entityType: 'RaceEdition', entityId: id, reason: input.reason, before: { status: before.status }, after: { status: input.status } });
      await this.editionHooks.run(tx, { editionId: id, from: before.status as EditionStatus, to: input.status });
    }, EDITION_STATUS_TX);
    return this.getEdition(id);
  }

  /** Hard delete of an empty draft edition (no packages, not even deleted ones, and no stock pools). */
  async removeEdition(actor: Actor, id: string, reason?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const e = await tx.raceEdition.findFirst({ where: { id, race: { deletedAt: null } }, include: { _count: { select: { packages: true, pools: true } } } });
      if (!e) throw notFound('edition_not_found', 'Edition not found');
      if (e.status !== 'draft') throw conflict('edition_not_draft', 'Only a draft edition can be deleted');
      if (e._count.packages > 0 || e._count.pools > 0) throw conflict('edition_not_empty', 'Remove the packages and stock pools first');
      const { _count, ...row } = e;
      await tx.raceEdition.delete({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.edition.deleted', entityType: 'RaceEdition', entityId: id, reason, before: view(row) });
    });
  }
}
