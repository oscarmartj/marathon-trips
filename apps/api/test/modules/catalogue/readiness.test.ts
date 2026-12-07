import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import {
  Client, P, World, buildWorld, closeCatalogue, driveTo, givePackageTravellers, makeOpenable, packageBody, pricePackageFully, setSale, slug, staffClient,
} from '../../support/catalogue';
import { pricedWorld, quoteBody } from '../../support/pricing';

// Task 16.3 (plan docs/plans/16.3-package-setup-steps.md): GET /admin/catalogue/packages/:id/readiness and the move to
// `open` apply one rule. Every row is checked through both, so they cannot diverge.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
let w: World;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
  w = await buildWorld(admin, { priced: false });
});
afterAll(async () => {
  await closeCatalogue(t);
});

const ok = async <T extends { status: number; body: unknown }>(r: Promise<T> | T, what: string): Promise<T> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};
const readiness = async (id: string) => (await ok(admin.get(`/admin/catalogue/packages/${id}/readiness`), 'readiness')).body;
const fresh = async (over: Record<string, unknown> = {}) => (await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, packageBody(over)), 'package')).body.id as string;
const pool = async (kind: 'entry' | 'room', capacity: number) => (await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/pools`, { kind, label: `${kind} ${slug('p')}`, capacity }), 'pool')).body.id as string;
const participation = (id: string, types: string[]) => ok(admin.put(`/admin/catalogue/packages/${id}/participation`, { types }), 'participation');
const addRoom = async (id: string, roomPoolId: string) => {
  const hotel = (await ok(admin.post('/admin/catalogue/hotels', { name: `Hotel ${slug('h')}`, address: '1 Main Street', city: 'Brisbane', countryCode: 'AU', starRating: 3 }), 'hotel')).body;
  const linked = (await ok(admin.post(`/admin/catalogue/packages/${id}/hotels`, { hotelId: hotel.id }), 'link')).body;
  return ok(admin.post(`/admin/catalogue/packages/${id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: { 'en-AU': 'Double' }, minOccupancy: 1, maxOccupancy: 2, roomPoolId }), 'room');
};
const addEntry = (id: string, entryPoolId: string) => ok(admin.post(`/admin/catalogue/packages/${id}/entry-options`, { raceDistanceId: w.distanceId, entryPoolId }), 'entry');

/** Each row builds a draft package and says what readiness must list, in order. */
const rows: Array<[string, () => Promise<string>, string[]]> = [
  ['a bare package (deposit only)', () => fresh(), ['no_current_price_version', 'no_participation', 'no_room']],
  ['no deposit either', () => fresh({ deposit: undefined }), ['deposit_not_configured', 'no_current_price_version', 'no_participation', 'no_room']],
  ['runners with entry and no entry option', async () => {
    const id = await fresh();
    await addRoom(id, w.roomPoolId);
    await participation(id, ['runner_with_entry']);
    await pricePackageFully(admin, id);
    return id;
  }, ['entries_missing']],
  ['entries on a pool of capacity 0', async () => {
    const id = await fresh();
    await addRoom(id, w.roomPoolId);
    await addEntry(id, await pool('entry', 0));
    await participation(id, ['runner_with_entry']);
    await pricePackageFully(admin, id);
    return id;
  }, ['entry_stock_empty']],
  ['rooms on a pool of capacity 0', async () => {
    const id = await fresh();
    await addRoom(id, await pool('room', 0));
    await participation(id, ['supporter']);
    await pricePackageFully(admin, id);
    return id;
  }, ['room_stock_empty']],
  ['prices in force no longer cover a new extra', async () => {
    const id = await fresh();
    await makeOpenable(admin, id, w);
    await pricePackageFully(admin, id);
    await ok(admin.post(`/admin/catalogue/packages/${id}/extras`, { kind: 'meal', name: { 'en-AU': 'Pasta night' }, pricingUnit: 'per_person' }), 'extra');
    return id;
  }, ['price_version_incomplete']],
  ['everything set', async () => {
    const id = await fresh();
    await makeOpenable(admin, id, w);
    await pricePackageFully(admin, id);
    return id;
  }, []],
];

