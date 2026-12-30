// Task 16.1a: a race's catalogue of extras and packages' offers of it (plan docs/plans/16.1a-race-extras-catalogue.md).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, announceEdition, buildWorld, closeCatalogue, setSale, slug, staffClient } from '../../support/catalogue';
import type { World } from '../../support/catalogue';
import { cardFor, must, pricedWorld, publishWith, quoteBody, text } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';
import { daysFromToday, trip, yearOf } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => {
  await closeCatalogue(t);
});

type Entry = { id: string; version: number; name: Record<string, string>; pricingUnit: string; availableTo: string; archived: boolean; liveOffers: number; offers?: Array<{ extraId: string; packageId: string; withdrawn: boolean }> };
const entries = async (raceId: string, c: Client = admin) => (await must(c.get(`/admin/catalogue/races/${raceId}/extras`), 'list entries')).body as Entry[];
const entryOf = async (raceId: string, id: string) => (await entries(raceId)).find((e) => e.id === id)!;
const newEntry = async (raceId: string, over: Record<string, unknown> = {}) =>
  (await must(admin.post(`/admin/catalogue/races/${raceId}/extras`, { kind: 'excursion', name: text('Glacier walk'), description: text('Half a day on the ice.'), pricingUnit: 'per_person', ...over }), 'create entry', 201)).body as Entry;
const patchEntry = async (raceId: string, id: string, body: Record<string, unknown>) => admin.patch(`/admin/catalogue/races/${raceId}/extras/${id}`, { ...body, version: (await entryOf(raceId, id)).version });
const packageOf = async (id: string) => (await must(admin.get(`/admin/catalogue/packages/${id}`), 'package')).body;
const offer = (packageId: string, raceExtraId: string, over: Record<string, unknown> = {}) => admin.post(`/admin/catalogue/packages/${packageId}/extras`, { raceExtraId, ...over });
const offerIn = async (packageId: string, raceExtraId: string) => {
  const pkg = (await must(offer(packageId, raceExtraId), 'offer', 201)).body;
  return (pkg.extras as Array<{ id: string; raceExtraId: string }>).find((x) => x.raceExtraId === raceExtraId)!.id;
};
/** A second package in the world's edition, with the world's hotel and room. */
const secondPackage = async (w: World) => {
  const src = await packageOf(w.pkg.id);
  const pkg = (await must(admin.post(`/admin/catalogue/packages/${w.pkg.id}/duplicate`, { targetEditionId: w.edition.id, slug: slug('pkg2'), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue }), 'duplicate', 201)).body;
  expect(pkg.extras.length).toBe(src.extras.length);
  return pkg as { id: string; extras: Array<{ id: string; raceExtraId: string }> };
};
const audits = (entityId: string, action: string) => t.prisma.auditLog.count({ where: { entityId, action } });

describe('race_extras_access: reading needs race.read; writing needs race.manage and package.manage; offers need package.read', () => {
  it('refuses without the second permission and hides offers without package.read', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    const raceManageOnly = await staffClient(t, [P.raceRead, P.raceManage]);
    const raceReadOnly = await staffClient(t, [P.raceRead]);
    const packageManageOnly = await staffClient(t, [P.packageRead, P.packageManage]);
    for (const c of [raceManageOnly, raceReadOnly]) {
      expect((await c.post(`/admin/catalogue/races/${w.race.id}/extras`, { kind: 'other', name: text('x'), pricingUnit: 'per_booking' })).status).toBe(403);
      expect((await c.patch(`/admin/catalogue/races/${w.race.id}/extras/${e.id}`, { name: text('y'), version: e.version })).status).toBe(403);
    }
    expect((await packageManageOnly.get(`/admin/catalogue/races/${w.race.id}/extras`)).status).toBe(403);
    expect((await packageManageOnly.post(`/admin/catalogue/races/${w.race.id}/extras`, { kind: 'other', name: text('x'), pricingUnit: 'per_booking' })).status).toBe(403);
    const seen = await entries(w.race.id, raceReadOnly);
    expect(seen.length).toBe(2);
    expect(seen.every((x) => !('offers' in x))).toBe(true);
    expect((await entries(w.race.id)).every((x) => Array.isArray(x.offers))).toBe(true);
    expect((await entryOf(w.race.id, e.id)).name).toEqual(text('Glacier walk'));
  });
});

