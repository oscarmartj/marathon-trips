// Task 16.4: duplicate a package within its own edition or into another edition of the same race
// (plan docs/plans/16.4-duplicate-package.md).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, buildWorld, closeCatalogue, driveTo, slug, staffClient } from '../../support/catalogue';
import { PackageCopyHooks } from '../../../src/modules/catalogue';
import type { World } from '../../support/catalogue';
import { must } from '../../support/pricing';
import { daysFromToday, trip } from '../../support/trip';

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
    const next = await nextEdition(w, trip.year + 1);
    const noDates = await dup(w.pkg.id, { targetEditionId: next.id });
    expect([noDates.status, noDates.body.code]).toEqual([422, 'duplicate_dates_required']);
    const ok = await dup(w.pkg.id, { targetEditionId: next.id, checkInDate: daysFromToday(534), checkOutDate: daysFromToday(537), balanceDueDate: daysFromToday(473) });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ editionId: next.id, saleStatus: 'draft', slug: `${w.pkg.slug}-copy`, checkInDate: daysFromToday(534) });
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

    const wrongRace = await dup(w.pkg.id, { targetEditionId: other.edition.id, checkInDate: daysFromToday(534), checkOutDate: daysFromToday(537), balanceDueDate: daysFromToday(473) });
    expect([wrongRace.status, wrongRace.body.code]).toEqual([422, 'duplicate_other_race']);
    expect((await dup(w.pkg.id, { targetEditionId: crypto.randomUUID() })).status).toBe(404);
    expect((await dup(crypto.randomUUID())).status).toBe(404);
    const dates = await dup(w.pkg.id, { checkOutDate: '2020-01-01' });
    expect([dates.status, dates.body.code]).toEqual([422, 'package_dates_invalid']);
    const balance = await dup(w.pkg.id, { balanceDueDate: daysFromToday(3650) });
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
    // package.manage alone copies the package, without a price draft; with price-version management it copies the prices too.
    const noPrices = await dup(w.pkg.id, {}, manage);
    expect([noPrices.status, noPrices.body.pricesCopied]).toEqual([201, false]);
    expect(await versionsOf(noPrices.body.id)).toHaveLength(0);
    expect(await packages()).toBe(start + 1);
    const withPrices = await dup(w.pkg.id, {}, await staffClient(t, [P.packageRead, P.packageManage, 'pricing.priceVersion.manage']));
    expect([withPrices.status, withPrices.body.pricesCopied]).toEqual([201, true]);
    expect(await versionsOf(withPrices.body.id)).toHaveLength(1);
  });
});

/** Publishes a version that prices everything the package offers, each rate a distinct amount from `base`; `validFrom` schedules it. Returns its id. */
async function publishAll(packageId: string, base: number, validFrom?: string, morePart: unknown[] = []): Promise<string> {
  const draft = (await must(admin.post(`/admin/pricing/packages/${packageId}/price-versions`, { label: `Prices ${base}` }), 'draft', 201)).body;
  let n = 0;
  const amount = () => String(base + n++);
  const rooms: unknown[] = [];
  const participation: unknown[] = [...morePart];
  const extras: unknown[] = [];
  for (const m of draft.missing as Array<Record<string, unknown>>) {
    if (m.kind === 'room') rooms.push({ roomOptionId: m.roomOptionId, occupancy: m.occupancy, pricePerPersonMinor: amount(), extraNightPerPersonMinor: amount() });
    if (m.kind === 'participation') participation.push({ participationType: m.participationType, raceDistanceId: m.raceDistanceId, amountPerPersonMinor: amount() });
    if (m.kind === 'extra') extras.push({ extraId: m.extraId, amountMinor: amount() });
  }
  const set = await must(admin.put(`/admin/pricing/price-versions/${draft.id}/rates`, { version: draft.version, roomRates: rooms, participationRates: participation, extraRates: extras }), 'rates');
  const last = (await must(admin.get(`/admin/pricing/packages/${packageId}/price-versions`), 'list')).body.lastId ?? null;
  await must(admin.post(`/admin/pricing/price-versions/${draft.id}/publish`, { version: set.body.version, replacesVersionId: last, ...(validFrom ? { validFrom } : {}) }), 'publish');
  return draft.id as string;
}
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const copyLabel = async (copyId: string) => (await versionsOf(copyId)).map((v) => v.label);