describe('readiness and the move to open apply one rule', () => {
  it.each(rows)('%s', async (_name, build, codes) => {
    const id = await build();
    const r = await readiness(id);
    expect(r.missing.map((m: { code: string }) => m.code)).toEqual(codes);
    expect(r).toMatchObject({ packageId: id, saleStatus: 'draft', ready: codes.length === 0, canOpenNow: codes.length === 0 });
    expect(JSON.stringify(r)).not.toMatch(/Minor|capacity/); // no amounts, no stock numbers
    const res = await setSale(admin, id, 'open');
    if (codes.length === 0) {
      expect(res.status).toBe(200);
      expect((await readiness(id)).steps.publish).toBe('done');
    } else {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(codes[0]);
      expect(res.body.missing).toEqual(codes);
      expect((await admin.get(`/admin/catalogue/packages/${id}`)).body.saleStatus).toBe('draft');
    }
  });

  it('step states come from the API', async () => {
    const id = await fresh();
    expect((await readiness(id)).steps).toEqual({ details: 'todo', entries: 'not_needed', hotels: 'todo', extras: 'optional', prices: 'todo', deposit: 'done', publish: 'todo' });
    await makeOpenable(admin, id, w);
    await pricePackageFully(admin, id);
    expect((await readiness(id)).steps).toEqual({ details: 'done', entries: 'not_needed', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' });
  });

  it('coming soon still needs none of it', async () => {
    const id = await fresh();
    expect((await setSale(admin, id, 'coming_soon')).status).toBe(200);
    expect((await readiness(id)).canOpenNow).toBe(false);
  });

  it.each(['waitlist', 'sold_out', 'closed'])('reopening from %s follows the same rule', async (from) => {
    const id = await fresh();
    await makeOpenable(admin, id, w);
    await pricePackageFully(admin, id);
    await driveTo(admin, id, from);
    const before = await readiness(id);
    expect(before.ready).toBe(true);
    // A new extra its prices do not cover: the live package refuses it (on sale), so take a closed one to show the gate.
    if (from === 'closed') {
      await ok(admin.post(`/admin/catalogue/packages/${id}/extras`, { kind: 'meal', name: { 'en-AU': 'Dinner' }, pricingUnit: 'per_person' }), 'extra');
      const r = await readiness(id);
      expect(r.missing.map((m: { code: string }) => m.code)).toEqual(['price_version_incomplete']);
      expect(r.canOpenNow).toBe(false);
      const res = await setSale(admin, id, 'open');
      expect([res.status, res.body.code, res.body.missing]).toEqual([409, 'price_version_incomplete', ['price_version_incomplete']]);
      await pricePackageFully(admin, id);
    }
    expect((await readiness(id)).canOpenNow).toBe(true);
    expect((await setSale(admin, id, 'open')).status).toBe(200);
  });

  it('an open package cannot drop who can book it or its entries (same rule while on sale)', async () => {
    const id = await fresh();
    await makeOpenable(admin, id, w);
    await driveTo(admin, id, 'open');
    const res = await admin.put(`/admin/catalogue/packages/${id}/participation`, { types: [] });
    expect([res.status, res.body.code]).toEqual([409, 'no_participation']);
  });

  // Plan review round 1 and code review round 1: a package on sale keeps what opening needs, by the same rule (the
  // deviation from the plan's "recheckOnSale unchanged", made for the concurrency criterion). Removing the last room of
  // a package on sale is in practice refused earlier by pricing (room_has_rates), so it is not a row here.
  it('an open package offering runners with entry cannot lose its last entry: 409 entries_missing', async () => {
    const id = await fresh();
    await addRoom(id, w.roomPoolId);
    await addEntry(id, w.entryPoolId);
    await participation(id, ['runner_with_entry']);
    await pricePackageFully(admin, id);
    await driveTo(admin, id, 'open');
    const entryId = (await admin.get(`/admin/catalogue/packages/${id}`)).body.entryOptions[0].id as string;
    const res = await admin.delete(`/admin/catalogue/packages/${id}/entry-options/${entryId}`);
    expect([res.status, res.body.code]).toEqual([409, 'entries_missing']);
    expect((await admin.get(`/admin/catalogue/packages/${id}`)).body.entryOptions).toHaveLength(1);
  });

  it.each(['open', 'sold_out'])('stock at 0 everywhere is not a setup error on a package that is %s: other changes still go through', async (status) => {
    const id = await fresh();
    const roomPool = await pool('room', 5);
    const entryPool = await pool('entry', 5);
    await addRoom(id, roomPool);
    await addEntry(id, entryPool);
    await participation(id, ['runner_with_entry']);
    await ok(admin.post(`/admin/catalogue/packages/${id}/extras`, { kind: 'meal', name: { 'en-AU': 'Pasta night' }, pricingUnit: 'per_person' }), 'extra');
    await pricePackageFully(admin, id);
    await driveTo(admin, id, status);
    for (const poolId of [roomPool, entryPool]) {
      const v = (await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: poolId } })).version;
      await ok(admin.patch(`/admin/catalogue/pools/${poolId}`, { capacity: 0, version: v }), 'capacity 0');
    }
    const codes = (await readiness(id)).missing.map((m: { code: string }) => m.code);
    expect(codes).toEqual(['entry_stock_empty', 'room_stock_empty']);
    const pkg = (await admin.get(`/admin/catalogue/packages/${id}`)).body;
    expect((await admin.patch(`/admin/catalogue/packages/${id}`, { maxTravellers: 3, version: pkg.version })).status).toBe(200);
    // Changing an offered extra reruns the same check. (Adding a new extra to a package on sale is refused by pricing,
    // which has no price for it yet, so the change used here is an update.)
    const extra = (await admin.get(`/admin/catalogue/packages/${id}`)).body.extras[0];
    expect((await admin.patch(`/admin/catalogue/packages/${id}/extras/${extra.id}`, { maxPerBooking: 3, version: extra.version })).status).toBe(200);
    expect((await admin.put(`/admin/catalogue/packages/${id}/participation`, { types: ['runner_with_entry'] })).status).toBe(200);
  });

  it('404 for a package that does not exist; read permission is enough; nothing without it', async () => {
    expect((await admin.get('/admin/catalogue/packages/00000000-0000-4000-8000-000000000000/readiness')).status).toBe(404);
    const reader = await staffClient(t, [P.packageRead]);
    expect((await reader.get(`/admin/catalogue/packages/${w.pkg.id}/readiness`)).status).toBe(200);
    const nobody = await staffClient(t, [P.raceRead]);
    expect((await nobody.get(`/admin/catalogue/packages/${w.pkg.id}/readiness`)).status).toBe(403);
  });
});

