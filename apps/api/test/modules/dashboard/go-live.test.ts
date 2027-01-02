// Task 19.5 (plan docs/plans/19.5.md): GET /admin/catalogue/editions/:id/go-live, the read behind "What's left before this
// trip is on sale". Read only; every part the caller may not read is null, never a false "done" and never the data.
// Real database.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GoLiveView } from '@mt/shared';
import { ratesDiffer } from '../../../src/modules/pricing';
import { ApiDocsService } from '../../../src/platform/api-docs/api-docs.service';
import { TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, Client, P, World, buildWorld, closeCatalogue, packageBody, pricePackageFully, setSale, staffClient } from '../../support/catalogue';
import { onlyAccount, simulatorAccount } from '../../support/payments';
import { cardFor, draftWith } from '../../support/pricing';
import { CollectionCoverageGuard, PAYMENTS_PERMISSIONS } from '../../../src/modules/payments';
import { GoLiveService } from '../../../src/modules/dashboard/go-live.service';
import { GO_LIVE_PACKAGE_LIMIT } from '../../../src/modules/catalogue';
import { anonymous, driveTo } from '../../support/catalogue';
import { PRICING_PERMISSIONS } from '../../../src/modules/pricing';
import { trip } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let w: World;
const ALL = [...CATALOGUE_AND_PRICING, PAYMENTS_PERMISSIONS.accountRead];
const path = (id: string) => `/admin/catalogue/editions/${id}/go-live`;

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, ALL);
  w = await buildWorld(admin); // draft race, draft edition, one priced draft package
});
afterAll(async () => {
  await closeCatalogue(t);
});

const viewAs = async (permissions: string[], editionId = w.edition.id): Promise<GoLiveView> => {
  const res = await (await staffClient(t, permissions)).get(path(editionId));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as GoLiveView;
};
const view = async (): Promise<GoLiveView> => {
  const res = await admin.get(path(w.edition.id));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as GoLiveView;
};
const ok = async <T extends { status: number; body: unknown }>(r: Promise<T>, what: string): Promise<T> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

describe('who can read it', () => {
  it('go_live_requires_race_read: anonymous 401, staff without catalogue.race.read 403', async () => {
    expect((await t.http().get(path(w.edition.id))).status).toBe(401);
    const without = await staffClient(t, [P.packageRead, PRICING_PERMISSIONS.versionRead, PAYMENTS_PERMISSIONS.accountRead]);
    expect((await without.get(path(w.edition.id))).status).toBe(403);
  });

  it('go_live_unknown_edition: 404 for an edition that does not exist, 400 for a malformed id', async () => {
    expect((await admin.get(path('00000000-0000-7000-8000-000000000000'))).status).toBe(404);
    expect((await admin.get(path('not-a-uuid'))).status).toBe(400);
  });

  // Each row: the permissions besides catalogue.race.read, and which parts must be present.
  const rows: Array<[string, string[], { packages: boolean; pricing: boolean; payments: boolean }]> = [
    ['race read only', [], { packages: false, pricing: false, payments: false }],
    ['with package read', [P.packageRead], { packages: true, pricing: false, payments: false }],
    ['price read without package read', [PRICING_PERMISSIONS.versionRead], { packages: false, pricing: false, payments: false }],
    ['with package and price read', [P.packageRead, PRICING_PERMISSIONS.versionRead], { packages: true, pricing: true, payments: false }],
    ['with payment accounts read', [PAYMENTS_PERMISSIONS.accountRead], { packages: false, pricing: false, payments: true }],
    ['everything', [P.packageRead, PRICING_PERMISSIONS.versionRead, PAYMENTS_PERMISSIONS.accountRead], { packages: true, pricing: true, payments: true }],
  ];
  it.each(rows)('go_live_parts_follow_permissions: %s', async (_name, extra, parts) => {
    const v = await viewAs([P.raceRead, ...extra]);
    expect(v.visibility).toEqual(parts);
    expect(v.packages === null).toBe(!parts.packages);
    if (v.packages) for (const p of v.packages) expect(p.pricesDraftDiffers === null).toBe(!parts.pricing);
    expect(v.payReadiness === null).toBe(!parts.payments);
    // The race, the edition and the public terms fact are always there.
    expect(v.race.id).toBe(w.race.id);
    expect(v.edition.id).toBe(w.edition.id);
    expect(typeof v.termsPublished).toBe('boolean');
    // No amounts and no stock numbers, whoever asks.
    expect(JSON.stringify(v)).not.toMatch(/Minor|capacity|consumed/);
  });

  it('go_live_buttons_follow_permissions: can.* says what the session may do', async () => {
    expect((await viewAs([P.raceRead])).can).toEqual({ publishRace: false, announceEdition: false, openPackage: false });
    expect((await viewAs([P.raceRead, P.raceManage])).can).toEqual({ publishRace: true, announceEdition: true, openPackage: false });
    expect((await viewAs([P.raceRead, P.packageSetSaleStatus])).can.openPackage).toBe(false); // cannot see the packages
    expect((await viewAs([P.raceRead, P.packageRead, P.packageSetSaleStatus])).can.openPackage).toBe(true);
  });
});

