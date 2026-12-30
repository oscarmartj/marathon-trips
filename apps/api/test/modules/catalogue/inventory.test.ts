import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { InventoryService } from '../../../src/modules/catalogue';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, World, buildWorld, staffClient, closeCatalogue } from '../../support/catalogue';
import { ALL, must, setSuppliersFlag, supplierWithContract } from '../../support/suppliers';
import { makeBookingFor } from '../../support/bookings';
import { pricedWorld } from '../../support/pricing';
import { daysFromToday, trip } from '../../support/trip';

// These tests make many HTTP and database calls; a loaded machine must not fail them on the 5 s default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
let inv: InventoryService;
const actor = { type: 'system' as const, id: null };
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
  inv = t.app.get(InventoryService);
});
afterAll(async () => {
  await closeCatalogue(t);
});

const pool = (id: string) => t.prisma.inventoryPool.findUniqueOrThrow({ where: { id } });
const hold = (id: string, n: number) => t.prisma.$transaction((tx) => inv.hold(tx, id, n, { actor }));
const release = (id: string, n: number) => t.prisma.$transaction((tx) => inv.release(tx, id, n, { actor }));
const newPool = async (w: World, capacity: number) => (await admin.post(`/admin/catalogue/editions/${w.edition.id}/pools`, { kind: 'entry', label: 'Extra entries', capacity })).body;