describe('race_extras_crud', () => {
  it('creates, edits with a version, archives and restores, with audit; another race’s entry is not found', async () => {
    const w = await buildWorld(admin, { priced: false });
    const other = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id, { kind: 'experience', availableTo: 'supporters' });
    expect(e).toMatchObject({ kind: 'experience', availableTo: 'supporters', archived: false, version: 0 });
    expect(await audits(e.id, 'catalogue.race_extra.created')).toBe(1);
    expect((await admin.patch(`/admin/catalogue/races/${w.race.id}/extras/${e.id}`, { name: text('Ice cave'), version: 7 })).body.code).toBe('version_conflict');
    expect((await must(patchEntry(w.race.id, e.id, { name: text('Ice cave') }), 'rename')).body.name).toEqual(text('Ice cave'));
    expect(await audits(e.id, 'catalogue.race_extra.updated')).toBe(1);
    // A body with the same values changes nothing.
    const same = await must(patchEntry(w.race.id, e.id, { name: text('Ice cave') }), 'same');
    expect(same.body.version).toBe(1);
    expect((await must(patchEntry(w.race.id, e.id, { archived: true }), 'archive')).body.archived).toBe(true);
    expect((await must(patchEntry(w.race.id, e.id, { archived: false }), 'restore')).body.archived).toBe(false);
    expect([await audits(e.id, 'catalogue.race_extra.archived'), await audits(e.id, 'catalogue.race_extra.restored')]).toEqual([1, 1]);
    const wrong = await admin.patch(`/admin/catalogue/races/${other.race.id}/extras/${e.id}`, { name: text('x'), version: 3 });
    expect([wrong.status, wrong.body.code]).toEqual([404, 'race_extra_not_found']);
    expect((await admin.post(`/admin/catalogue/races/${w.race.id}/extras`, { kind: 'excursion', name: text('x'), pricingUnit: 'per_person', priceMinor: '100' })).status).toBe(422);
  });
});