describe('what it reports', () => {
  it('go_live_race_and_edition: statuses and versions as they move', async () => {
    let v = await view();
    expect(v.race).toMatchObject({ id: w.race.id, slug: w.race.slug, status: 'draft', isDemo: false, distanceCount: 1 });
    expect(v.edition).toMatchObject({ id: w.edition.id, year: w.edition.year, status: 'draft' });
    await ok(admin.post(`/admin/catalogue/races/${w.race.id}/status`, { status: 'published', version: v.race.version }), 'publish race');
    await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/status`, { status: 'announced', version: v.edition.version }), 'announce');
    v = await view();
    expect([v.race.status, v.edition.status]).toEqual(['published', 'announced']);
    expect(v.race.version).toBeGreaterThan(0);
    // Back to drafts, for the tests below.
    await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/status`, { status: 'draft', version: v.edition.version }), 'edition back to draft');
    await ok(admin.post(`/admin/catalogue/races/${w.race.id}/status`, { status: 'draft', version: v.race.version }), 'race back to draft');
  });

  it('go_live_package_readiness: the same readiness as GET packages/:id/readiness', async () => {
    const v = await view();
    expect(v.packages).toHaveLength(1);
    const p = v.packages![0]!;
    const r = (await admin.get(`/admin/catalogue/packages/${w.pkg.id}/readiness`)).body;
    expect(p).toMatchObject({ id: w.pkg.id, slug: w.pkg.slug, currency: 'AUD', saleStatus: r.saleStatus, ready: r.ready, canOpenNow: r.canOpenNow, missing: r.missing, steps: r.steps, extrasCount: 1 });
    // A second, bare package is listed with what it lacks.
    const bare = (await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, packageBody()), 'package')).body;
    const after = (await view()).packages!.find((x) => x.id === bare.id)!;
    expect(after.ready).toBe(false);
    expect(after.missing.map((m) => m.code)).toEqual(['no_current_price_version', 'no_participation', 'no_room']);
    await ok(admin.delete(`/admin/catalogue/packages/${bare.id}`), 'delete bare package');
    expect((await view()).packages!.map((x) => x.id)).toEqual([w.pkg.id]);
  });

  it('go_live_terms: published terms page or not', async () => {
    const where = { locale_slug: { locale: 'en-AU', slug: 'terms' } };
    const before = await t.prisma.contentPage.findUnique({ where });
    try {
      if (before) await t.prisma.contentPage.update({ where, data: { status: 'draft', publishedAt: null } });
      expect((await view()).termsPublished).toBe(false);
      if (before) await t.prisma.contentPage.update({ where, data: { status: 'published', publishedAt: before.publishedAt ?? new Date() } });
      else await t.prisma.contentPage.create({ data: { slug: 'terms', locale: 'en-AU', kind: 'legal', status: 'published', publishedAt: new Date(), title: 'Terms', intro: 'Intro', body: 'Body' } });
      expect((await view()).termsPublished).toBe(true);
    } finally {
      if (before) await t.prisma.contentPage.update({ where, data: { status: before.status, publishedAt: before.publishedAt } });
      else await t.prisma.contentPage.deleteMany({ where: { slug: 'terms', locale: 'en-AU' } });
    }
  });

  it('go_live_payment_coverage: from the gateway coverage rule, for the package currency', async () => {
    const active = await t.prisma.providerAccount.findMany({ where: { status: 'active' }, select: { id: true } });
    const methods = await t.prisma.paymentMethodConfig.findMany({ where: { enabled: true }, select: { id: true } });
    try {
      await onlyAccount(t, null);
      await t.prisma.paymentMethodConfig.updateMany({ data: { enabled: false } });
      const none = (await view()).payReadiness!;
      expect(none.map((r) => [r.currency, r.uncoveredCountries, r.verdict])).toEqual([['AUD', ['AU'], 'nobody']]);
      const withNone = await view();
      await onlyAccount(t, (await simulatorAccount(t)).id);
      const withOne = await view();
      const one = withOne.payReadiness!;
      expect(one.map((r) => [r.currency, r.uncoveredCountries, r.verdict])).toEqual([['AUD', [], 'test_only']]);
      // Task 20.2 (criterion 3): whether customers can pay never changes what blocks opening a package.
      expect(withOne.packages!.map((p) => [p.id, p.ready, p.canOpenNow, p.missing])).toEqual(withNone.packages!.map((p) => [p.id, p.ready, p.canOpenNow, p.missing]));
    } finally {
      await t.prisma.providerAccount.updateMany({ where: { id: { in: active.map((a) => a.id) } }, data: { status: 'active' } });
      await t.prisma.paymentMethodConfig.updateMany({ where: { id: { in: methods.map((m) => m.id) } }, data: { enabled: true } });
    }
  });

  it('go_live_payment_coverage_without_packages: AUD when the edition has no package', async () => {
    const other = await buildWorld(admin, { priced: false });
    await ok(admin.delete(`/admin/catalogue/packages/${other.pkg.id}`), 'delete package');
    const v = await viewAs([P.raceRead, P.packageRead, PAYMENTS_PERMISSIONS.accountRead], other.edition.id);
    expect(v.packages).toEqual([]);
    expect(v.payReadiness!.map((c) => c.currency)).toEqual(['AUD']);
  });
});