describe('stock never goes below zero or above capacity (plan 7)', () => {
  it('pool_never_below_zero: concurrent holds on the last places, only the ones that fit win', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 3);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => hold(p.id, 1)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results.filter((x) => x.status === 'rejected')) expect((r as PromiseRejectedResult).reason).toMatchObject({ status: 409, code: 'inventory_unavailable' });
    expect((await pool(p.id)).consumed).toBe(3);
    expect(await t.prisma.inventoryMovement.count({ where: { poolId: p.id, reason: 'hold' } })).toBe(3);
  }, 60_000);

  it('a hold bigger than what remains changes nothing', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 2);
    await expect(hold(p.id, 3)).rejects.toMatchObject({ code: 'inventory_unavailable' });
    expect((await pool(p.id)).consumed).toBe(0);
    await expect(hold(p.id, 0)).rejects.toMatchObject({ code: 'inventory_bad_places' });
    await expect(hold(p.id, 1.5)).rejects.toMatchObject({ code: 'inventory_bad_places' });
    await expect(hold(crypto.randomUUID(), 1)).rejects.toMatchObject({ code: 'pool_not_found' });
  });

  it('release_never_below_zero: releasing more than is held is refused, not clamped; a release is recorded and announced', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 5);
    await hold(p.id, 2);
    await expect(release(p.id, 3)).rejects.toMatchObject({ status: 409, code: 'release_exceeds_held' });
    await release(p.id, 2);
    expect((await pool(p.id)).consumed).toBe(0);
    const moves = await t.prisma.inventoryMovement.findMany({ where: { poolId: p.id }, orderBy: { createdAt: 'asc' } });
    expect(moves.map((m) => [m.reason, m.delta])).toEqual([['hold', 2], ['release', -2]]);
    expect(await t.prisma.outboxEvent.count({ where: { type: 'catalogue.inventory.released', aggregateId: p.id } })).toBe(1);
  });

  it('a hold in a rolled-back transaction leaves no places taken and no movement', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 5);
    await expect(t.prisma.$transaction(async (tx) => { await inv.hold(tx, p.id, 2, { actor }); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect((await pool(p.id)).consumed).toBe(0);
    expect(await t.prisma.inventoryMovement.count({ where: { poolId: p.id } })).toBe(0);
  });

  it('capacity_below_consumed_rejected; raising capacity leaves a movement; the panel sees numbers and lowStock', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 5);
    await hold(p.id, 4);
    const low = await admin.patch(`/admin/catalogue/pools/${p.id}`, { capacity: 3, version: p.version });
    expect(low.status).toBe(409);
    expect(low.body.code).toBe('capacity_below_consumed');
    const ok = await admin.patch(`/admin/catalogue/pools/${p.id}`, { capacity: 8, lowStockThreshold: 5, version: p.version });
    expect(ok.body).toMatchObject({ capacity: 8, consumed: 4, remaining: 4, lowStock: true, state: 'low', version: p.version + 1 });
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { capacity: 9, version: p.version })).body.code).toBe('version_conflict');
    expect((await admin.get(`/admin/catalogue/pools/${p.id}/movements`)).body.map((m: { reason: string; delta: number }) => [m.reason, m.delta])).toEqual(expect.arrayContaining([['capacity_change', 3], ['hold', 4]]));
    const listed = (await admin.get(`/admin/catalogue/editions/${w.edition.id}/pools`)).body as Array<{ id: string; lowStock: boolean }>;
    expect(listed.find((x) => x.id === p.id)?.lowStock).toBe(true);
  });

  it('a hold while the panel changes capacity: both finish and consumed stays within capacity', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 10);
    await Promise.allSettled([hold(p.id, 6), admin.patch(`/admin/catalogue/pools/${p.id}`, { capacity: 6, version: p.version }), hold(p.id, 3)]);
    const after = await pool(p.id);
    expect(after.consumed).toBeLessThanOrEqual(after.capacity);
    expect(after.consumed).toBeGreaterThanOrEqual(0);
  });

  it('check_constraint_backstop: SQL that would break the invariant is rejected by the database', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 2);
    await expect(t.prisma.$executeRaw`UPDATE inventory_pools SET consumed = 3 WHERE id = ${p.id}::uuid`).rejects.toThrow();
    await expect(t.prisma.$executeRaw`UPDATE inventory_pools SET consumed = -1 WHERE id = ${p.id}::uuid`).rejects.toThrow();
    expect((await pool(p.id)).consumed).toBe(0);
  });

  it('inventory_movements_are_immutable: no update, delete or truncate, even by SQL', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 2);
    await hold(p.id, 1);
    const m = await t.prisma.inventoryMovement.findFirstOrThrow({ where: { poolId: p.id } });
    await expect(t.prisma.$executeRaw`UPDATE inventory_movements SET delta = 5 WHERE id = ${m.id}::uuid`).rejects.toThrow();
    await expect(t.prisma.$executeRaw`DELETE FROM inventory_movements WHERE id = ${m.id}::uuid`).rejects.toThrow();
    await expect(t.prisma.$executeRawUnsafe('TRUNCATE inventory_movements')).rejects.toThrow();
    expect(await t.prisma.inventoryMovement.count({ where: { id: m.id } })).toBe(1);
  });

  it('options must use pools of the right kind and edition', async () => {
    const w = await buildWorld(admin);
    const other = await buildWorld(admin, { year: trip.year + 2 });
    const pkg = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    const room = (poolId: string) => admin.post(`/admin/catalogue/packages/${w.pkg.id}/hotels/${pkg.hotels[0].id}/rooms`, { roomType: 'single', name: { 'en-AU': 'S' }, minOccupancy: 1, maxOccupancy: 1, roomPoolId: poolId });
    expect((await room(w.entryPoolId)).body.code).toBe('pool_wrong_kind');
    expect((await room(other.roomPoolId)).body.code).toBe('pool_other_edition');
    expect((await room(w.roomPoolId)).status).toBe(201);
    expect((await admin.post(`/admin/catalogue/packages/${w.pkg.id}/extras`, { kind: 'meal', name: { 'en-AU': 'Pasta party' }, pricingUnit: 'per_person', poolId: w.roomPoolId })).body.code).toBe('pool_wrong_kind');
  });
});

