import { TasksService } from '../../platform/common/tasks/tasks.service';
import { noteGuaranteeLost } from './claim-task';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type {
  PackageReadinessView, SaleStatus, addPackageExtraSchema, addPackageHotelSchema, createHotelSchema, createPackageSchema, depositSchema, duplicatePackageSchema, entryOptionSchema, roomOptionSchema,
  SetInstantBooking, setParticipationSchema, updateExtraSchema, updateHotelSchema, updatePackageSchema, updateRoomOptionSchema,
} from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import { AccessService } from '../../platform/access/access.service';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor, AuditContext } from '../../platform/audit/audit.service';
import { CustomFieldsService } from '../../platform/common/custom-fields/custom-fields.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { runTransaction } from '../../platform/database/transaction';
import { OutboxService } from '../../platform/events/outbox.service';
import { conflict, forbidden, notFound, unprocessable } from '../../platform/http/api-error';
import { NO_CLAIMS, assertClaimFree, claimTextRefused, claimsIn, type ClaimModel } from '../../platform/claims';
import { packageAllowed, raceAllowed } from './claims';
import { changedValues } from './race.service';
import { CatalogueChangeGuards, PackageCopyHooks, PackageOpenGates } from './open-gates';
import type { PackageDateField } from './open-gates';
import { RaceExtrasService, changedEntryFields } from './race-extras.service';
import { PackageReadiness } from './readiness';
import { EDITION_CLOSED, assertEditionTakesSales } from './sellability';
import { LIVE_SALE_STATUSES, SALE_TRANSITIONS, canMove } from './transitions';
import { Tx, assertVersion, defined, fromDate, lockPackage, orConflict, orInUse, toDate, versionConflict, view } from './support';

const COPY_SUFFIX = ' (copy)';
const DATE_FIELDS: readonly PackageDateField[] = ['checkInDate', 'checkOutDate', 'balanceDueDate'];
export type PackageDatesInput = Record<PackageDateField, string>;

type Actor = AuditActor & { id: string };
/** Readiness items about stock, which a live package may lack once it sells out (task 16.3). */
const STOCK_CODES = new Set(['entry_stock_empty', 'room_stock_empty']);
type Deposit = z.infer<typeof depositSchema>;

const depositColumns = (d: Deposit | null | undefined) =>
  d == null
    ? { depositMode: null, depositAmountMinor: null, depositBps: null }
    : d.mode === 'percent'
      ? { depositMode: d.mode, depositAmountMinor: null, depositBps: d.bps }
      : { depositMode: d.mode, depositAmountMinor: BigInt(d.amountMinor), depositBps: null };

/** The shape the API shows for a package's deposit (amount as a string of digits). */
export const depositView = (p: { depositMode: string | null; depositAmountMinor: bigint | null; depositBps: number | null }) =>
  p.depositMode === null ? null : p.depositMode === 'percent' ? { mode: 'percent', bps: p.depositBps } : { mode: p.depositMode, amountMinor: String(p.depositAmountMinor) };