describe('race_extra_offers', () => {
  it('offers, refuses twice, withdraws and offers again; refuses another race’s entry and an archived one', async () => {
    const w = await buildWorld(admin, { priced: false });
    const other = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    const first = await offerIn(w.pkg.id, e.id);
    const twice = await offer(w.pkg.id, e.id);
    expect([twice.status, twice.body.code]).toEqual([409, 'extra_already_offered']);
    const pkg = await packageOf(w.pkg.id);
    const x = pkg.extras.find((y: { id: string }) => y.id === first);
    expect(x).toMatchObject({ raceExtraId: e.id, name: text('Glacier walk'), pricingUnit: 'per_person', catalogueArchived: false, mandatory: false });
    expect(await audits(first, 'catalogue.extra.created')).toBe(1);
    await must(admin.delete(`/admin/catalogue/packages/${w.pkg.id}/extras/${first}`), 'withdraw');
    const again = await offerIn(w.pkg.id, e.id);
    expect(again).not.toBe(first);
    const foreign = await offer(other.pkg.id, e.id);
    expect([foreign.status, foreign.body.code]).toEqual([422, 'race_extra_other_race']);
    const archived = await newEntry(w.race.id, { name: text('Old outing') });
    await must(patchEntry(w.race.id, archived.id, { archived: true }), 'archive');
    expect((await offer(w.pkg.id, archived.id)).body.code).toBe('race_extra_archived');
    expect((await offer(w.pkg.id, '0190f0f0-0000-7000-8000-000000000000')).status).toBe(404);
    expect((await offer(w.pkg.id, e.id, { kind: 'meal' })).status).toBe(422);
    const listed = await entryOf(w.race.id, e.id);
    expect([listed.liveOffers, listed.offers!.length, listed.offers!.filter((o) => o.withdrawn).length]).toEqual([1, 2, 1]);
  });

  it('archiving an entry in use leaves the package, its public page, quotes and bookings as they were', async () => {
    const w = await pricedWorld(admin);
    const pkg = await packageOf(w.pkg.id);
    const entryId = pkg.extras[0].raceExtraId as string;
    const pub = async () => (await must(t.http().get(`/catalogue/races/${w.race.slug}/editions/${w.edition.year}/packages/${w.pkg.slug}`), 'public')).body;
    const quote = async () => (await must(t.http().post('/pricing/quotes').set({ Origin: 'http://localhost:3000', 'X-MT-CSRF': '1' }).send(quoteBody(w, { extras: [{ extraId: w.extraId, travellerSlots: [1] }] })), 'quote')).body.totalMinor;
    const [pubBefore, totalBefore] = [await pub(), await quote()];
    await must(patchEntry(w.race.id, entryId, { archived: true }), 'archive');
    expect((await pub()).extras).toEqual(pubBefore.extras);
    expect(await quote()).toBe(totalBefore);
    expect((await packageOf(w.pkg.id)).extras[0]).toMatchObject({ id: w.extraId, catalogueArchived: true });
    await must(setSale(admin, w.pkg.id, 'closed'), 'close');
    expect((await setSale(admin, w.pkg.id, 'open')).status).toBe(200);
  });
});

describe('race_extra_changes_reach_every_offer', () => {
  it('a rename reaches every package and bumps the offers’ versions, with an audit entry per offer', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    const a = await offerIn(w.pkg.id, e.id);
    const second = await secondPackage(w);
    const b = second.extras.find((x) => x.raceExtraId === e.id)!.id;
    const versions = async () => Promise.all([[w.pkg.id, a], [second.id, b]].map(async ([p, x]) => (await packageOf(p!)).extras.find((y: { id: string }) => y.id === x)));
    const before = await versions();
    await must(patchEntry(w.race.id, e.id, { name: text('Glacier hike'), kind: 'experience', description: text('All day.') }), 'rename');
    const after = await versions();
    for (const [i, x] of after.entries()) {
      expect(x).toMatchObject({ name: text('Glacier hike'), kind: 'experience', description: text('All day.') });
      expect(x.version).toBe(before[i].version + 1);
    }
    expect([await audits(a, 'catalogue.extra.entry_changed'), await audits(b, 'catalogue.extra.entry_changed')]).toEqual([1, 1]);
  });

  it('a pricing unit change is refused when one of three packages has published prices, and nothing changes anywhere', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    await offerIn(w.pkg.id, e.id);
    const p2 = await secondPackage(w);
    const p3 = await secondPackage(w);
    const p3pkg = await packageOf(p3.id);
    const roomId = p3pkg.hotels[0].rooms[0].id;
    const rates = { ...cardFor({ roomId, extraId: p3pkg.extras[0].id, distanceId: w.distanceId }), participationRates: [], extraRates: p3pkg.extras.map((x: { id: string }) => ({ extraId: x.id, amountMinor: '5000' })) };
    await publishWith(admin, p3.id, rates);
    const before = await Promise.all([w.pkg.id, p2.id, p3.id].map(packageOf));
    const refused = await patchEntry(w.race.id, e.id, { pricingUnit: 'per_booking' });
    expect([refused.status, refused.body.code]).toEqual([409, 'extra_has_rates']);
    expect(await Promise.all([w.pkg.id, p2.id, p3.id].map(packageOf))).toEqual(before);
    expect((await entryOf(w.race.id, e.id)).pricingUnit).toBe('per_person');
    // Unpriced and unbooked: free to change, and every offer follows.
    const free = await newEntry(w.race.id, { name: text('Free walk') });
    await offerIn(w.pkg.id, free.id);
    await must(patchEntry(w.race.id, free.id, { pricingUnit: 'per_booking', availableTo: 'runners' }), 'unit');
    expect((await packageOf(w.pkg.id)).extras.find((x: { raceExtraId: string }) => x.raceExtraId === free.id)).toMatchObject({ pricingUnit: 'per_booking', availableTo: 'runners' });
  });
});