describe('deleting a pool and changing its kind (task 16.2)', () => {
  const pools = async (editionId: string) => (await admin.get(`/admin/catalogue/editions/${editionId}/pools`)).body as Array<{ id: string; usage: { canDelete: boolean; canChangeKind: boolean; references: Record<string, number>; movements: number } }>;
  const audits = (action: string, id: string) => t.prisma.auditLog.findMany({ where: { action, entityId: id } });

  it('an unused pool can change kind (audited with both kinds) and then be deleted (audited), and the list says so', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 4);
    expect((await pools(w.edition.id)).find((x) => x.id === p.id)?.usage).toMatchObject({ canDelete: true, canChangeKind: true });
    const changed = await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ kind: 'room', version: p.version + 1 });
    const [log] = await audits('catalogue.inventory.updated', p.id);
    expect(log).toMatchObject({ changes: { kind: { before: 'entry', after: 'room' } } });
    // The same kind again is not an error.
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: changed.body.version })).status).toBe(200);
    expect((await admin.delete(`/admin/catalogue/pools/${p.id}`)).status).toBe(204);
    expect(await t.prisma.inventoryPool.count({ where: { id: p.id } })).toBe(0);
    expect(await audits('catalogue.inventory.deleted', p.id)).toHaveLength(1);
    expect((await admin.delete(`/admin/catalogue/pools/${p.id}`)).body.code).toBe('pool_not_found');
  });

  it.each([
    ['entry option', (w: World) => w.entryPoolId],
    ['room', (w: World) => w.roomPoolId],
    ['extra', (w: World) => w.extraPoolId],
  ])('a pool used by a package %s is refused with pool_in_use, for delete and for kind, and nothing changes', async (_name, pick) => {
    const w = await buildWorld(admin);
    const id = pick(w);
    const before = await pool(id);
    const list = (await pools(w.edition.id)).find((x) => x.id === id)!;
    expect(list.usage).toMatchObject({ canDelete: false, canChangeKind: false });
    const del = await admin.delete(`/admin/catalogue/pools/${id}`);
    expect(del.status).toBe(409);
    expect(del.body.code).toBe('pool_in_use');
    const kind = await admin.patch(`/admin/catalogue/pools/${id}`, { kind: before.kind === 'extra' ? 'entry' : 'extra', version: before.version });
    expect(kind.status).toBe(409);
    expect(kind.body.code).toBe('pool_in_use');
    const after = await pool(id);
    expect(after).toMatchObject({ kind: before.kind, version: before.version });
    expect(await audits('catalogue.inventory.deleted', id)).toHaveLength(0);
  });

  it('a pool with held places is in use; once released it still has movements, so it cannot be deleted', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 3);
    await hold(p.id, 1);
    expect((await admin.delete(`/admin/catalogue/pools/${p.id}`)).body.code).toBe('pool_in_use');
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version })).body.code).toBe('pool_in_use');
    await release(p.id, 1);
    const del = await admin.delete(`/admin/catalogue/pools/${p.id}`);
    expect(del.status).toBe(409);
    expect(del.body.code).toBe('pool_has_movements');
    const kind = await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version });
    expect(kind.body.code).toBe('pool_has_movements');
    expect(await pool(p.id)).toMatchObject({ kind: 'entry', consumed: 0 });
    expect((await pools(w.edition.id)).find((x) => x.id === p.id)?.usage).toMatchObject({ canDelete: false, canChangeKind: false, movements: 2 });
  });

  it('a capacity change alone leaves a movement: the kind can change, the pool cannot be deleted', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 3);
    const up = await admin.patch(`/admin/catalogue/pools/${p.id}`, { capacity: 6, version: p.version });
    expect((await pools(w.edition.id)).find((x) => x.id === p.id)?.usage).toMatchObject({ canDelete: false, canChangeKind: true });
    expect((await admin.delete(`/admin/catalogue/pools/${p.id}`)).body.code).toBe('pool_has_movements');
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'extra', version: up.body.version })).body).toMatchObject({ kind: 'extra' });
  });

  it('a kind change needs the current version; staff who only read cannot delete or change; an unknown pool is 404', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 3);
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version + 5 })).body.code).toBe('version_conflict');
    expect((await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'bogus', version: p.version })).status).toBe(422);
    const reader = await staffClient(t, [P.packageRead]);
    expect((await reader.delete(`/admin/catalogue/pools/${p.id}`)).status).toBe(403);
    expect((await reader.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version })).status).toBe(403);
    expect(await pool(p.id)).toMatchObject({ kind: 'entry' });
    expect((await admin.delete(`/admin/catalogue/pools/${crypto.randomUUID()}`)).body.code).toBe('pool_not_found');
  });

  it('a hold racing a delete: either the delete wins and the hold finds no pool, or the hold wins and the delete is refused; stock never goes wrong', async () => {
    const w = await buildWorld(admin);
    const p = await newPool(w, 3);
    const [h, d] = await Promise.allSettled([hold(p.id, 1), admin.delete(`/admin/catalogue/pools/${p.id}`)]);
    const exists = await t.prisma.inventoryPool.findUnique({ where: { id: p.id } });
    if (exists) {
      expect(h.status).toBe('fulfilled');
      expect(exists.consumed).toBe(1);
      expect((d as PromiseFulfilledResult<{ status: number }>).value.status).toBe(409);
    } else {
      expect(h.status).toBe('rejected');
      expect((d as PromiseFulfilledResult<{ status: number }>).value.status).toBe(204);
    }
  });

  // ---- Review round 1: every kind of reference blocks, and a reference cannot slip in beside a kind change ----

  it('an allotment, a held claim and a released claim each block delete and kind change (a released claim leaves consumed at 0)', async () => {
    await setSuppliersFlag(t, true);
    const w = await pricedWorld(admin);
    const suppliers = await staffClient(t, ALL);
    const { contract } = await supplierWithContract(suppliers, w);
    const { bookingId } = await makeBookingFor(t, w);
    const check = async (p: { id: string; version: number }, what: string) => {
      const row = await pool(p.id);
      expect(row.consumed, what).toBe(0);
      const del = await admin.delete(`/admin/catalogue/pools/${p.id}`);
      expect([del.status, del.body.code], what).toEqual([409, 'pool_in_use']);
      const kind = await admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'extra', version: p.version });
      expect([kind.status, kind.body.code], what).toEqual([409, 'pool_in_use']);
      expect((await pool(p.id)).kind, what).toBe('entry');
      const usage = (await admin.get(`/admin/catalogue/editions/${w.edition.id}/pools`)).body.find((x: { id: string }) => x.id === p.id).usage;
      expect(usage, what).toMatchObject({ canDelete: false, canChangeKind: false });
    };
    const fresh = async (label: string) => (await admin.post(`/admin/catalogue/editions/${w.edition.id}/pools`, { kind: 'entry', label, capacity: 4 })).body;

    const withAllotment = await fresh('Allotment entries');
    must(await suppliers.post(`/admin/suppliers/contracts/${contract.id}/allotments`, { poolId: withAllotment.id, quantity: 1, releaseDate: daysFromToday(61), unitCostMinor: '1000', currency: 'DKK' }), 'allotment');
    await check(withAllotment, 'allotment');

    const withClaim = await fresh('Claim entries');
    await t.prisma.inventoryClaim.create({ data: { bookingId, poolId: withClaim.id, quantity: 1 } });
    await check(withClaim, 'held claim');

    const withReleased = await fresh('Released claim entries');
    await t.prisma.inventoryClaim.create({ data: { bookingId, poolId: withReleased.id, quantity: 1, status: 'released', releasedAt: new Date() } });
    await check(withReleased, 'released claim');
  });

  /** supertest sends a request only when it is awaited: this sends it now, so the test can hold a lock while it waits. */
  const started = (req: PromiseLike<{ status: number; body: { code?: string } }>) => new Promise<{ status: number; body: { code?: string } }>((resolve, reject) => { req.then(resolve, reject); });

  /** Holds the pool FOR UPDATE in a transaction of its own, as the kind change does, and lets the caller change it before committing. */
  async function withPoolLocked(poolId: string, during: (changeKind: (kind: string) => Promise<void>) => Promise<void>): Promise<void> {
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM inventory_pools WHERE id = ${poolId}::uuid FOR UPDATE`;
      await during(async (kind) => { await tx.$executeRaw`UPDATE inventory_pools SET kind = ${kind}::"PoolKind" WHERE id = ${poolId}::uuid`; });
    }, { timeout: 30_000 });
  }

  it('a reference added while the pool changes kind waits for it and then sees the new kind (no entry option on a room pool)', async () => {
    const w = await buildWorld(admin);
    const other = await admin.post(`/admin/catalogue/races/${w.race.id}/distances`, { kind: 'half', distanceMetres: 21097, name: { 'en-AU': 'Half' } });
    const p = await newPool(w, 5);
    let request: Promise<{ status: number; body: { code?: string } }> | undefined;
    await withPoolLocked(p.id, async (changeKind) => {
      request = started(admin.post(`/admin/catalogue/packages/${w.pkg.id}/entry-options`, { raceDistanceId: other.body.id, entryPoolId: p.id }));
      await new Promise((r) => setTimeout(r, 800)); // the request is now blocked on the pool's lock
      await changeKind('room');
    });
    const res = await request!;
    expect([res.status, res.body.code]).toEqual([422, 'pool_wrong_kind']);
    expect(await t.prisma.packageEntryOption.count({ where: { entryPoolId: p.id } })).toBe(0);
  });

  it('the same for a room and an extra: the kind is checked after the kind change commits', async () => {
    const w = await buildWorld(admin);
    const full = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    const hotelLink = full.hotels[0].id as string;
    const room = await newPool(w, 5);
    await t.prisma.inventoryPool.update({ where: { id: room.id }, data: { kind: 'room' } });
    let r1: Promise<{ status: number; body: { code?: string } }> | undefined;
    await withPoolLocked(room.id, async (changeKind) => {
      r1 = started(admin.post(`/admin/catalogue/packages/${w.pkg.id}/hotels/${hotelLink}/rooms`, { roomType: 'single', name: { 'en-AU': 'S' }, minOccupancy: 1, maxOccupancy: 1, roomPoolId: room.id }));
      await new Promise((r) => setTimeout(r, 800));
      await changeKind('extra');
    });
    expect([(await r1!).status, (await r1!).body.code]).toEqual([422, 'pool_wrong_kind']);
    expect(await t.prisma.roomOption.count({ where: { roomPoolId: room.id } })).toBe(0);

    const extra = await newPool(w, 5);
    await t.prisma.inventoryPool.update({ where: { id: extra.id }, data: { kind: 'extra' } });
    let r2: Promise<{ status: number; body: { code?: string } }> | undefined;
    await withPoolLocked(extra.id, async (changeKind) => {
      r2 = started(admin.post(`/admin/catalogue/packages/${w.pkg.id}/extras`, { kind: 'meal', name: { 'en-AU': 'Dinner' }, pricingUnit: 'per_person', poolId: extra.id }));
      await new Promise((r) => setTimeout(r, 800));
      await changeKind('entry');
    });
    expect([(await r2!).status, (await r2!).body.code]).toEqual([422, 'pool_wrong_kind']);
    expect(await t.prisma.extra.count({ where: { poolId: extra.id } })).toBe(0);
  });

  it('a reference being added blocks a kind change and a delete until it commits, which then see it and refuse', async () => {
    const w = await buildWorld(admin);
    const other = await admin.post(`/admin/catalogue/races/${w.race.id}/distances`, { kind: 'ten_k', distanceMetres: 10000, name: { 'en-AU': 'Ten' } });
    const p = await newPool(w, 5);
    // A transaction that has read the pool the way a reference does (FOR SHARE) and inserts its reference before committing.
    let kind: Promise<{ status: number; body: { code?: string } }> | undefined;
    let del: Promise<{ status: number; body: { code?: string } }> | undefined;
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM inventory_pools WHERE id = ${p.id}::uuid FOR SHARE`;
      kind = started(admin.patch(`/admin/catalogue/pools/${p.id}`, { kind: 'room', version: p.version }));
      del = started(admin.delete(`/admin/catalogue/pools/${p.id}`));
      await new Promise((r) => setTimeout(r, 800));
      await tx.packageEntryOption.create({ data: { packageId: w.pkg.id, raceDistanceId: other.body.id, entryPoolId: p.id } });
    }, { timeout: 30_000 });
    expect([(await kind!).status, (await kind!).body.code]).toEqual([409, 'pool_in_use']);
    expect([(await del!).status, (await del!).body.code]).toEqual([409, 'pool_in_use']);
    expect(await pool(p.id)).toMatchObject({ kind: 'entry' });
  });
});