const packageInclude = {
  edition: { select: { id: true, year: true, raceId: true, race: { select: { id: true, slug: true, isDemo: true, status: true } } } },
  participationOptions: { orderBy: { type: 'asc' } },
  entryOptions: { include: { raceDistance: true, entryPool: true }, orderBy: { createdAt: 'asc' } },
  hotels: { include: { hotel: true, rooms: { include: { roomPool: true }, orderBy: { createdAt: 'asc' } } }, orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }] },
  extras: { where: { deletedAt: null }, include: { pool: true, raceExtra: { select: { archivedAt: true } } }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.PackageInclude;

/** Packages and what hangs off them: participation, entries, hotels, rooms and extras (plan 5.2), plus hotels themselves. */
@Injectable()
export class PackageService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(PackageOpenGates) private readonly gates: PackageOpenGates,
    @Inject(CatalogueChangeGuards) private readonly changeGuards: CatalogueChangeGuards,
    @Inject(PackageCopyHooks) private readonly copyHooks: PackageCopyHooks,
    @Inject(CustomFieldsService) private readonly customFields: CustomFieldsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(RaceExtrasService) private readonly raceExtras: RaceExtrasService,
    @Inject(PackageReadiness) private readonly readiness: PackageReadiness,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  // ---- Packages ----

  private checkDates(p: { checkInDate: string; checkOutDate: string; balanceDueDate: string; minTravellers: number; maxTravellers: number }): void {
    if (p.checkOutDate <= p.checkInDate) throw unprocessable('package_dates_invalid', 'Check-out must be after check-in');
    if (p.balanceDueDate > p.checkInDate) throw unprocessable('balance_due_after_check_in', 'The balance must be due on or before check-in');
    if (p.maxTravellers < p.minTravellers) throw unprocessable('travellers_range_invalid', 'The maximum travellers cannot be below the minimum');
  }

  async get(id: string) {
    const p = await this.prisma.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } }, include: packageInclude });
    if (!p) throw notFound('package_not_found', 'Package not found');
    const extras = p.extras.map(({ raceExtra, ...x }) => ({ ...x, catalogueArchived: raceExtra.archivedAt !== null }));
    return view({ ...p, extras, deposit: depositView(p) });
  }

  async create(actor: Actor, editionId: string, input: z.infer<typeof createPackageSchema>) {
    const row = await orConflict('package_slug_taken', 'This edition already has a package with that slug', () => this.prisma.$transaction((tx) => this.createIn(tx, actor, editionId, input)));
    return this.get(row.id);
  }

  /** Creates a draft package in the caller's transaction (also used by the CSV import). */
  async createIn(tx: Tx, actor: Actor, editionId: string, input: z.infer<typeof createPackageSchema>, context?: AuditContext) {
    const { reason, deposit, customFields, ...rest } = input;
    this.checkDates(rest);
    const edition = await tx.raceEdition.findFirst({ where: { id: editionId, race: { deletedAt: null } }, select: { id: true, raceId: true } });
    if (!edition) throw notFound('edition_not_found', 'Edition not found');
    // Task 22.5: a new package has no confirmed entries yet, so only the race's claims can apply.
    assertClaimFree('Package', { ...rest, customFields }, await raceAllowed(tx, edition.raceId));
    const customValues = await this.customFields.forWrite(tx, 'Package', customFields, null, true);
    const created = await tx.package.create({
      data: { ...rest, customFields: customValues, editionId, checkInDate: toDate(rest.checkInDate), checkOutDate: toDate(rest.checkOutDate), balanceDueDate: toDate(rest.balanceDueDate), saleStatus: 'draft', ...depositColumns(deposit) },
    });
    await this.audit.record(tx, { actor, action: 'catalogue.package.created', entityType: 'Package', entityId: created.id, reason, after: view(created), context });
    return created;
  }

  async update(actor: Actor, id: string, input: z.infer<typeof updatePackageSchema>) {
    const { version, reason, deposit, customFields, ...rest } = input;
    await orConflict('package_slug_taken', 'This edition already has a package with that slug', () =>
      this.prisma.$transaction(async (tx) => {
        // Task 22.1: FOR UPDATE, not shared: a sale holds the package shared until it commits, so its booking is counted
        // below, or it waits and is sold with the new dates.
        await lockPackage(tx, id, 'update');
        const before = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } } });
        assertVersion(before, version, 'Package not found');
        this.checkDates({
          checkInDate: rest.checkInDate ?? fromDate(before.checkInDate)!,
          checkOutDate: rest.checkOutDate ?? fromDate(before.checkOutDate)!,
          balanceDueDate: rest.balanceDueDate ?? fromDate(before.balanceDueDate)!,
          minTravellers: rest.minTravellers ?? before.minTravellers,
          maxTravellers: rest.maxTravellers ?? before.maxTravellers,
        });
        // Task 22.1: its bookings copied these dates; moving them is a separate action (move-dates). The same date is no change.
        const moved = DATE_FIELDS.filter((k) => rest[k] !== undefined && rest[k] !== fromDate(before[k]));
        if (moved.length > 0) await this.refuseChange(tx, { kind: 'package_dates', packageId: id, fields: moved });
        if (deposit === null && LIVE_SALE_STATUSES.includes(before.saleStatus as SaleStatus)) throw conflict('open_package_needs_deposit', 'A package on sale needs its deposit');
        // Task 10.4 (plan 10.4, D3): instant booking confirms on the deposit, so it needs automatic confirmation on.
        if (before.instantBooking && (rest.autoConfirmOnDeposit === false || deposit === null)) throw conflict('instant_booking_needs_auto_confirm', 'Switch instant booking off first: it confirms bookings when the deposit is paid');
        const customValues = await this.customFields.forWrite(tx, 'Package', customFields, before.customFields, false);
        const data: Prisma.PackageUpdateManyMutationInput = {
          ...(customValues ? { customFields: customValues } : {}),
          ...defined({ ...rest, checkInDate: undefined, checkOutDate: undefined, balanceDueDate: undefined }),
          ...(rest.checkInDate ? { checkInDate: toDate(rest.checkInDate) } : {}),
          ...(rest.checkOutDate ? { checkOutDate: toDate(rest.checkOutDate) } : {}),
          ...(rest.balanceDueDate ? { balanceDueDate: toDate(rest.balanceDueDate) } : {}),
          ...(deposit === undefined ? {} : depositColumns(deposit)),
          version: { increment: 1 },
        };
        assertClaimFree('Package', { ...rest, customFields: changedValues(customFields, before.customFields) }, await packageAllowed(tx, id), { previous: before });
        const res = await tx.package.updateMany({ where: { id, version }, data });
        if (res.count !== 1) throw versionConflict();
        const after = await tx.package.findUniqueOrThrow({ where: { id } });
        await this.audit.record(tx, { actor, action: 'catalogue.package.updated', entityType: 'Package', entityId: id, reason, before: view(before), after: view(after) });
        // More extra nights, or other limits, can need prices the version in force lacks (code review, round 2).
        await this.recheckOnSale(tx, after);
      }),
    );
    return this.get(id);
  }

  /**
   * Task 22.1: the package's side of moving its dates together with its live bookings, in the caller's transaction, with
   * the package already locked FOR UPDATE. Bookings calls it (PackageMoveService) and moves its rows next; no route does.
   */
  async moveDatesIn(tx: Tx, actor: Actor, id: string, input: PackageDatesInput & { version: number; reason: string }): Promise<{ before: PackageDatesInput; changed: boolean }> {
    const { version, reason, ...dates } = input;
    const before = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } } });
    assertVersion(before, version, 'Package not found');
    this.checkDates({ ...dates, minTravellers: before.minTravellers, maxTravellers: before.maxTravellers });
    const old = { checkInDate: fromDate(before.checkInDate)!, checkOutDate: fromDate(before.checkOutDate)!, balanceDueDate: fromDate(before.balanceDueDate)! };
    // The package may already be there, and only its bookings behind: then there is nothing to write here.
    if (DATE_FIELDS.every((k) => old[k] === dates[k])) return { before: old, changed: false };
    const res = await tx.package.updateMany({
      where: { id, version }, data: { checkInDate: toDate(dates.checkInDate), checkOutDate: toDate(dates.checkOutDate), balanceDueDate: toDate(dates.balanceDueDate), version: { increment: 1 } },
    });
    if (res.count !== 1) throw versionConflict();
    const after = await tx.package.findUniqueOrThrow({ where: { id } });
    await this.audit.record(tx, { actor, action: 'catalogue.package.dates_moved', entityType: 'Package', entityId: id, reason, before: view(before), after: view(after) });
    await this.recheckOnSale(tx, after);
    return { before: old, changed: true };
  }

  /**
   * Sale status by the table in transitions.ts (plan 6.1), as a compare-and-set in one transaction with its audit entry
   * and its event. Demo packages never leave draft; `open` needs a deposit and every registered gate.
   */
  async setSaleStatus(actor: Actor, id: string, input: { status: SaleStatus; version: number; reason?: string }) {
    await this.prisma.$transaction(async (tx) => {
      // Locked first, so a concurrent change to the options (FOR SHARE) or a publish cannot slip past the gates (2.1, G1).
      await lockPackage(tx, id, 'update');
      const before = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } }, include: { edition: { select: { raceId: true, race: { select: { isDemo: true } } } } } });
      assertVersion(before, input.version, 'Package not found');
      const from = before.saleStatus as SaleStatus;
      if (!canMove(SALE_TRANSITIONS, from, input.status)) throw conflict('transition_not_allowed', 'This status change is not allowed');
      // Task 21.4: a package of a called-off or finished edition can only be closed (or go back to draft).
      if (input.status !== 'closed' && input.status !== 'draft') await assertEditionTakesSales(tx, before.editionId);
      if (input.status !== 'draft' && before.edition.race.isDemo) throw conflict('demo_cannot_be_published', 'Demo data cannot be published');
      if (input.status === 'open') {
        // Task 16.3: one rule for the checklist and for opening (readiness.ts), evaluated under the lock taken above.
        const r = await this.readiness.check(tx, id);
        if (!r) throw notFound('package_not_found', 'Package not found');
        const first = r.missing[0];
        if (first) throw conflict(first.code, first.message, { missing: r.missing.map((m) => m.code) });
      }
      // Task 22.5: putting it in front of customers checks every text it brings with it.
      if (input.status === 'open' || input.status === 'coming_soon' || (from === 'draft' && input.status !== 'closed')) await this.assertPublishable(tx, id);
      const res = await tx.package.updateMany({
        where: { id, version: input.version, saleStatus: from },
        data: { saleStatus: input.status, version: { increment: 1 }, ...(from === 'draft' ? { publishedAt: new Date() } : {}) },
      });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: 'catalogue.package.sale_status_changed', entityType: 'Package', entityId: id, reason: input.reason, before: { saleStatus: from }, after: { saleStatus: input.status } });
      await this.outbox.publish(tx, {
        type: 'catalogue.package.sale_status_changed', aggregateType: 'Package', aggregateId: id, aggregateVersion: input.version + 1,
        payload: { packageId: id, editionId: before.editionId, raceId: before.edition.raceId, fromStatus: from, toStatus: input.status },
        actorType: actor.type, actorId: actor.id,
      });
    });
    return this.get(id);
  }

  private async assertPublishable(tx: Tx, id: string): Promise<void> {
    const p = await tx.package.findUniqueOrThrow({
      where: { id },
      include: { hotels: { include: { hotel: true, rooms: true } }, extras: { where: { deletedAt: null } } },
    });
    const allowed = await packageAllowed(tx, id);
    const rows: Array<readonly [ClaimModel, object, ReadonlySet<string>]> = [
      ['Package', p, allowed],
      ...p.extras.map((x) => ['Extra', x, allowed] as const),
      ...p.hotels.flatMap((h) => [['Hotel', h.hotel, NO_CLAIMS] as const, ...h.rooms.map((r) => ['RoomOption', r, allowed] as const)]),
    ];
    for (const [model, row, claims] of rows) {
      const [hit] = claimsIn(model, row as Record<string, unknown>, claims);
      if (hit) throw claimTextRefused(hit.field, hit);
    }
  }

  /** Task 16.3: what the package lacks to open for booking (the same rule the move to `open` applies). */
  async getReadiness(id: string): Promise<PackageReadinessView> {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.readiness.check(tx, id);
      if (!r) throw notFound('package_not_found', 'Package not found');
      return { packageId: id, saleStatus: r.saleStatus, ready: r.ready, canOpenNow: r.ready && canMove(SALE_TRANSITIONS, r.saleStatus, 'open'), missing: r.missing, steps: r.steps };
    });
  }

  /** Task 10.4: the instant booking setting of a package, for the panel. */
  async getInstantBooking(id: string) {
    const p = await this.prisma.package.findFirst({ where: { id, deletedAt: null }, select: { instantBooking: true, instantBookingChangedAt: true, autoConfirmOnDeposit: true, depositMode: true, version: true } });
    if (!p) throw notFound('package_not_found', 'Package not found');
    return { enabled: p.instantBooking, changedAt: p.instantBookingChangedAt?.toISOString() ?? null, autoConfirmOnDeposit: p.autoConfirmOnDeposit, depositConfigured: p.depositMode !== null, version: p.version };
  }

  /**
   * Task 10.4 (plan docs/plans/10.4-instant-booking.md, section 10): an owner switches instant booking on or off for one
   * package. The route also needs the step-up permission; being an owner is checked here, so granting the permission to
   * another role is not enough. On needs a deposit and automatic confirmation on the deposit (also a CHECK).
   */
  async setInstantBooking(actor: Actor, id: string, input: SetInstantBooking) {
    if (actor.type !== 'staff' || !(await this.access.isOwner(this.prisma, actor.id))) throw forbidden('owner_only', 'Only an owner can do this');
    await this.prisma.$transaction(async (tx) => {
      await lockPackage(tx, id, 'update');
      const before = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } } });
      assertVersion(before, input.version, 'Package not found');
      if (input.enabled && before.depositMode === null) throw conflict('deposit_not_configured', 'Set the deposit before switching instant booking on');
      if (input.enabled && !before.autoConfirmOnDeposit) throw conflict('instant_booking_needs_auto_confirm', 'Instant booking needs automatic confirmation when the deposit is paid');
      if (before.instantBooking === input.enabled) return;
      const at = new Date();
      const res = await tx.package.updateMany({ where: { id, version: input.version }, data: { instantBooking: input.enabled, instantBookingChangedAt: at, instantBookingChangedById: actor.id, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: 'catalogue.package.instant_booking_changed', entityType: 'Package', entityId: id, reason: input.reason, before: { instantBooking: before.instantBooking }, after: { instantBooking: input.enabled } });
      await this.outbox.publish(tx, {
        type: 'catalogue.package.instant_booking_changed', aggregateType: 'Package', aggregateId: id, aggregateVersion: input.version + 1,
        payload: { packageId: id, editionId: before.editionId, enabled: input.enabled }, actorType: actor.type, actorId: actor.id,
      });
    });
    return this.getInstantBooking(id);
  }

  /** Soft delete of a draft package. */
  async remove(actor: Actor, id: string, reason?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const p = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } } });
      if (!p) throw notFound('package_not_found', 'Package not found');
      if (p.saleStatus !== 'draft') throw conflict('package_not_draft', 'Only a draft package can be deleted');
      const res = await tx.package.updateMany({ where: { id, saleStatus: 'draft', deletedAt: null }, data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: 'catalogue.package.deleted', entityType: 'Package', entityId: id, reason, before: { deletedAt: null }, after: { deletedAt: new Date() } });
    });
  }

  /**
   * Copies a package as a draft into its own edition or another edition of the same race (tasks 1.2 and 16.4).
   * The source is locked first, so the copy is of one whole package. Another edition gets its own stock pools, created empty
   * and unconfirmed (a supplier's confirmation is about one edition); the same edition keeps using the source's pools, so a copy
   * never invents capacity. A pool the source shared between lines is shared in the copy too. The price version (in force, else
   * the latest published, else the latest draft) is copied as a NEW DRAFT, never published. Bookings, quotes and the sale
   * status are never copied. All or nothing.
   */
  async duplicate(actor: Actor, sourceId: string, input: z.infer<typeof duplicatePackageSchema>, opts: { copyPrices?: boolean } = {}) {
    const { reason } = input;
    const copyPrices = opts.copyPrices ?? true;
    const created = await orConflict('package_slug_taken', 'The target edition already has a package with that slug', () =>
      // A deadlock or serialisation failure runs the copy again; when attempts run out the answer is 409 busy_try_again.
      runTransaction(this.prisma, async (tx) => {
        // Lock order is the one race-extras changes use: the catalogue entries the package offers (in id order), then the
        // package. The reverse order could deadlock with a change to an entry (review of 16.4, round 1).
        const offered = [...new Set((await tx.extra.findMany({ where: { packageId: sourceId, deletedAt: null }, select: { raceExtraId: true } })).map((x) => x.raceExtraId))].sort();
        for (const id of offered) await this.raceExtras.lockEntry(tx, id, 'share');
        await lockPackage(tx, sourceId, 'update');
        const src = await tx.package.findFirst({
          where: { id: sourceId, deletedAt: null, edition: { race: { deletedAt: null } } },
          include: {
            edition: { select: { raceId: true } },
            participationOptions: true,
            entryOptions: { include: { entryPool: true } },
            hotels: { include: { rooms: { include: { roomPool: true } } } },
            extras: { where: { deletedAt: null }, include: { pool: true } },
          },
        });
        if (!src) throw notFound('package_not_found', 'Package not found');
        // An offer added since the entries were locked would be locked out of order: ask for a retry instead.
        if (src.extras.some((x) => !offered.includes(x.raceExtraId))) throw versionConflict();
        const target = await tx.raceEdition.findFirst({ where: { id: input.targetEditionId ?? src.editionId, race: { deletedAt: null } }, select: { id: true, raceId: true } });
        if (!target) throw notFound('edition_not_found', 'Edition not found');
        if (target.raceId !== src.edition.raceId) throw unprocessable('duplicate_other_race', 'A package can only be copied to another edition of the same race');
        const sameEdition = target.id === src.editionId;
        const day = (d: Date) => d.toISOString().slice(0, 10);
        const dates = sameEdition
          ? { checkInDate: input.checkInDate ?? day(src.checkInDate), checkOutDate: input.checkOutDate ?? day(src.checkOutDate), balanceDueDate: input.balanceDueDate ?? day(src.balanceDueDate) }
          : { checkInDate: input.checkInDate, checkOutDate: input.checkOutDate, balanceDueDate: input.balanceDueDate };
        if (!dates.checkInDate || !dates.checkOutDate || !dates.balanceDueDate) throw unprocessable('duplicate_dates_required', 'Enter the dates for the other edition');
        this.checkDates({ checkInDate: dates.checkInDate, checkOutDate: dates.checkOutDate, balanceDueDate: dates.balanceDueDate, minTravellers: src.minTravellers, maxTravellers: src.maxTravellers });

        // Task 22.5: only the new words are checked here; publishing the copy checks the rest.
        assertClaimFree('Package', { name: input.name }, await raceAllowed(tx, src.edition.raceId));
        const name = input.name ?? Object.fromEntries(Object.entries(src.name as Record<string, string>).map(([k, v]) => [k, `${v.slice(0, 150 - COPY_SUFFIX.length)}${COPY_SUFFIX}`]));
        const slug = input.slug ?? (await this.freeCopySlug(tx, target.id, src.slug));

        const pools = new Map<string, string>();
        const poolFor = async (pool: { id: string; kind: 'entry' | 'room' | 'extra'; label: string; capacity: number; lowStockThreshold: number | null }): Promise<string> => {
          if (sameEdition) return pool.id;
          const known = pools.get(pool.id);
          if (known) return known;
          const row = await tx.inventoryPool.create({
            data: { editionId: target.id, kind: pool.kind, label: pool.label, capacity: pool.capacity, lowStockThreshold: pool.lowStockThreshold, confirmedBySupplier: false, confirmationNote: null },
          });
          pools.set(pool.id, row.id);
          await this.audit.record(tx, { actor, action: 'catalogue.inventory.created', entityType: 'InventoryPool', entityId: row.id, after: view(row), context: { copiedFromPackage: sourceId } });
          return row.id;
        };

        const pkg = await tx.package.create({
          data: {
            editionId: target.id, slug, name: name as Prisma.InputJsonValue, saleStatus: 'draft',
            checkInDate: toDate(dates.checkInDate), checkOutDate: toDate(dates.checkOutDate), balanceDueDate: toDate(dates.balanceDueDate),
            includes: src.includes as Prisma.InputJsonValue, excludes: src.excludes as Prisma.InputJsonValue,
            // Task 10.4: a copy never has instant booking; an owner switches it on for the new package if wanted.
            instantBooking: false, autoConfirmOnDeposit: src.autoConfirmOnDeposit,
            depositMode: src.depositMode, depositAmountMinor: src.depositAmountMinor, depositBps: src.depositBps,
            minTravellers: src.minTravellers, maxTravellers: src.maxTravellers, maxExtraNightsBefore: src.maxExtraNightsBefore, maxExtraNightsAfter: src.maxExtraNightsAfter,
            currency: src.currency, seo: src.seo as Prisma.InputJsonValue, customFields: src.customFields as Prisma.InputJsonValue,
          },
        });
        if (src.participationOptions.length > 0) {
          await tx.packageParticipationOption.createMany({ data: src.participationOptions.map((o) => ({ packageId: pkg.id, type: o.type, enabled: o.enabled })) });
        }
        for (const o of src.entryOptions) {
          await tx.packageEntryOption.create({ data: { packageId: pkg.id, raceDistanceId: o.raceDistanceId, entryPoolId: await poolFor(o.entryPool) } });
        }
        const roomIds = new Map<string, string>();
        for (const h of src.hotels) {
          const link = await tx.packageHotel.create({ data: { packageId: pkg.id, hotelId: h.hotelId, displayOrder: h.displayOrder } });
          for (const r of h.rooms) {
            const room = await tx.roomOption.create({
              data: { packageHotelId: link.id, roomType: r.roomType, name: r.name as Prisma.InputJsonValue, minOccupancy: r.minOccupancy, maxOccupancy: r.maxOccupancy, roomPoolId: await poolFor(r.roomPool) },
            });
            roomIds.set(r.id, room.id);
          }
        }
        // Task 16.1a: the copy offers the same catalogue entries, archived ones too (it is the same trip; archiving only
        // stops a new choice from the catalogue). Each entry is locked FOR SHARE before its fields are copied.
        const extraIds = new Map<string, string>();
        for (const x of [...src.extras].sort((a, b) => (a.raceExtraId < b.raceExtraId ? -1 : a.raceExtraId > b.raceExtraId ? 1 : 0))) {
          const entry = await this.raceExtras.lockEntry(tx, x.raceExtraId, 'share');
          if (!entry) throw notFound('race_extra_not_found', 'Extra not found in the catalogue');
          const extra = await tx.extra.create({
            data: {
              packageId: pkg.id, raceExtraId: entry.id, kind: entry.kind, name: entry.name as Prisma.InputJsonValue, description: entry.description as Prisma.InputJsonValue, pricingUnit: entry.pricingUnit, availableTo: entry.availableTo,
              mandatory: x.mandatory, maxPerBooking: x.maxPerBooking, poolId: x.pool ? await poolFor(x.pool) : null, schedule: x.schedule === null ? undefined : (x.schedule as Prisma.InputJsonValue),
            },
          });
          extraIds.set(x.id, extra.id);
        }
        // What other modules keep per package (pricing: the price version as a new draft).
        const copied = await this.copyHooks.run(tx, { actor, sourcePackageId: sourceId, newPackageId: pkg.id, currency: pkg.currency, roomIds, extraIds, reason, withPrices: copyPrices });
        await this.audit.record(tx, {
          actor, action: 'catalogue.package.duplicated', entityType: 'Package', entityId: pkg.id, reason, after: view(pkg),
          context: { sourcePackage: sourceId, sameEdition, ...copied },
        });
        return pkg;
      }),
    );
    return { ...(await this.get(created.id)), pricesCopied: copyPrices };
  }

  /** "<slug>-copy", then "-copy-2", "-copy-3"...: the first not yet used in the edition. A race for the same name is caught by the unique index (409). */
  private async freeCopySlug(tx: Tx, editionId: string, slug: string): Promise<string> {
    // Cut so "-copy-NN" fits in 80, and never leave a hyphen before the suffix ("a--copy").
    const base = slug.slice(0, 70).replace(/-+$/, '');
    const taken = new Set((await tx.package.findMany({ where: { editionId, slug: { startsWith: base } }, select: { slug: true } })).map((p) => p.slug));
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? `${base}-copy` : `${base}-copy-${n}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  /**
   * A package on sale must stay priceable (plan 2.1, G1): after a change to its options, the open gates run again in
   * the same transaction and a failure undoes the change with a 409.
   */
  private async recheckOnSale(tx: Tx, pkg: { id: string; editionId: string; currency: string; saleStatus: string }): Promise<void> {
    if (!LIVE_SALE_STATUSES.includes(pkg.saleStatus as SaleStatus)) return;
    // Task 16.3 (plan review, round 1): a package on sale also keeps what opening required (someone who can book it, its
    // entries, a room), by the same rule. Stock running out is not a setup error on a live package: that is sold out.
    const r = await this.readiness.check(tx, pkg.id);
    // Task 21.4: a closed edition is not a setup error of the package either; its words can still be corrected.
    const failed = r?.missing.find((m) => !STOCK_CODES.has(m.code) && m.code !== EDITION_CLOSED);
    if (failed) throw conflict(failed.code, failed.message);
  }

  private async refuseChange(tx: Tx, target: Parameters<CatalogueChangeGuards['firstFailure']>[1]): Promise<void> {
    const failed = await this.changeGuards.firstFailure(tx, target);
    if (failed) throw conflict(failed.code, failed.message, failed.details);
  }

  /** The package, locked FOR SHARE so its sale status cannot change until this change to its options commits. */
  private async livePackage(tx: Tx, id: string) {
    await lockPackage(tx, id, 'share');
    const p = await tx.package.findFirst({ where: { id, deletedAt: null, edition: { race: { deletedAt: null } } }, include: { edition: { select: { raceId: true, race: { select: { isDemo: true } } } } } });
    if (!p) throw notFound('package_not_found', 'Package not found');
    return p;
  }

  private async poolFor(tx: Tx, poolId: string, kind: 'entry' | 'room' | 'extra', editionId: string) {
    // FOR SHARE: a kind change or a delete of the pool (FOR UPDATE) waits until this change commits, so the kind checked here is the kind the reference ends up with.
    const [pool] = await tx.$queryRaw<Array<{ id: string; kind: string; editionId: string }>>`SELECT id::text, kind::text, "editionId"::text FROM inventory_pools WHERE id = ${poolId}::uuid FOR SHARE`;
    if (!pool) throw notFound('pool_not_found', 'Stock pool not found');
    if (pool.kind !== kind) throw unprocessable('pool_wrong_kind', `This needs a ${kind} stock pool`);
    if (pool.editionId !== editionId) throw unprocessable('pool_other_edition', 'The stock pool belongs to another edition');
    return pool;
  }

  // ---- Participation and entries ----

  async setParticipation(actor: Actor, packageId: string, input: z.infer<typeof setParticipationSchema>) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const existing = await tx.packageParticipationOption.findMany({ where: { packageId }, select: { type: true } });
      const before = existing.map((e) => e.type).sort();
      await tx.packageParticipationOption.deleteMany({ where: { packageId } });
      if (input.types.length > 0) await tx.packageParticipationOption.createMany({ data: input.types.map((type) => ({ packageId, type, enabled: true })) });
      await this.audit.record(tx, {
        actor, action: 'catalogue.package.participation_changed', entityType: 'Package', entityId: packageId,
        before: { participationTypes: before }, after: { participationTypes: [...input.types].sort() }, fieldClasses: { participationTypes: 'nopii' },
      });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  async addEntryOption(actor: Actor, packageId: string, input: z.infer<typeof entryOptionSchema>) {
    await orConflict('entry_option_exists', 'This package already has entries for that distance', () =>
      this.prisma.$transaction(async (tx) => {
        const pkg = await this.livePackage(tx, packageId);
        const distance = await tx.raceDistance.findUnique({ where: { id: input.raceDistanceId }, select: { raceId: true } });
        if (!distance) throw notFound('distance_not_found', 'Distance not found');
        if (distance.raceId !== pkg.edition.raceId) throw unprocessable('distance_other_race', 'The distance belongs to another race');
        await this.poolFor(tx, input.entryPoolId, 'entry', pkg.editionId);
        const row = await orInUse('pool_not_found', 'That stock was deleted or changed while you were saving. Reload and try again.', () => tx.packageEntryOption.create({ data: { packageId, ...input } }));
        await this.audit.record(tx, { actor, action: 'catalogue.entry_option.created', entityType: 'PackageEntryOption', entityId: row.id, after: view(row) });
        await this.recheckOnSale(tx, pkg);
        await noteGuaranteeLost(tx, this.tasks, pkg.edition.raceId);
      }),
    );
    return this.get(packageId);
  }

  async removeEntryOption(actor: Actor, packageId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const row = await tx.packageEntryOption.findFirst({ where: { id, packageId } });
      if (!row) throw notFound('entry_option_not_found', 'Entry option not found');
      await this.refuseChange(tx, { kind: 'entry_option', packageId, raceDistanceId: row.raceDistanceId });
      await orInUse('entry_option_in_use', 'Something still uses this entry option', () => tx.packageEntryOption.delete({ where: { id } }));
      await this.audit.record(tx, { actor, action: 'catalogue.entry_option.deleted', entityType: 'PackageEntryOption', entityId: id, before: view(row) });
      await this.recheckOnSale(tx, pkg);
      await noteGuaranteeLost(tx, this.tasks, pkg.edition.raceId);
    });
    return this.get(packageId);
  }

  // ---- Hotels linked to a package, and their rooms ----

  async addHotel(actor: Actor, packageId: string, input: z.infer<typeof addPackageHotelSchema>) {
    await orConflict('hotel_already_linked', 'This hotel is already part of the package', () =>
      this.prisma.$transaction(async (tx) => {
        const pkg = await this.livePackage(tx, packageId);
        const hotel = await tx.hotel.findFirst({ where: { id: input.hotelId, deletedAt: null } });
        if (!hotel) throw notFound('hotel_not_found', 'Hotel not found');
        if (hotel.isDemo !== pkg.edition.race.isDemo) throw conflict('demo_mismatch', 'Demo hotels go with demo races only');
        const row = await tx.packageHotel.create({ data: { packageId, hotelId: input.hotelId, displayOrder: input.displayOrder } });
        await this.audit.record(tx, { actor, action: 'catalogue.package_hotel.created', entityType: 'PackageHotel', entityId: row.id, after: view(row) });
      }),
    );
    return this.get(packageId);
  }

  async removeHotel(actor: Actor, packageId: string, packageHotelId: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.livePackage(tx, packageId);
      const row = await tx.packageHotel.findFirst({ where: { id: packageHotelId, packageId }, include: { _count: { select: { rooms: true } } } });
      if (!row) throw notFound('package_hotel_not_found', 'Hotel is not part of this package');
      if (row._count.rooms > 0) throw conflict('hotel_has_rooms', 'Remove the rooms first');
      const { _count, ...plain } = row;
      await tx.packageHotel.delete({ where: { id: packageHotelId } });
      await this.audit.record(tx, { actor, action: 'catalogue.package_hotel.deleted', entityType: 'PackageHotel', entityId: packageHotelId, before: view(plain) });
    });
    return this.get(packageId);
  }

  async addRoom(actor: Actor, packageId: string, packageHotelId: string, input: z.infer<typeof roomOptionSchema>) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const link = await tx.packageHotel.findFirst({ where: { id: packageHotelId, packageId }, select: { id: true } });
      if (!link) throw notFound('package_hotel_not_found', 'Hotel is not part of this package');
      await this.poolFor(tx, input.roomPoolId, 'room', pkg.editionId);
      assertClaimFree('RoomOption', input, await packageAllowed(tx, packageId));
      const row = await orInUse('pool_not_found', 'That stock was deleted or changed while you were saving. Reload and try again.', () => tx.roomOption.create({ data: { ...input, packageHotelId } }));
      await this.audit.record(tx, { actor, action: 'catalogue.room.created', entityType: 'RoomOption', entityId: row.id, after: view(row) });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  async updateRoom(actor: Actor, packageId: string, roomId: string, input: z.infer<typeof updateRoomOptionSchema>) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const before = await tx.roomOption.findFirst({ where: { id: roomId, packageHotel: { packageId } } });
      if (!before) throw notFound('room_not_found', 'Room not found');
      const min = input.minOccupancy ?? before.minOccupancy;
      const max = input.maxOccupancy ?? before.maxOccupancy;
      if (min > max) throw unprocessable('occupancy_invalid', 'The minimum occupancy cannot exceed the maximum');
      if (input.roomPoolId) await this.poolFor(tx, input.roomPoolId, 'room', pkg.editionId);
      assertClaimFree('RoomOption', defined(input), await packageAllowed(tx, packageId), { previous: before });
      const after = await tx.roomOption.update({ where: { id: roomId }, data: defined(input) });
      await this.audit.record(tx, { actor, action: 'catalogue.room.updated', entityType: 'RoomOption', entityId: roomId, before: view(before), after: view(after) });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  async removeRoom(actor: Actor, packageId: string, roomId: string) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const before = await tx.roomOption.findFirst({ where: { id: roomId, packageHotel: { packageId } } });
      if (!before) throw notFound('room_not_found', 'Room not found');
      await this.refuseChange(tx, { kind: 'room', roomOptionId: roomId, packageId });
      await orInUse('room_in_use', 'Something still uses this room', () => tx.roomOption.delete({ where: { id: roomId } }));
      await this.audit.record(tx, { actor, action: 'catalogue.room.deleted', entityType: 'RoomOption', entityId: roomId, before: view(before) });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  // ---- Extras ----

  /**
   * Offers an entry of the race's catalogue (task 16.1a), or, for the panel's inline form until task 16.1b, creates a
   * new entry just for this package and offers it (never matched to an existing entry, so nothing else changes).
   */
  async addExtra(actor: Actor, packageId: string, input: z.infer<typeof addPackageExtraSchema>) {
    await orConflict('extra_already_offered', 'This package already offers that extra', () =>
      runTransaction(this.prisma, async (tx) => {
        // An entry that already exists is locked before the package, the order every path uses (entry, then package).
        if ('raceExtraId' in input) await this.raceExtras.lockEntry(tx, input.raceExtraId, 'share');
        const pkg = await this.livePackage(tx, packageId);
        if (input.poolId) await this.poolFor(tx, input.poolId, 'extra', pkg.editionId);
        assertClaimFree('Extra', { schedule: input.schedule }, await packageAllowed(tx, packageId));
        let entryId: string;
        if ('raceExtraId' in input) {
          entryId = input.raceExtraId;
        } else {
          const created = await this.raceExtras.createIn(tx, actor, pkg.edition.raceId, { kind: input.kind, name: input.name, description: input.description, pricingUnit: input.pricingUnit, availableTo: input.availableTo }, { package: packageId });
          entryId = created.id;
        }
        // FOR SHARE: a concurrent rename waits for this offer (or this waits for it), and an archive cannot slip in between.
        const entry = await this.raceExtras.lockEntry(tx, entryId, 'share');
        if (!entry) throw notFound('race_extra_not_found', 'Extra not found in the catalogue');
        if (entry.raceId !== pkg.edition.raceId) throw unprocessable('race_extra_other_race', 'A package can only offer extras of its own race');
        if (entry.archivedAt) throw conflict('race_extra_archived', 'This extra is archived. Restore it in the race before offering it.');
        if (await tx.extra.count({ where: { packageId, raceExtraId: entry.id, deletedAt: null } })) throw conflict('extra_already_offered', 'This package already offers that extra');
        const row = await tx.extra.create({
          data: {
            packageId, raceExtraId: entry.id, kind: entry.kind, name: entry.name as Prisma.InputJsonValue, description: entry.description as Prisma.InputJsonValue, pricingUnit: entry.pricingUnit, availableTo: entry.availableTo,
            mandatory: input.mandatory, maxPerBooking: input.maxPerBooking, poolId: input.poolId, schedule: input.schedule ?? undefined,
          },
        });
        await this.audit.record(tx, { actor, action: 'catalogue.extra.created', entityType: 'Extra', entityId: row.id, after: view(row), context: { raceExtra: entry.id } });
        await this.recheckOnSale(tx, pkg);
      }),
    );
    return this.get(packageId);
  }

  /**
   * Changes an offer: mandatory, limit, stock and schedule. The catalogue fields (kind, name, description, pricing unit,
   * audience) are still accepted for the panel until task 16.1b and go to the entry, only when they change something and
   * only when no other offer (any package, live or withdrawn) uses the entry; otherwise 409 race_extra_shared.
   */
  async updateExtra(actor: Actor, packageId: string, extraId: string, input: z.infer<typeof updateExtraSchema>) {
    const { version, schedule, kind, name, description, pricingUnit, availableTo, ...offerFields } = input;
    await runTransaction(this.prisma, async (tx) => {
      // One lock order everywhere: the catalogue entry, then the package, then the offer row. The entry is read without a
      // lock to learn which one it is and whether this change touches it (FOR UPDATE only then, FOR SHARE otherwise).
      const known = await tx.extra.findFirst({ where: { id: extraId, packageId, deletedAt: null }, select: { raceExtraId: true } });
      if (!known) throw notFound('not_found', 'Extra not found');
      const peek = await tx.raceExtra.findUnique({ where: { id: known.raceExtraId } });
      const wantsUpdate = !!peek && Object.keys(changedEntryFields(peek, { kind, name, description, pricingUnit, availableTo })).length > 0;
      const entry = await this.raceExtras.lockEntry(tx, known.raceExtraId, wantsUpdate ? 'update' : 'share');
      if (!entry) throw notFound('race_extra_not_found', 'Extra not found in the catalogue');
      // Someone changed the entry between the look and the lock, and we hold only a share lock: ask for a retry rather than upgrade it.
      if (!wantsUpdate && Object.keys(changedEntryFields(entry, { kind, name, description, pricingUnit, availableTo })).length > 0) throw versionConflict();
      const pkg = await this.livePackage(tx, packageId);
      // The offer row is locked so its version check holds while the entry change below bumps it.
      await tx.$queryRaw`SELECT 1 FROM extras WHERE id = ${extraId}::uuid FOR UPDATE`;
      const before = await tx.extra.findFirst({ where: { id: extraId, packageId, deletedAt: null } });
      assertVersion(before, version, 'Extra not found');
      if (before.raceExtraId !== entry.id) throw versionConflict();
      if (offerFields.poolId) await this.poolFor(tx, offerFields.poolId, 'extra', pkg.editionId);
      // Catalogue fields first, judged on the offers as they were (an audience change counts for a mandatory offer).
      const entryChanges = changedEntryFields(entry, { kind, name, description, pricingUnit, availableTo });
      if (Object.keys(entryChanges).length > 0) {
        if (await tx.extra.count({ where: { raceExtraId: entry.id, id: { not: extraId } } })) {
          throw conflict('race_extra_shared', "Other packages offer this extra. Change it in the race's extras.");
        }
        await this.raceExtras.changeIn(tx, actor, entry, entryChanges);
      }
      assertClaimFree('Extra', { schedule }, await packageAllowed(tx, packageId), { previous: before });
      await tx.extra.update({
        where: { id: extraId },
        data: { ...defined(offerFields), ...(schedule === undefined ? {} : { schedule: schedule === null ? Prisma.DbNull : schedule }), version: { increment: 1 } },
      });
      const offered = await tx.extra.findUniqueOrThrow({ where: { id: extraId } });
      if (offered.mandatory !== before.mandatory) {
        await this.refuseChange(tx, { kind: 'extra_terms', extraId, packageId, pricingUnitChanged: false, termsChanged: true, onSale: LIVE_SALE_STATUSES.includes(pkg.saleStatus as SaleStatus) });
      }
      const after = await tx.extra.findUniqueOrThrow({ where: { id: extraId } });
      await this.audit.record(tx, { actor, action: 'catalogue.extra.updated', entityType: 'Extra', entityId: extraId, before: view(before), after: view(after) });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  async removeExtra(actor: Actor, packageId: string, extraId: string) {
    await this.prisma.$transaction(async (tx) => {
      const pkg = await this.livePackage(tx, packageId);
      const extra = await tx.extra.findFirst({ where: { id: extraId, packageId, deletedAt: null }, select: { mandatory: true } });
      // Removing a mandatory extra lowers every total of a package on sale, like making it optional (code review, round 2).
      if (extra?.mandatory && LIVE_SALE_STATUSES.includes(pkg.saleStatus as SaleStatus)) {
        await this.refuseChange(tx, { kind: 'extra_terms', extraId, packageId, pricingUnitChanged: false, termsChanged: true, onSale: true });
      }
      const res = await tx.extra.updateMany({ where: { id: extraId, packageId, deletedAt: null }, data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } } });
      if (res.count !== 1) throw notFound('extra_not_found', 'Extra not found');
      await this.audit.record(tx, { actor, action: 'catalogue.extra.deleted', entityType: 'Extra', entityId: extraId, before: { deletedAt: null }, after: { deletedAt: new Date() } });
      await this.recheckOnSale(tx, pkg);
    });
    return this.get(packageId);
  }

  // ---- Hotels ----

  async listHotels() {
    return view(await this.prisma.hotel.findMany({ where: { deletedAt: null }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 500 }));
  }

  async createHotel(actor: Actor, input: z.infer<typeof createHotelSchema>) {
    return view(
      await this.prisma.$transaction(async (tx) => {
        assertClaimFree('Hotel', input, NO_CLAIMS);
        const row = await tx.hotel.create({ data: { ...input, isDemo: false } });
        await this.audit.record(tx, { actor, action: 'catalogue.hotel.created', entityType: 'Hotel', entityId: row.id, after: view(row) });
        return row;
      }),
    );
  }

  async updateHotel(actor: Actor, id: string, input: z.infer<typeof updateHotelSchema>) {
    const { version, ...rest } = input;
    return view(
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.hotel.findFirst({ where: { id, deletedAt: null } });
        assertVersion(before, version, 'Hotel not found');
        assertClaimFree('Hotel', defined(rest), NO_CLAIMS, { previous: before });
        const res = await tx.hotel.updateMany({ where: { id, version }, data: { ...defined(rest), version: { increment: 1 } } });
        if (res.count !== 1) throw versionConflict();
        const after = await tx.hotel.findUniqueOrThrow({ where: { id } });
        await this.audit.record(tx, { actor, action: 'catalogue.hotel.updated', entityType: 'Hotel', entityId: id, before: view(before), after: view(after) });
        return after;
      }),
    );
  }

  async deleteHotel(actor: Actor, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const hotel = await tx.hotel.findFirst({ where: { id, deletedAt: null } });
      if (!hotel) throw notFound('hotel_not_found', 'Hotel not found');
      const used = await tx.packageHotel.count({ where: { hotelId: id, package: { deletedAt: null } } });
      if (used > 0) throw conflict('hotel_in_use', 'The hotel is part of a package');
      await tx.hotel.update({ where: { id }, data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } } });
      await this.audit.record(tx, { actor, action: 'catalogue.hotel.deleted', entityType: 'Hotel', entityId: id, before: { deletedAt: null }, after: { deletedAt: new Date() } });
    });
  }
}