describe('unpublished price changes', () => {
  it('go_live_prices_draft_differs: false without a draft, false for an identical draft, true once a price changes', async () => {
    const differs = async () => (await view()).packages![0]!.pricesDraftDiffers;
    expect(await differs()).toBe(false);
    // A draft copied from the prices in force, unchanged.
    const copy = (await ok(admin.post(`/admin/pricing/packages/${w.pkg.id}/price-versions`, { label: 'Copy', copyCurrent: true }), 'copy draft')).body;
    expect(await differs()).toBe(false);
    // One price changed in that draft.
    const rates = copy.rates;
    const strip = <T extends Record<string, unknown>>(xs: T[]) => xs.map(({ currency: _c, ...x }) => x);
    const room = { ...rates.roomRates[0], pricePerPersonMinor: String(BigInt(rates.roomRates[0].pricePerPersonMinor) + 100n) };
    await ok(admin.put(`/admin/pricing/price-versions/${copy.id}/rates`, { version: copy.version, roomRates: strip([room, ...rates.roomRates.slice(1)]), participationRates: strip(rates.participationRates), extraRates: strip(rates.extraRates) }), 'set rates');
    expect(await differs()).toBe(true);
    // Publishing it: nothing left unpublished.
    const list = (await admin.get(`/admin/pricing/packages/${w.pkg.id}/price-versions`)).body;
    const d = (await admin.get(`/admin/pricing/price-versions/${copy.id}`)).body;
    await ok(admin.post(`/admin/pricing/price-versions/${copy.id}/publish`, { version: d.version, replacesVersionId: list.currentId }), 'publish');
    expect(await differs()).toBe(false);
  });

  it('go_live_prices_draft_with_nothing_in_force: a draft with a rate counts as unpublished changes; an empty one does not', async () => {
    const other = await buildWorld(admin, { priced: false, travellers: true });
    const differs = async () => (await viewAs(ALL, other.edition.id)).packages![0]!.pricesDraftDiffers;
    expect(await differs()).toBe(false);
    const empty = (await ok(admin.post(`/admin/pricing/packages/${other.pkg.id}/price-versions`, { label: 'Empty' }), 'empty draft')).body;
    expect(await differs()).toBe(false);
    await ok(admin.delete(`/admin/pricing/price-versions/${empty.id}`), 'discard');
    const pkg = (await admin.get(`/admin/catalogue/packages/${other.pkg.id}`)).body;
    const roomId = pkg.hotels[0].rooms[0].id;
    await draftWith(admin, other.pkg.id, { ...cardFor({ roomId, extraId: pkg.extras[0].id, distanceId: other.distanceId }), participationRates: [] });
    expect(await differs()).toBe(true);
  });

  it('go_live_stale_draft_is_ignored: a draft older than the last publication is not "the draft"', async () => {
    const other = await buildWorld(admin, { priced: false, travellers: true });
    const pkg = (await admin.get(`/admin/catalogue/packages/${other.pkg.id}`)).body;
    await draftWith(admin, other.pkg.id, { ...cardFor({ roomId: pkg.hotels[0].rooms[0].id, extraId: pkg.extras[0].id, distanceId: other.distanceId }), participationRates: [] }, 'Old');
    await pricePackageFully(admin, other.pkg.id); // a newer draft, published
    expect((await viewAs(ALL, other.edition.id)).packages![0]!.pricesDraftDiffers).toBe(false);
  });

  it('ratesDiffer compares rate for rate, in any order', () => {
    const a = {
      roomRates: [{ roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: 100n, extraNightPerPersonMinor: 10n, currency: 'AUD' }, { roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: 80n, extraNightPerPersonMinor: 10n, currency: 'AUD' }],
      participationRates: [{ participationType: 'supporter' as const, raceDistanceId: null, amountPerPersonMinor: 0n, currency: 'AUD' }],
      extraRates: [{ extraId: 'e1', amountMinor: 5n, currency: 'AUD' }],
    };
    const reordered = { ...a, roomRates: [...a.roomRates].reverse() };
    expect(ratesDiffer(a, reordered)).toBe(false);
    expect(ratesDiffer(a, { ...a, extraRates: [] })).toBe(true);
    expect(ratesDiffer(a, { ...a, extraRates: [{ extraId: 'e1', amountMinor: 6n, currency: 'AUD' }] })).toBe(true);
    expect(ratesDiffer(a, { ...a, roomRates: [a.roomRates[0]!, { ...a.roomRates[1]!, extraNightPerPersonMinor: 11n }] })).toBe(true);
  });
});