describe('legacy package routes (until task 16.1b)', () => {
  it('an inline extra creates its own entry; a PATCH forwards catalogue fields only while no other offer uses the entry', async () => {
    const w = await buildWorld(admin, { priced: false });
    const pkg = await packageOf(w.pkg.id);
    const own = pkg.extras[0];
    const all = await entries(w.race.id);
    expect(all.map((x) => x.id)).toEqual([own.raceExtraId]);
    await must(admin.post(`/admin/catalogue/packages/${w.pkg.id}/extras`, { kind: 'excursion', name: text('City tour'), pricingUnit: 'per_person' }), 'same again', 201);
    expect((await entries(w.race.id)).length).toBe(2);
    const renamed = await must(admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${own.id}`, { name: text('Harbour tour'), mandatory: true, version: own.version }), 'rename');
    expect(renamed.body.extras.find((x: { id: string }) => x.id === own.id)).toMatchObject({ name: text('Harbour tour'), mandatory: true });
    expect((await entryOf(w.race.id, own.raceExtraId)).name).toEqual(text('Harbour tour'));
    const second = await secondPackage(w);
    const fresh = (await packageOf(w.pkg.id)).extras.find((x: { id: string }) => x.id === own.id);
    const shared = await admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${own.id}`, { name: text('Bay tour'), version: fresh.version });
    expect([shared.status, shared.body.code]).toEqual([409, 'race_extra_shared']);
    // Same values: nothing to forward, so no 409; offer fields still change.
    await must(admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${own.id}`, { name: text('Harbour tour'), pricingUnit: 'per_person', maxPerBooking: 2, version: fresh.version }), 'same values');
    expect((await packageOf(second.id)).extras.find((x: { raceExtraId: string }) => x.raceExtraId === own.raceExtraId).name).toEqual(text('Harbour tour'));
  });

  it('duplicating a package keeps its offers of the same entries, archived ones included', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    await offerIn(w.pkg.id, e.id);
    await must(patchEntry(w.race.id, e.id, { archived: true }), 'archive');
    const edition = (await must(admin.post(`/admin/catalogue/races/${w.race.id}/editions`, { year: yearOf(daysFromToday(538)), startDate: daysFromToday(538), endDate: daysFromToday(538), dateStatus: 'confirmed' }), 'edition', 201)).body;
    const copy = (await must(admin.post(`/admin/catalogue/packages/${w.pkg.id}/duplicate`, { targetEditionId: edition.id, slug: slug('copy'), checkInDate: daysFromToday(536), checkOutDate: daysFromToday(539), balanceDueDate: daysFromToday(475) }), 'duplicate', 201)).body;
    const src = await packageOf(w.pkg.id);
    expect(copy.extras.map((x: { raceExtraId: string }) => x.raceExtraId).sort()).toEqual(src.extras.map((x: { raceExtraId: string }) => x.raceExtraId).sort());
    expect(copy.extras.find((x: { raceExtraId: string }) => x.raceExtraId === e.id)).toMatchObject({ catalogueArchived: true, name: text('Glacier walk') });
  });
});

describe('race_extras_db_guards (as the application role)', () => {
  const app = () => new pg.Client({ connectionString: process.env.DATABASE_URL });
  const run = async (q: string, ...params: unknown[]) => {
    const c = app();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(q, params);
    } finally {
      await c.query('ROLLBACK');
      await c.end();
    }
  };

  it('refuses a copy that differs, an offer of another race, an offer that moves and a package or edition moved across races', async () => {
    const w = await buildWorld(admin, { priced: false });
    const other = await buildWorld(admin, { priced: false });
    const x = (await packageOf(w.pkg.id)).extras[0];
    const foreign = (await packageOf(other.pkg.id)).extras[0];
    await expect(run(`UPDATE extras SET name = '{"en-AU":"Other"}' WHERE id = $1::uuid`, x.id)).rejects.toThrow(/extra_copy_mismatch/);
    await expect(run(`UPDATE extras SET "pricingUnit" = 'per_booking' WHERE id = $1::uuid`, x.id)).rejects.toThrow(/extra_copy_mismatch/);
    await expect(run(`UPDATE extras SET "raceExtraId" = $2::uuid WHERE id = $1::uuid`, x.id, foreign.raceExtraId)).rejects.toThrow(/extra_offer_immutable/);
    await expect(run(`UPDATE extras SET "packageId" = $2::uuid WHERE id = $1::uuid`, x.id, other.pkg.id)).rejects.toThrow(/extra_offer_immutable/);
    await expect(run(
      `INSERT INTO extras (id, "packageId", "raceExtraId", kind, name, description, "pricingUnit", "availableTo", "updatedAt") SELECT gen_random_uuid(), $1::uuid, r.id, r.kind, r.name, r.description, r."pricingUnit", r."availableTo", now() FROM race_extras r WHERE r.id = $2::uuid`,
      w.pkg.id, foreign.raceExtraId,
    )).rejects.toThrow(/extra_other_race/);
    await expect(run(`UPDATE packages SET "editionId" = $2::uuid WHERE id = $1::uuid`, w.pkg.id, other.edition.id)).rejects.toThrow(/extra_other_race/);
    await expect(run(`UPDATE race_editions SET "raceId" = $2::uuid WHERE id = $1::uuid`, w.edition.id, other.race.id)).rejects.toThrow(/extra_other_race/);
    await expect(run(`UPDATE race_extras SET "raceId" = $2::uuid WHERE id = $1::uuid`, x.raceExtraId, other.race.id)).rejects.toThrow(/race_extra_race_immutable/);
    // A second live offer of the same entry in one package.
    await expect(run(
      `INSERT INTO extras (id, "packageId", "raceExtraId", kind, name, description, "pricingUnit", "availableTo", "updatedAt") SELECT gen_random_uuid(), $1::uuid, r.id, r.kind, r.name, r.description, r."pricingUnit", r."availableTo", now() FROM race_extras r WHERE r.id = $2::uuid`,
      w.pkg.id, x.raceExtraId,
    )).rejects.toThrow(/extras_package_race_extra_live_key/);
  });
});

describe('race_extras_concurrency (two connections)', () => {
  const holdOpen = async (q: string, ...params: unknown[]) => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    await c.query('BEGIN');
    await c.query(q, params);
    return { commit: async () => { await c.query('COMMIT'); await c.end(); } };
  };
  const waitsForLock = async () => {
    for (let i = 0; i < 100; i++) {
      const r = await t.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_locks WHERE NOT granted`;
      if (r[0]!.n > 0n) return;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error('the offer never waited for the entry');
  };

  it('an offer made while a rename is open waits and copies the new name', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    const tx = await holdOpen(`UPDATE race_extras SET name = '{"en-AU":"Renamed"}', version = version + 1 WHERE id = $1::uuid`, e.id);
    const pending = offer(w.pkg.id, e.id).then((r) => r);
    await waitsForLock();
    await tx.commit();
    const res = await pending;
    expect(res.status).toBe(201);
    expect(res.body.extras.find((x: { raceExtraId: string }) => x.raceExtraId === e.id).name).toEqual({ 'en-AU': 'Renamed' });
  });

  it('an offer made while an archive is open waits and is refused', async () => {
    const w = await buildWorld(admin, { priced: false });
    const e = await newEntry(w.race.id);
    const tx = await holdOpen(`UPDATE race_extras SET "archivedAt" = now(), version = version + 1 WHERE id = $1::uuid`, e.id);
    const pending = offer(w.pkg.id, e.id).then((r) => r);
    await waitsForLock();
    await tx.commit();
    const res = await pending;
    expect([res.status, res.body.code]).toEqual([409, 'race_extra_archived']);
  });
});

describe('race_extras_pricing_equality: an offer from the catalogue prices exactly like the inline extra it replaces', () => {
  let legacy: PricedWorld;
  let fromCatalogue: PricedWorld & { offerId: string };
  beforeAll(async () => {
    legacy = await pricedWorld(admin);
    // Same world, but its extra is offered from a catalogue entry created in the race, with the same rates.
    const w = await buildWorld(admin, { priced: false });
    await must(admin.put(`/admin/catalogue/packages/${w.pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] }), 'participation');
    const inline = (await packageOf(w.pkg.id)).extras[0];
    await must(admin.delete(`/admin/catalogue/packages/${w.pkg.id}/extras/${inline.id}`), 'withdraw inline');
    const e = await newEntry(w.race.id, { name: text('City tour'), description: {} });
    const offerId = await offerIn(w.pkg.id, e.id);
    const pkg = await packageOf(w.pkg.id);
    const roomId = pkg.hotels[0].rooms[0].id as string;
    const rates = cardFor({ roomId, extraId: offerId, distanceId: w.distanceId });
    const versionId = await publishWith(admin, w.pkg.id, rates);
    await must(admin.post(`/admin/catalogue/races/${w.race.id}/status`, { status: 'published', version: w.race.version }), 'publish race');
    await must(announceEdition(admin, w.edition.id), 'announce edition');
    await must(setSale(admin, w.pkg.id, 'open'), 'open');
    fromCatalogue = { ...w, roomId, extraId: offerId, versionId, rates, offerId };
  });

  const runner = (w: PricedWorld) => ({ participationType: 'runner_with_entry', raceDistanceId: w.distanceId });
  const supporter = { participationType: 'supporter' };
  const rows: Array<[string, (w: PricedWorld) => Record<string, unknown>]> = [
    ['occupancy 1, runner, no extra', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w)] }] })],
    ['occupancy 2, runner and supporter, the tour for the runner', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w), supporter] }], extras: [{ extraId: w.extraId, travellerSlots: [1] }] })],
    ['occupancy 2, the tour for both', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w), supporter] }], extras: [{ extraId: w.extraId, travellerSlots: [1, 2] }] })],
    ['two rooms (occupancy 3 in total), the tour for everyone', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w), supporter] }, { roomOptionId: w.roomId, travellers: [supporter] }], extras: [{ extraId: w.extraId, travellerSlots: [1, 2, 3] }] })],
    ['two rooms (occupancy 4 in total), extra nights refused the same way', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w), supporter] }, { roomOptionId: w.roomId, travellers: [supporter, supporter] }], extraNightsAfter: 1, extras: [{ extraId: w.extraId, travellerSlots: [2, 4] }] })],
    ['supporters only, the tour for one', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [supporter] }], extras: [{ extraId: w.extraId, travellerSlots: [1] }] })],
    ['a promo code that does not exist', (w) => ({ rooms: [{ roomOptionId: w.roomId, travellers: [runner(w)] }], promoCode: 'NOPE2027' })],
  ];
  it.each(rows)('%s', async (_name, body) => {
    const q = async (w: PricedWorld) => {
      const r = await t.http().post('/pricing/quotes').set({ Origin: 'http://localhost:3000', 'X-MT-CSRF': '1' }).send({ packageId: w.pkg.id, ...body(w) });
      return { status: r.status, code: r.body.code, total: r.body.totalMinor, subtotals: r.body.subtotals };
    };
    expect(await q(fromCatalogue)).toEqual(await q(legacy));
  });
});