describe('which price version is copied, and how its rates follow', () => {
  it('the one in force wins over a newer draft and over a version scheduled for later', async () => {
    const w = await buildWorld(admin, { priced: false });
    const inForce = await publishAll(w.pkg.id, 5000);
    await publishAll(w.pkg.id, 9000, inDays(30));
    await must(admin.post(`/admin/pricing/packages/${w.pkg.id}/price-versions`, { label: 'Newer draft' }), 'draft', 201);
    const copy = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    const [v] = await versionsOf(copy.id);
    expect(await versionsOf(copy.id)).toHaveLength(1);
    expect(v!.label).toBe(`Copy of Prices 5000`);
    const src = await ratesOf(inForce);
    expect((await ratesOf(v!.id)).extras.map((r) => String(r.amountMinor))).toEqual(src.extras.map((r) => String(r.amountMinor)));
  });

  it('with none in force it copies the last published one', async () => {
    const w = await buildWorld(admin, { priced: false });
    await publishAll(w.pkg.id, 7000, inDays(10));
    await publishAll(w.pkg.id, 8000, inDays(40));
    const copy = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    expect(await copyLabel(copy.id)).toEqual(['Copy of Prices 8000']);
  });

  it('in another edition every rate points at the copy\'s own rooms and extras with the source amount; a deleted extra\'s rate is not copied', async () => {
    const w = await buildWorld(admin, { priced: false });
    const src = await pkgOf(w.pkg.id);
    // A second extra, priced, then removed from the package: its rate stays in the source version only.
    const second = (await must(admin.post(`${base}/packages/${w.pkg.id}/extras`, { kind: 'other', name: text('Gala dinner'), pricingUnit: 'per_person' }), 'extra', 201)).body;
    const secondId = second.extras.find((x: { name: { 'en-AU': string } }) => x.name['en-AU'] === 'Gala dinner').id as string;
    const versionId = await publishAll(w.pkg.id, 3000);
    await must(admin.delete(`${base}/packages/${w.pkg.id}/extras/${secondId}`), 'remove extra');
    expect((await ratesOf(versionId)).extras.some((r) => r.extraId === secondId)).toBe(true);

    const next = await nextEdition(w, trip.year + 1);
    const copy = (await must(dup(w.pkg.id, { targetEditionId: next.id, checkInDate: daysFromToday(534), checkOutDate: daysFromToday(537), balanceDueDate: daysFromToday(473) }), 'duplicate', 201)).body;
    const [v] = await versionsOf(copy.id);
    const [from, to] = [await ratesOf(versionId), await ratesOf(v!.id)];
    const copyRoom = copy.hotels[0].rooms[0].id as string;
    const copyExtra = copy.extras.find((x: { name: { 'en-AU': string } }) => x.name['en-AU'] === 'City tour').id as string;
    const sourceExtra = src.extras[0].id as string;
    expect(copy.extras).toHaveLength(1);
    expect(to.rooms.every((r) => r.roomOptionId === copyRoom)).toBe(true);
    expect(to.rooms.map((r) => [r.occupancy, String(r.pricePerPersonMinor), String(r.extraNightPerPersonMinor)])).toEqual(from.rooms.map((r) => [r.occupancy, String(r.pricePerPersonMinor), String(r.extraNightPerPersonMinor)]));
    expect(to.extras.map((r) => [r.extraId, String(r.amountMinor)])).toEqual(from.extras.filter((r) => r.extraId === sourceExtra).map((r) => [copyExtra, String(r.amountMinor)]));
    expect(to.extras).toHaveLength(1);
    expect(to.participation.map((r) => [r.participationType, r.raceDistanceId, String(r.amountPerPersonMinor)]).sort()).toEqual(from.participation.map((r) => [r.participationType, r.raceDistanceId, String(r.amountPerPersonMinor)]).sort());
    expect(new Set(to.rooms.map((r) => String(r.pricePerPersonMinor))).size).toBeGreaterThan(1);
  });

  it('distance rates follow the same rule as a draft made with copyCurrent (the distances of the race)', async () => {
    const w = await buildWorld(admin, { priced: false });
    const half = (await must(admin.post(`${base}/races/${w.race.id}/distances`, { kind: 'half', distanceMetres: 21097, name: text('Half marathon') }), 'distance', 201)).body;
    await publishAll(w.pkg.id, 100, undefined, [{ participationType: 'runner_with_entry', raceDistanceId: half.id, amountPerPersonMinor: '200' }]);
    const copy = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    const [v] = await versionsOf(copy.id);
    // The same set of rates a new draft with copyCurrent keeps (task 2.2): the race's distances and the rates with none.
    const viaCreate = (await must(admin.post(`/admin/pricing/packages/${w.pkg.id}/price-versions`, { label: 'Same way', copyCurrent: true }), 'create', 201)).body;
    const key = (rs: Array<{ participationType: string; raceDistanceId: string | null; amountPerPersonMinor: unknown }>) => rs.map((r) => [r.participationType, r.raceDistanceId, String(r.amountPerPersonMinor)]).sort();
    expect(key(viaCreate.rates.participationRates)).toContainEqual(['runner_with_entry', half.id, '200']);
    expect(key((await ratesOf(v!.id)).participation)).toEqual(key(viaCreate.rates.participationRates));
  });

  it('a failure inside a copy hook undoes the whole duplicate', async () => {
    const w = await buildWorld(admin);
    const hooks = t.app.get(PackageCopyHooks);
    let fail = true;
    hooks.register(`test.fail.${Date.now()}`, async () => {
      if (fail) throw new Error('hook failed');
    });
    const packages = () => t.prisma.package.count({ where: { editionId: w.edition.id } });
    const [pkgs, versions, audits] = [await packages(), await t.prisma.priceVersion.count(), await t.prisma.auditLog.count({ where: { action: 'catalogue.package.duplicated' } })];
    const res = await dup(w.pkg.id);
    fail = false;
    expect(res.status).toBe(500);
    expect([await packages(), await t.prisma.priceVersion.count(), await t.prisma.auditLog.count({ where: { action: 'catalogue.package.duplicated' } })]).toEqual([pkgs, versions, audits]);
    expect((await dup(w.pkg.id)).status).toBe(201);
  });
});