describe('concurrency: the package never ends open without what opening needs', () => {
  const settle = async (id: string, change: () => Promise<{ status: number }>) => {
    const v = (await admin.get(`/admin/catalogue/packages/${id}`)).body.version;
    await Promise.all([setSale(admin, id, 'open', v), change()]);
    const pkg = (await admin.get(`/admin/catalogue/packages/${id}`)).body;
    return pkg;
  };

  it('open in parallel with emptying who can book it', async () => {
    for (let i = 0; i < 4; i++) {
      const id = await fresh();
      await makeOpenable(admin, id, w);
      await pricePackageFully(admin, id);
      const pkg = await settle(id, () => admin.put(`/admin/catalogue/packages/${id}/participation`, { types: [] }));
      const kinds = pkg.participationOptions.filter((o: { enabled: boolean }) => o.enabled).length;
      expect(pkg.saleStatus === 'open' && kinds === 0, `round ${i}`).toBe(false);
    }
  });

  it('open in parallel with removing the last room', async () => {
    for (let i = 0; i < 4; i++) {
      const id = await fresh();
      await addRoom(id, w.roomPoolId);
      await givePackageTravellers(admin, id);
      await pricePackageFully(admin, id);
      // Whichever wins the package lock, the other sees its result: the removal is refused once rates or an open
      // package depend on the room, and opening is refused once the room is gone.
      const roomId = (await admin.get(`/admin/catalogue/packages/${id}`)).body.hotels[0].rooms[0].id as string;
      const pkg = await settle(id, () => admin.delete(`/admin/catalogue/packages/${id}/rooms/${roomId}`));
      const rooms = pkg.hotels.flatMap((h: { rooms: unknown[] }) => h.rooms).length;
      expect(pkg.saleStatus === 'open' && rooms === 0, `round ${i}`).toBe(false);
    }
  });
});

describe('the public quote does not move while the package page edits a draft', () => {
  it('creating a draft (copy of the prices in force) and changing its rates leaves the public quote identical', async () => {
    const pw = await pricedWorld(admin);
    const quote = async () => {
      const { computedAt: _at, ...rest } = (await ok(t.http().post('/pricing/quotes').set(STATE_HEADERS).send(quoteBody(pw)), 'quote')).body;
      return { body: rest };
    };
    const before = (await quote()).body;
    const list = (await admin.get(`/admin/pricing/packages/${pw.pkg.id}/price-versions`)).body;
    const draft = (await ok(admin.post(`/admin/pricing/packages/${pw.pkg.id}/price-versions`, { label: 'Prices from package setup', copyCurrent: true }), 'draft')).body;
    expect(draft.status).toBe('draft');
    expect((await quote()).body).toEqual(before);
    const doubled = { ...pw.rates, roomRates: pw.rates.roomRates.map((r) => ({ ...r, pricePerPersonMinor: String(BigInt(r.pricePerPersonMinor) * 2n) })) };
    await ok(admin.put(`/admin/pricing/price-versions/${draft.id}/rates`, { version: draft.version, ...doubled }), 'rates');
    expect((await quote()).body).toEqual(before);
    expect((await admin.get(`/admin/pricing/packages/${pw.pkg.id}/price-versions`)).body.currentId).toBe(list.currentId);
  });
});
