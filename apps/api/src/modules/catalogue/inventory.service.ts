import { TasksService } from '../../platform/common/tasks/tasks.service';
import { noteGuaranteeLost } from './claim-task';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { createPoolSchema, updatePoolSchema } from '@mt/shared';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { OutboxService } from '../../platform/events/outbox.service';
import { AppError } from '../../platform/errors/safe-error';
import { conflict, notFound } from '../../platform/http/api-error';
import { Tx, assertVersion, defined, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };

export interface HoldContext {
  actor: AuditActor;
  bookingId?: string | null;
}

export type StockState = 'available' | 'low' | 'none';

/** What uses a pool (task 16.2): references from packages, rooms, extras, supplier allotments and booking claims, and its movements. */
export interface PoolUsage {
  references: { entryOptions: number; roomOptions: number; extras: number; allotments: number; claims: number };
  /** Holds and releases: the pool has been used by bookings. */
  heldOrReleased: number;
  /** Every movement, including capacity changes (movements are immutable, so a pool with any cannot be deleted). */
  movements: number;
  canDelete: boolean;
  canChangeKind: boolean;
}

const POOL_COUNTS = { entryOptions: true, roomOptions: true, extras: true, allotments: true, claims: true, movements: true } as const;
type PoolWithCounts = { consumed: number; _count: { entryOptions: number; roomOptions: number; extras: number; allotments: number; claims: number; movements: number } };

/**
 * The single rule for deleting a pool or changing its kind. A pool is in use when anything refers to it or places are held.
 * Delete also needs no movement at all (they cannot be removed); a kind change only needs no hold or release.
 */
export function usageOf(p: PoolWithCounts, heldOrReleased: number): PoolUsage {
  const { movements, ...references } = p._count;
  const referenced = Object.values(references).some((n) => n > 0) || p.consumed > 0;
  return { references, heldOrReleased, movements, canDelete: !referenced && movements === 0, canChangeKind: !referenced && heldOrReleased === 0 };
}

/** What demandFor needs of a priced configuration (pricing's PricedConfiguration has this shape). */
export interface DemandConfiguration {
  packageId: string;
  rooms: Array<{ roomOptionId: string; travellers: Array<{ participationType: string; raceDistanceId: string | null }> }>;
  extras: Array<{ extraId: string; quantity: number }>;
}

/**
 * Where a part of a package takes its places from: a pool id, null for no pool (an extra without stock), or undefined
 * when the part is not in the package (any more).
 */
export type PoolLookup = (kind: 'room' | 'entry' | 'extra', ref: string) => string | null | undefined;

/**
 * The places a configuration holds, pool by pool in id order (plan 5.2): one per room on the room's pool, one per runner
 * with an entry on the distance's entry pool, `quantity` per extra with a pool. Null when a part is not in the package.
 * Pure: demandFor (bookings) and the from-price (task 17.4) both use it, so the two never disagree.
 */
export function demandOf(configuration: DemandConfiguration, poolOf: PoolLookup): Array<{ poolId: string; quantity: number }> | null {
  const demand = new Map<string, number>();
  const add = (poolId: string | null | undefined, n: number) => {
    if (poolId) demand.set(poolId, (demand.get(poolId) ?? 0) + n);
  };
  for (const room of configuration.rooms) {
    const pool = poolOf('room', room.roomOptionId);
    if (pool === undefined) return null;
    add(pool, 1);
    for (const t of room.travellers) {
      if (t.participationType !== 'runner_with_entry') continue;
      const entry = t.raceDistanceId ? poolOf('entry', t.raceDistanceId) : undefined;
      if (entry === undefined) return null;
      add(entry, 1);
    }
  }
  for (const e of configuration.extras) {
    const pool = poolOf('extra', e.extraId);
    if (pool === undefined) return null;
    add(pool, e.quantity);
  }
  return [...demand.entries()].map(([poolId, quantity]) => ({ poolId, quantity })).sort((a, b) => (a.poolId < b.poolId ? -1 : a.poolId > b.poolId ? 1 : 0));
}

/** Remaining places and the three-way state the public site may show (never the numbers). */
export function stockOf(p: { capacity: number; consumed: number; lowStockThreshold: number | null }): { remaining: number; lowStock: boolean; state: StockState } {
  const remaining = p.capacity - p.consumed;
  const lowStock = p.lowStockThreshold !== null && remaining <= p.lowStockThreshold;
  return { remaining, lowStock, state: remaining <= 0 ? 'none' : lowStock ? 'low' : 'available' };
}

