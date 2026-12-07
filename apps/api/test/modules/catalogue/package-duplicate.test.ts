// Task 16.4: duplicate a package within its own edition or into another edition of the same race
// (plan docs/plans/16.4-duplicate-package.md).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, buildWorld, closeCatalogue, driveTo, slug, staffClient } from '../../support/catalogue';
import type { World } from '../../support/catalogue';
import { must } from '../../support/pricing';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => {
  await closeCatalogue(t);
});

const base = '/admin/catalogue';
const text = (s: string) => ({ 'en-AU': s });
const pkgOf = async (id: string) => (await must(admin.get(`${base}/packages/${id}`), 'package')).body;
const dup = (id: string, body: Record<string, unknown> = {}, c: Client = admin) => c.post(`${base}/packages/${id}/duplicate`, body);
const versionsOf = (packageId: string) => t.prisma.priceVersion.findMany({ where: { packageId }, orderBy: { createdAt: 'asc' } });
const ratesOf = async (versionId: string) => ({
  rooms: await t.prisma.roomRate.findMany({ where: { priceVersionId: versionId } }),
  participation: await t.prisma.participationRate.findMany({ where: { priceVersionId: versionId } }),
  extras: await t.prisma.extraRate.findMany({ where: { priceVersionId: versionId } }),
});
const nextEdition = async (w: World, year: number) => (await must(admin.post(`${base}/races/${w.race.id}/editions`, { year }), 'edition', 201)).body as { id: string };