describe('nothing changes about opening', () => {
  it('go_live_is_read_only_and_the_open_gate_stands: a package that is not ready still gets 409', async () => {
    const bare = (await ok(admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, packageBody()), 'package')).body;
    const before = await t.prisma.auditLog.count();
    await view();
    expect(await t.prisma.auditLog.count()).toBe(before);
    const res = await setSale(admin, bare.id, 'open');
    expect(res.status).toBe(409);
    await ok(admin.delete(`/admin/catalogue/packages/${bare.id}`), 'delete');
  });

  it('go_live_documented: the full OpenAPI document has the operation', () => {
    const { full } = t.app.get(ApiDocsService).documents();
    const op = (full.paths as Record<string, Record<string, unknown>>)['/admin/catalogue/editions/{id}/go-live'];
    expect(op?.get).toBeTruthy();
    // Task 19.6: the optional package id is documented as a query parameter.
    const params = ((op!.get as { parameters?: Array<{ name: string; in: string; required?: boolean }> }).parameters ?? []);
    expect(params.find((p) => p.name === 'packageId')).toMatchObject({ in: 'query' });
    expect(params.find((p) => p.name === 'packageId')?.required ?? false).toBe(false);
  });
});

describe('review round 1', () => {
  it('go_live_takes_no_row_lock: the read returns while another session holds a pool, and opening still waits for it', async () => {
    const pg = (await import('pg')).default;
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('BEGIN');
      // A conflicting lock on the package's room pool: FOR SHARE (what the open gate takes) would wait for it.
      await other.query('SELECT id FROM inventory_pools WHERE id = $1 FOR UPDATE', [w.roomPoolId]);
      const started = Date.now();
      const res = await admin.get(path(w.edition.id));
      expect(res.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(4000);
      // The open gate keeps its lock: opening the package waits until the other session ends.
      let settled = false;
      const opening = setSale(admin, w.pkg.id, 'open').then((r) => { settled = true; return r; });
      await new Promise((r) => setTimeout(r, 1500));
      expect(settled).toBe(false);
      await other.query('ROLLBACK');
      expect((await opening).status).toBe(200);
      await ok(setSale(admin, w.pkg.id, 'closed'), 'close again');
    } finally {
      await other.query('ROLLBACK').catch(() => undefined);
      await other.end();
    }
  });

  it('go_live_visibility_matches_the_public_catalogue: publiclyVisible and the reason agree with GET /catalogue/races/:slug', async () => {
    const v0 = await buildWorld(admin);
    const id = v0.pkg.id;
    const pub = async () => {
      const r = await anonymous(t).get(`/catalogue/races/${v0.race.slug}`);
      if (r.status !== 200) return false;
      return (r.body.editions ?? []).some((e: { packages: Array<{ slug: string }> }) => e.packages.some((p) => p.slug === v0.pkg.slug));
    };
    const state = async () => (await viewAs(ALL, v0.edition.id)).packages!.find((p) => p.id === id)!;
    const check = async (reason: string | null) => {
      const s = await state();
      expect([s.publiclyVisible, s.hiddenReason]).toEqual([reason === null, reason]);
      expect(await pub()).toBe(reason === null);
    };
    await check('raceDraft');
    const race = (await admin.get(`/admin/catalogue/races/${v0.race.id}`)).body;
    await ok(admin.post(`/admin/catalogue/races/${v0.race.id}/status`, { status: 'published', version: race.version }), 'publish');
    await check('editionDraft');
    const ed = (await admin.get(`/admin/catalogue/editions/${v0.edition.id}`)).body;
    await ok(admin.post(`/admin/catalogue/editions/${v0.edition.id}/status`, { status: 'announced', version: ed.version }), 'announce');
    await check('packageDraft');
    await driveTo(admin, id, 'open');
    await check(null);
    const race2 = (await admin.get(`/admin/catalogue/races/${v0.race.id}`)).body;
    await ok(admin.post(`/admin/catalogue/races/${v0.race.id}/status`, { status: 'archived', version: race2.version }), 'archive');
    await check('raceArchived');
  });

  it('go_live_package_cap: at most GO_LIVE_PACKAGE_LIMIT packages, with the total', async () => {
    const v = await view();
    expect(v.packageLimit).toBe(GO_LIVE_PACKAGE_LIMIT);
    expect(v.packagesTotal).toBe(v.packages!.length);
    const other = await buildWorld(admin, { priced: false });
    for (let i = 0; i < GO_LIVE_PACKAGE_LIMIT; i += 1) await ok(admin.post(`/admin/catalogue/editions/${other.edition.id}/packages`, packageBody()), 'package');
    const big = await viewAs(ALL, other.edition.id);
    expect(big.packages).toHaveLength(GO_LIVE_PACKAGE_LIMIT);
    expect(big.packagesTotal).toBe(GO_LIVE_PACKAGE_LIMIT + 1);
    expect((await viewAs([P.raceRead], other.edition.id)).packagesTotal).toBeNull();
  });

  // Task 19.6 (19.5 review notes): the package page asks for its own package, which may be beyond the first ones read.
  it('go_live_requested_package: ?packageId= adds the package beyond the limit, with its currency in the coverage', async () => {
    const other = await buildWorld(admin, { priced: false });
    // Slugs sort after every package of buildWorld and of this loop, so the last one created is outside the first 20.
    for (let i = 0; i < GO_LIVE_PACKAGE_LIMIT; i += 1) await ok(admin.post(`/admin/catalogue/editions/${other.edition.id}/packages`, packageBody({ slug: `zz-${i}-${Date.now().toString(36)}` })), 'package');
    const last = (await ok(admin.post(`/admin/catalogue/editions/${other.edition.id}/packages`, packageBody({ slug: `zzz-last-${Date.now().toString(36)}` })), 'package')).body as { id: string };
    const plain = await viewAs(ALL, other.edition.id);
    expect(plain.packages!.some((p) => p.id === last.id)).toBe(false);
    // A currency no first package uses: the coverage must include it once the package is read (the column is free text
    // in the database; the API only creates AUD packages today).
    await t.prisma.package.update({ where: { id: last.id }, data: { currency: 'NZD' } });
    const client = await staffClient(t, ALL);
    const res = await client.get(`${path(other.edition.id)}?packageId=${last.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const v = res.body as GoLiveView;
    expect(v.packages!.map((p) => p.id)).toContain(last.id);
    expect(v.packages).toHaveLength(GO_LIVE_PACKAGE_LIMIT + 1);
    expect(v.packagesTotal).toBe(GO_LIVE_PACKAGE_LIMIT + 2);
    expect(v.payReadiness!.map((c) => c.currency)).toEqual(['AUD', 'NZD']);
    // One already among the first is not added twice.
    const first = plain.packages![0]!.id;
    const again = (await client.get(`${path(other.edition.id)}?packageId=${first}`)).body as GoLiveView;
    expect(again.packages!.filter((p) => p.id === first)).toHaveLength(1);
    expect(again.packages).toHaveLength(GO_LIVE_PACKAGE_LIMIT);
    // A package of another edition is ignored, never read; a deleted one too.
    const foreign = (await client.get(`${path(other.edition.id)}?packageId=${w.pkg.id}`)).body as GoLiveView;
    expect(foreign.packages!.some((p) => p.id === w.pkg.id)).toBe(false);
    await t.prisma.package.update({ where: { id: last.id }, data: { currency: 'AUD' } });
    await ok(admin.delete(`/admin/catalogue/packages/${last.id}`), 'delete');
    const gone = (await client.get(`${path(other.edition.id)}?packageId=${last.id}`)).body as GoLiveView;
    expect(gone.packages!.some((p) => p.id === last.id)).toBe(false);
    // Without package read the parameter changes nothing; a malformed id or an unknown field is refused.
    expect((await viewAs([P.raceRead], other.edition.id)).packages).toBeNull();
    const bare = await staffClient(t, [P.raceRead]);
    expect(((await bare.get(`${path(other.edition.id)}?packageId=${first}`)).body as GoLiveView).packages).toBeNull();
    expect((await client.get(`${path(other.edition.id)}?packageId=nope`)).status).toBe(422);
    // Unknown query fields stay ignored, as before the parameter existed.
    expect((await client.get(`${path(other.edition.id)}?other=1`)).status).toBe(200);
  });

  it('coverage_guard_other_currency: the currency is passed through (the simulator takes AUD only)', async () => {
    const active = await t.prisma.providerAccount.findMany({ where: { status: 'active' }, select: { id: true } });
    const methods = await t.prisma.paymentMethodConfig.findMany({ where: { enabled: true }, select: { id: true } });
    const guard = t.app.get(CollectionCoverageGuard);
    try {
      await t.prisma.paymentMethodConfig.updateMany({ data: { enabled: false } });
      await onlyAccount(t, (await simulatorAccount(t)).id);
      expect(await t.prisma.$transaction((tx) => guard.countriesWithoutMethod(tx))).toEqual([]);
      expect(await t.prisma.$transaction((tx) => guard.countriesWithoutMethod(tx, 'AUD'))).toEqual([]);
      expect(await t.prisma.$transaction((tx) => guard.countriesWithoutMethod(tx, 'NZD'))).toEqual(['AU']);
      expect(await t.prisma.$transaction((tx) => guard.coverage(tx, [], 'NZD'))).toEqual([]);
    } finally {
      await t.prisma.providerAccount.updateMany({ where: { id: { in: active.map((a) => a.id) } }, data: { status: 'active' } });
      await t.prisma.paymentMethodConfig.updateMany({ where: { id: { in: methods.map((m) => m.id) } }, data: { enabled: true } });
    }
  });

  it('go_live_coverage_currency_without_package_read: the packages\' currencies are read only for someone who may see them', async () => {
    const asked: string[] = [];
    let packagesRead = 0;
    const facts = { race: { id: 'r', slug: 's', name: 'n', status: 'draft' as const, version: 0, isDemo: false, distanceCount: 1 }, edition: { id: 'e', year: trip.year, status: 'draft' as const, version: 0 } };
    const nzd = { id: 'p', slug: 'p', name: 'p', currency: 'NZD', saleStatus: 'draft' as const, version: 0, extrasCount: 0, ready: false, canOpenNow: false, missing: [], steps: { details: 'todo', entries: 'not_needed', hotels: 'todo', extras: 'optional', prices: 'todo', deposit: 'todo', publish: 'todo' }, publiclyVisible: false, hiddenReason: 'raceDraft' as const };
    const service = (keys: string[]) => new GoLiveService(
      {} as never,
      { effectiveFor: async () => ({ isOwner: false, keys: new Set(keys) }) } as never,
      { edition: async () => facts, packages: async () => { packagesRead += 1; return { items: [nzd], total: 1 }; } } as never,
      { current: async () => null } as never,
      { view: async (_db: unknown, currency: string) => { asked.push(currency); return { currency, uncoveredCountries: [] }; } } as never,
    );
    const auth = { userId: 'u', via: 'session' } as never;
    const without = await service([P.raceRead, PAYMENTS_PERMISSIONS.accountRead]).view(auth, 'e');
    expect([without.payReadiness, packagesRead, asked]).toEqual([[{ currency: 'AUD', uncoveredCountries: [] }], 0, ['AUD']]);
    asked.length = 0;
    const withRead = await service([P.raceRead, P.packageRead, PAYMENTS_PERMISSIONS.accountRead]).view(auth, 'e');
    expect([withRead.payReadiness, asked]).toEqual([[{ currency: 'NZD', uncoveredCountries: [] }], ['NZD']]);
  });
});