/**
 * Stock pools for dorsales, rooms and extras (plan 5.2). Bookings call hold and release (task 2.4) inside their own
 * transaction, after locking in the order of plan 6.3 (pools by ascending id). A pool never goes below zero or above
 * its capacity: the UPDATE is conditional and the CHECK constraint is the backstop.
 */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  /** Takes `places` from the pool. 409 `inventory_unavailable` when fewer remain; 404 when the pool does not exist. */
  async hold(tx: Tx, poolId: string, places: number, ctx: HoldContext): Promise<void> {
    this.assertPlaces(places);
    const n = await tx.$executeRaw`UPDATE inventory_pools SET consumed = consumed + ${places}, "updatedAt" = CURRENT_TIMESTAMP WHERE id = ${poolId}::uuid AND consumed + ${places} <= capacity`;
    if (n !== 1) {
      const exists = await tx.inventoryPool.findUnique({ where: { id: poolId }, select: { id: true } });
      if (!exists) throw notFound('pool_not_found', 'Stock pool not found');
      throw conflict('inventory_unavailable', 'Not enough places left');
    }
    await tx.inventoryMovement.create({ data: { poolId, delta: places, reason: 'hold', bookingId: ctx.bookingId ?? null, actorType: ctx.actor.type, actorId: ctx.actor.id } });
  }

  /** Gives `places` back. Releasing more than is held is a 409: a release is never silently clamped. */
  async release(tx: Tx, poolId: string, places: number, ctx: HoldContext): Promise<void> {
    this.assertPlaces(places);
    const n = await tx.$executeRaw`UPDATE inventory_pools SET consumed = consumed - ${places}, "updatedAt" = CURRENT_TIMESTAMP WHERE id = ${poolId}::uuid AND consumed - ${places} >= 0`;
    if (n !== 1) {
      const exists = await tx.inventoryPool.findUnique({ where: { id: poolId }, select: { id: true } });
      if (!exists) throw notFound('pool_not_found', 'Stock pool not found');
      throw conflict('release_exceeds_held', 'More places released than were held');
    }
    await tx.inventoryMovement.create({ data: { poolId, delta: -places, reason: 'release', bookingId: ctx.bookingId ?? null, actorType: ctx.actor.type, actorId: ctx.actor.id } });
    const pool = await tx.inventoryPool.findUniqueOrThrow({ where: { id: poolId }, select: { editionId: true } });
    await this.outbox.publish(tx, {
      type: 'catalogue.inventory.released', aggregateType: 'InventoryPool', aggregateId: poolId, payload: { poolId, editionId: pool.editionId },
      actorType: ctx.actor.type, actorId: ctx.actor.id ?? undefined,
    });
  }

  /**
   * The stock a priced configuration needs (task 2.4, plan section 6): one room-pool place per room, one entry-pool place
   * per runner with an entry, and the extras with a pool (per person: one per traveller). Read in ONE statement, so it
   * is one consistent view of the package's options; an option of the configuration that no longer resolves is a 409
   * `catalogue_changed` (the options can change under a FOR SHARE lock of the package). Aggregated per pool and sorted by
   * pool id, the lock order of plan 0.1, 6.3. Supporters and runners with their own entry take no entry; extra nights
   * have no pool of their own.
   */
  async demandFor(tx: Tx, configuration: DemandConfiguration): Promise<Array<{ poolId: string; quantity: number }>> {
    const roomIds = [...new Set(configuration.rooms.map((r) => r.roomOptionId))];
    const distanceIds = [...new Set(configuration.rooms.flatMap((r) => r.travellers.filter((x) => x.participationType === 'runner_with_entry').map((x) => x.raceDistanceId!)))];
    const extraIds = [...new Set(configuration.extras.map((e) => e.extraId))];
    const rows = await tx.$queryRaw<Array<{ kind: 'room' | 'entry' | 'extra'; ref: string; poolId: string | null }>>`
      SELECT 'room' AS kind, r.id::text AS ref, r."roomPoolId"::text AS "poolId"
        FROM room_options r JOIN package_hotels h ON h.id = r."packageHotelId"
       WHERE h."packageId" = ${configuration.packageId}::uuid AND r.id = ANY(${roomIds}::uuid[])
      UNION ALL
      SELECT 'entry', e."raceDistanceId"::text, e."entryPoolId"::text
        FROM package_entry_options e
       WHERE e."packageId" = ${configuration.packageId}::uuid AND e."raceDistanceId" = ANY(${distanceIds}::uuid[])
      UNION ALL
      SELECT 'extra', x.id::text, x."poolId"::text
        FROM extras x
       WHERE x."packageId" = ${configuration.packageId}::uuid AND x."deletedAt" IS NULL AND x.id = ANY(${extraIds}::uuid[])`;
    const found = new Map(rows.map((r) => [`${r.kind}:${r.ref}`, r.poolId]));
    const demand = demandOf(configuration, (kind, ref) => found.get(`${kind}:${ref}`));
    if (demand === null) throw conflict('catalogue_changed', 'This trip changed while you were booking. Check the price and try again.');
    return demand;
  }

  private assertPlaces(places: number): void {
    if (!Number.isInteger(places) || places < 1 || places > 1000) throw new AppError('inventory_bad_places', 'Places must be a whole number from 1 to 1000');
  }

  // ---- Panel ----

  async listForEdition(editionId: string) {
    const edition = await this.prisma.raceEdition.findFirst({ where: { id: editionId, race: { deletedAt: null } }, select: { id: true } });
    if (!edition) throw notFound('edition_not_found', 'Edition not found');
    const pools = await this.prisma.inventoryPool.findMany({ where: { editionId }, orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }], include: { _count: { select: POOL_COUNTS } } });
    const held = await this.prisma.inventoryMovement.groupBy({ by: ['poolId'], where: { poolId: { in: pools.map((p) => p.id) }, reason: { in: ['hold', 'release'] } }, _count: { _all: true } });
    const heldBy = new Map(held.map((h) => [h.poolId, h._count._all]));
    return view(pools.map(({ _count, ...p }) => ({ ...p, ...stockOf(p), usage: usageOf({ consumed: p.consumed, _count }, heldBy.get(p.id) ?? 0) })));
  }

  async movements(poolId: string) {
    const pool = await this.prisma.inventoryPool.findUnique({ where: { id: poolId }, select: { id: true } });
    if (!pool) throw notFound('pool_not_found', 'Stock pool not found');
    return view(await this.prisma.inventoryMovement.findMany({ where: { poolId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 }));
  }

  async create(actor: Actor, editionId: string, input: z.infer<typeof createPoolSchema>) {
    return view(
      await this.prisma.$transaction(async (tx) => {
        const edition = await tx.raceEdition.findFirst({ where: { id: editionId, race: { deletedAt: null } }, select: { id: true } });
        if (!edition) throw notFound('edition_not_found', 'Edition not found');
        const pool = await tx.inventoryPool.create({ data: { ...input, editionId } });
        await this.audit.record(tx, { actor, action: 'catalogue.inventory.created', entityType: 'InventoryPool', entityId: pool.id, after: view(pool) });
        return { ...pool, ...stockOf(pool) };
      }),
    );
  }

  /** Capacity below what is already held is refused (plan 7). A capacity change leaves a movement and an audit entry. */
  async update(actor: Actor, id: string, input: z.infer<typeof updatePoolSchema>) {
    const { version, reason, kind, ...rest } = input;
    return view(
      await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM inventory_pools WHERE id = ${id}::uuid FOR UPDATE`;
        if (rows.length === 0) throw notFound('pool_not_found', 'Stock pool not found');
        const before = await tx.inventoryPool.findUniqueOrThrow({ where: { id } });
        assertVersion(before, version, 'Stock pool not found');
        if (rest.capacity !== undefined && rest.capacity < before.consumed) throw conflict('capacity_below_consumed', 'Capacity cannot be lower than the places already held');
        if (kind !== undefined && kind !== before.kind) await this.assertUnused(tx, id, 'kind');
        const res = await tx.inventoryPool.updateMany({ where: { id, version }, data: { ...defined(rest), ...(kind !== undefined ? { kind } : {}), version: { increment: 1 } } });
        if (res.count !== 1) throw versionConflict();
        const after = await tx.inventoryPool.findUniqueOrThrow({ where: { id } });
        if (after.capacity !== before.capacity) {
          await tx.inventoryMovement.create({ data: { poolId: id, delta: after.capacity - before.capacity, reason: 'capacity_change', actorType: actor.type, actorId: actor.id } });
        }
        if (before.confirmedBySupplier && !after.confirmedBySupplier && after.kind === 'entry') {
          const edition = await tx.raceEdition.findUniqueOrThrow({ where: { id: after.editionId }, select: { raceId: true } });
          await noteGuaranteeLost(tx, this.tasks, edition.raceId);
        }
        await this.audit.record(tx, { actor, action: 'catalogue.inventory.updated', entityType: 'InventoryPool', entityId: id, reason, before: view(before), after: view(after) });
        return { ...after, ...stockOf(after) };
      }),
    );
  }

  /**
   * Deletes a pool nothing uses (task 16.2): no package, room, extra, allotment or claim refers to it, no places are held and it
   * has no movement. 409 `pool_in_use` or `pool_has_movements` otherwise; nothing changes. Audited with the pool as it was.
   */
  async remove(actor: Actor, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM inventory_pools WHERE id = ${id}::uuid FOR UPDATE`;
      if (rows.length === 0) throw notFound('pool_not_found', 'Stock pool not found');
      const pool = await tx.inventoryPool.findUniqueOrThrow({ where: { id } });
      await this.assertUnused(tx, id, 'delete');
      await tx.inventoryPool.delete({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.inventory.deleted', entityType: 'InventoryPool', entityId: id, before: view(pool) });
    });
  }

  /** Throws the clear 409 when the pool is used. Call with the pool row locked, so a hold cannot slip in between check and change. */
  private async assertUnused(tx: Tx, id: string, action: 'delete' | 'kind'): Promise<void> {
    const pool = await tx.inventoryPool.findUniqueOrThrow({ where: { id }, include: { _count: { select: POOL_COUNTS } } });
    const heldOrReleased = await tx.inventoryMovement.count({ where: { poolId: id, reason: { in: ['hold', 'release'] } } });
    const { _count, consumed } = pool;
    const usage = usageOf({ consumed, _count }, heldOrReleased);
    if (action === 'delete' ? usage.canDelete : usage.canChangeKind) return;
    const referenced = Object.values(usage.references).some((n) => n > 0) || consumed > 0;
    if (referenced) throw conflict('pool_in_use', 'This stock is used by a package, room, extra, supplier allotment or booking');
    throw conflict('pool_has_movements', 'This stock has already been used by bookings or had its capacity changed');
  }
}