describe('duplicate a package within the same edition', () => {
  it('copies every part as a draft with an automatic slug and name, and a new draft price version; the original does not change', async () => {
    const w = await buildWorld(admin);
    await must(admin.put(`${base}/packages/${w.pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] }), 'participation');
    const before = await pkgOf(w.pkg.id);
    const sourceVersions = await versionsOf(w.pkg.id);
    expect(sourceVersions.map((v) => v.status)).toEqual(['published']);
    const poolsBefore = await t.prisma.inventoryPool.count({ where: { editionId: w.edition.id } });

    const res = await dup(w.pkg.id, { reason: 'Second option' });
    expect(res.status).toBe(201);
    const copy = res.body;
    expect(copy).toMatchObject({
      editionId: w.edition.id, saleStatus: 'draft', version: 0, publishedAt: null, slug: `${before.slug}-copy`, checkInDate: before.checkInDate, checkOutDate: before.checkOutDate,
      balanceDueDate: before.balanceDueDate, deposit: before.deposit, maxTravellers: before.maxTravellers, currency: before.currency, includes: before.includes, excludes: before.excludes, instantBooking: false,
    });
    expect(copy.name).toEqual(Object.fromEntries(Object.entries(before.name as Record<string, string>).map(([k, v]) => [k, `${v} (copy)`])));
    expect(copy.participationOptions.map((o: { type: string }) => o.type).sort()).toEqual(['runner_with_entry', 'supporter']);
    expect(copy.entryOptions).toHaveLength(1);
    expect(copy.hotels).toHaveLength(1);
    expect(copy.hotels[0].rooms).toHaveLength(1);
    expect(copy.hotels[0].rooms[0].id).not.toBe(before.hotels[0].rooms[0].id);
    expect(copy.extras).toHaveLength(1);
    expect(copy.extras[0]).toMatchObject({ raceExtraId: before.extras[0].raceExtraId, name: before.extras[0].name });
    expect(copy.extras[0].id).not.toBe(before.extras[0].id);

    // The same edition: the stock is the original's, no capacity is invented.
    expect(copy.entryOptions[0].entryPoolId).toBe(w.entryPoolId);
    expect(copy.hotels[0].rooms[0].roomPoolId).toBe(w.roomPoolId);
    expect(await t.prisma.inventoryPool.count({ where: { editionId: w.edition.id } })).toBe(poolsBefore);

    // Prices: one new DRAFT, the rates on the copy's own room and extra, the same amounts; nothing published.
    const versions = await versionsOf(copy.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ status: 'draft', publishedAt: null, validFrom: null, pricedTerms: null });
    expect(versions[0]!.label).toMatch(/^Copy of /);
    const [src, mine] = [await ratesOf(sourceVersions[0]!.id), await ratesOf(versions[0]!.id)];
    expect(mine.rooms.map((r) => [r.roomOptionId, r.occupancy, r.pricePerPersonMinor, r.extraNightPerPersonMinor])).toEqual(
      src.rooms.map((r) => [copy.hotels[0].rooms[0].id, r.occupancy, r.pricePerPersonMinor, r.extraNightPerPersonMinor]),
    );
    expect(mine.extras.map((r) => [r.extraId, r.amountMinor])).toEqual(src.extras.map((r) => [copy.extras[0].id, r.amountMinor]));
    expect(mine.participation.map((r) => [r.participationType, r.raceDistanceId, r.amountPerPersonMinor]).sort()).toEqual(
      src.participation.map((r) => [r.participationType, r.raceDistanceId, r.amountPerPersonMinor]).sort(),
    );
    // The original, its versions and its rates are untouched.
    expect(await pkgOf(w.pkg.id)).toEqual(before);
    expect(await versionsOf(w.pkg.id)).toEqual(sourceVersions);
    expect((await ratesOf(sourceVersions[0]!.id)).rooms).toEqual(src.rooms);
    // Audit: the package and the price version.
    expect(await t.prisma.auditLog.count({ where: { action: 'catalogue.package.duplicated', entityId: copy.id } })).toBe(1);
    expect(await t.prisma.auditLog.count({ where: { action: 'pricing.price_version.created', entityId: versions[0]!.id } })).toBe(1);
  });

  it('never copies bookings, quotes or the sale status: an open package copies as a draft', async () => {
    const w = await buildWorld(admin);
    await driveTo(admin, w.pkg.id, 'open');
    const copy = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    expect(copy.saleStatus).toBe('draft');
    expect(copy.publishedAt).toBeNull();
    expect(await t.prisma.booking.count({ where: { packageId: copy.id } })).toBe(0);
    expect((await pkgOf(w.pkg.id)).saleStatus).toBe('open');
  });

  it('gives each further copy the next free slug; a given slug that is taken is 409 and nothing is left behind', async () => {
    const w = await buildWorld(admin);
    const slugs = [] as string[];
    for (let i = 0; i < 3; i++) slugs.push((await must(dup(w.pkg.id), 'duplicate', 201)).body.slug);
    expect(slugs).toEqual([`${w.pkg.slug}-copy`, `${w.pkg.slug}-copy-2`, `${w.pkg.slug}-copy-3`]);
    const count = () => t.prisma.package.count({ where: { editionId: w.edition.id } });
    const versions = () => t.prisma.priceVersion.count();
    const [packages, priceVersions] = [await count(), await versions()];
    const taken = await dup(w.pkg.id, { slug: w.pkg.slug });
    expect([taken.status, taken.body.code]).toEqual([409, 'package_slug_taken']);
    expect([await count(), await versions()]).toEqual([packages, priceVersions]);
    const named = await dup(w.pkg.id, { slug: slug('mine'), name: text('Weekend, twin share') });
    expect([named.status, named.body.name]).toEqual([201, text('Weekend, twin share')]);
  });

  it('copies the version in force; with only a draft it copies the draft; with none it makes none', async () => {
    const w = await buildWorld(admin, { priced: false });
    // No price version at all.
    const bare = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    expect(await versionsOf(bare.id)).toHaveLength(0);
    // Only a draft.
    const draft = (await must(admin.post(`/admin/pricing/packages/${w.pkg.id}/price-versions`, { label: 'Working prices' }), 'draft', 201)).body;
    const room = (await pkgOf(w.pkg.id)).hotels[0].rooms[0].id;
    await must(admin.put(`/admin/pricing/price-versions/${draft.id}/rates`, { version: draft.version, roomRates: [{ roomOptionId: room, occupancy: 1, pricePerPersonMinor: '70000', extraNightPerPersonMinor: '9000' }], participationRates: [], extraRates: [] }), 'rates');
    const fromDraft = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    const [v] = await versionsOf(fromDraft.id);
    expect([v!.status, v!.label]).toEqual(['draft', 'Copy of Working prices']);
    expect((await ratesOf(v!.id)).rooms.map((r) => String(r.pricePerPersonMinor))).toEqual(['70000']);
  });

  it('two copies at once with the same slug: one 201, one 409, one package', async () => {
    const w = await buildWorld(admin);
    const same = slug('race');
    const results = await Promise.all([dup(w.pkg.id, { slug: same }), dup(w.pkg.id, { slug: same })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await t.prisma.package.count({ where: { editionId: w.edition.id, slug: same } })).toBe(1);
    // Only one price version was made for it.
    const winner = results.find((r) => r.status === 201)!.body;
    expect(await versionsOf(winner.id)).toHaveLength(1);
  });

  it('two automatic copies at once never leave half a package', async () => {
    const w = await buildWorld(admin);
    const results = await Promise.all([dup(w.pkg.id), dup(w.pkg.id)]);
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const made = results.filter((r) => r.status === 201).map((r) => r.body.id as string);
    expect(made.length).toBeGreaterThanOrEqual(1);
    const copies = await t.prisma.package.findMany({ where: { editionId: w.edition.id, id: { not: w.pkg.id } }, include: { hotels: { include: { rooms: true } }, extras: true, priceVersions: true } });
    expect(copies.map((c) => c.id).sort()).toEqual([...made].sort());
    for (const c of copies) expect([c.hotels.length, c.hotels[0]!.rooms.length, c.extras.length, c.priceVersions.length]).toEqual([1, 1, 1, 1]);
  });
});

describe('duplicate a package into another edition', () => {
  it('needs dates, keeps the race, and creates its own empty stock', async () => {
    const w = await buildWorld(admin);
    const next = await nextEdition(w, 2028);
    const noDates = await dup(w.pkg.id, { targetEditionId: next.id });
    expect([noDates.status, noDates.body.code]).toEqual([422, 'duplicate_dates_required']);
    const ok = await dup(w.pkg.id, { targetEditionId: next.id, checkInDate: '2028-06-16', checkOutDate: '2028-06-19', balanceDueDate: '2028-04-16' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ editionId: next.id, saleStatus: 'draft', slug: `${w.pkg.slug}-copy`, checkInDate: '2028-06-16' });
    expect(ok.body.entryOptions[0].entryPoolId).not.toBe(w.entryPoolId);
    expect(await t.prisma.inventoryPool.count({ where: { editionId: next.id } })).toBe(3);
    expect(await versionsOf(ok.body.id)).toHaveLength(1);
  });
});

describe('duplicate package: failures leave nothing behind', () => {
  it('refuses another race, missing records, bad dates and unknown fields', async () => {
    const w = await buildWorld(admin);
    const other = await buildWorld(admin);
    const packages = () => t.prisma.package.count();
    const versions = () => t.prisma.priceVersion.count();
    const pools = () => t.prisma.inventoryPool.count();
    const start = [await packages(), await versions(), await pools()];

    const wrongRace = await dup(w.pkg.id, { targetEditionId: other.edition.id, checkInDate: '2028-06-16', checkOutDate: '2028-06-19', balanceDueDate: '2028-04-16' });
    expect([wrongRace.status, wrongRace.body.code]).toEqual([422, 'duplicate_other_race']);
    expect((await dup(w.pkg.id, { targetEditionId: crypto.randomUUID() })).status).toBe(404);
    expect((await dup(crypto.randomUUID())).status).toBe(404);
    const dates = await dup(w.pkg.id, { checkOutDate: '2020-01-01' });
    expect([dates.status, dates.body.code]).toEqual([422, 'package_dates_invalid']);
    const balance = await dup(w.pkg.id, { balanceDueDate: '2099-01-01' });
    expect([balance.status, balance.body.code]).toEqual([422, 'balance_due_after_check_in']);
    expect((await dup(w.pkg.id, { slug: 'Not A Slug' })).status).toBe(422);
    expect((await dup(w.pkg.id, { saleStatus: 'open' })).status).toBe(422);
    expect([await packages(), await versions(), await pools()]).toEqual(start);
  });

  it('needs package.manage, as creating a package does', async () => {
    const w = await buildWorld(admin);
    const readOnly = await staffClient(t, [P.packageRead]);
    const raceManageOnly = await staffClient(t, [P.raceRead, P.raceManage]);
    const none = await staffClient(t, []);
    const manage = await staffClient(t, [P.packageRead, P.packageManage]);
    const packages = () => t.prisma.package.count({ where: { editionId: w.edition.id } });
    const start = await packages();
    for (const c of [readOnly, raceManageOnly, none]) expect((await dup(w.pkg.id, {}, c)).status).toBe(403);
    // The same permission refuses a create.
    expect((await readOnly.post(`${base}/editions/${w.edition.id}/packages`, { slug: slug('x'), name: text('x') })).status).toBe(403);
    expect(await packages()).toBe(start);
    expect((await dup(w.pkg.id, {}, manage)).status).toBe(201);
    expect(await packages()).toBe(start + 1);
    expect((await dup(w.pkg.id, {}, await staffClient(t, [P.packageRead, P.packageManage]))).status).toBe(201);
  });
});