describe('names and slugs at their limits', () => {
  it('never makes "--copy" and keeps a 150-character name within the limit', async () => {
    const longSlug = `${'a'.repeat(69)}-b-c`;
    const w = await buildWorld(admin, { packageOver: { slug: longSlug.slice(0, 80), name: text('N'.repeat(150)) } });
    const copy = (await must(dup(w.pkg.id), 'duplicate', 201)).body;
    expect(copy.slug).not.toMatch(/--/);
    expect(copy.slug.length).toBeLessThanOrEqual(80);
    expect(copy.slug.endsWith('-copy')).toBe(true);
    expect(copy.name['en-AU']).toHaveLength(150);
    expect(copy.name['en-AU'].endsWith(' (copy)')).toBe(true);
    // A slug whose 70th character is a hyphen.
    const hyphen = `${'a'.repeat(69)}-zzzz`;
    const w2 = await buildWorld(admin, { packageOver: { slug: hyphen } });
    const copy2 = (await must(dup(w2.pkg.id), 'duplicate', 201)).body;
    expect(copy2.slug).toBe(`${'a'.repeat(69)}-copy`);
  });
});

describe('lock order with a change to a catalogue extra', () => {
  it('copies and renames of the same extra at the same time never deadlock', async () => {
    const w = await buildWorld(admin);
    const entry = ((await must(admin.get(`${base}/races/${w.race.id}/extras`), 'entries')).body as Array<{ id: string }>)[0]!;
    for (let i = 0; i < 6; i++) {
      const current = ((await must(admin.get(`${base}/races/${w.race.id}/extras`), 'entries')).body as Array<{ id: string; version: number }>).find((e) => e.id === entry.id)!;
      const [a, b, c] = await Promise.all([
        dup(w.pkg.id),
        admin.patch(`${base}/races/${w.race.id}/extras/${entry.id}`, { name: text(`Tour ${i}`), version: current.version }),
        dup(w.pkg.id),
      ]);
      for (const r of [a, b, c]) expect([200, 201, 409]).toContain(r.status);
    }
  });
});

describe('lock order with the package\'s own extras (review round 2)', () => {
  const copiesAreWhole = async (editionId: string, sourceId: string) => {
    const copies = await t.prisma.package.findMany({ where: { editionId, id: { not: sourceId } }, include: { hotels: { include: { rooms: true } }, extras: true, priceVersions: true } });
    for (const c of copies) expect([c.hotels.length, c.hotels[0]!.rooms.length, c.priceVersions.length]).toEqual([1, 1, 1]);
    return copies;
  };

  it('a copy and a change to one of the package\'s extras (offer settings or catalogue fields) never fail with anything but 409', async () => {
    const w = await buildWorld(admin);
    for (let i = 0; i < 6; i++) {
      const extra = (await pkgOf(w.pkg.id)).extras[0] as { id: string; version: number };
      const body = i % 2 === 0 ? { mandatory: false, maxPerBooking: i + 1, version: extra.version } : { name: text(`Tour ${i}`), version: extra.version };
      const results = await Promise.all([dup(w.pkg.id), admin.patch(`${base}/packages/${w.pkg.id}/extras/${extra.id}`, body), dup(w.pkg.id), admin.patch(`${base}/packages/${w.pkg.id}/extras/${extra.id}`, body)]);
      for (const r of results) expect([200, 201, 409]).toContain(r.status);
    }
    await copiesAreWhole(w.edition.id, w.pkg.id);
  });

  it('a copy and offering another catalogue extra at the same time: 201 or 409, no partial copy', async () => {
    const w = await buildWorld(admin);
    for (let i = 0; i < 4; i++) {
      const entry = (await must(admin.post(`${base}/races/${w.race.id}/extras`, { kind: 'other', name: text(`Extra ${i}`), pricingUnit: 'per_person' }), 'entry', 201)).body;
      const results = await Promise.all([dup(w.pkg.id), admin.post(`${base}/packages/${w.pkg.id}/extras`, { raceExtraId: entry.id }), dup(w.pkg.id)]);
      expect([200, 201, 409]).toContain(results[1]!.status);
      for (const r of [results[0]!, results[2]!]) expect([201, 409]).toContain(r.status);
    }
    const copies = await copiesAreWhole(w.edition.id, w.pkg.id);
    // Each copy offers what the source offered at the moment it was made: never a half list.
    for (const c of copies) expect(c.extras.length).toBeGreaterThanOrEqual(1);
  });
});

