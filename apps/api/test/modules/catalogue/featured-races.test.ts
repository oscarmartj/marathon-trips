import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_FEATURED_RACES } from '@mt/shared';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, anonymous, closeCatalogue, raceBody, slug, staffClient } from '../../support/catalogue';

// Task 15.1: the races the owner features on the home page, and their order.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => {
  // Leave the shared database with nothing featured, so no other test sees our races on the home page.
  await t.prisma.$executeRaw`UPDATE races SET "featuredRank" = NULL WHERE "featuredRank" IS NOT NULL`;
  await closeCatalogue(t);
});
// Every test starts with an empty list (the database is shared by the whole file).
beforeEach(async () => {
  await t.prisma.$executeRaw`UPDATE races SET "featuredRank" = NULL WHERE "featuredRank" IS NOT NULL`;
});

/** A published race (with a dated edition, as the publish rule needs). */
async function published(over: Record<string, unknown> = {}) {
  const created = (await admin.post('/admin/catalogue/races', raceBody({ firstEdition: { startDate: '2027-07-04' }, ...over }))).body;
  const res = await admin.post(`/admin/catalogue/races/${created.id}/status`, { status: 'published', version: created.version });
  expect(res.status).toBe(200);
  return res.body as { id: string; slug: string; version: number };
}
const feature = (id: string, version: number, featured = true, client: Client = admin) => client.put(`/admin/catalogue/races/${id}/featured`, { featured, version });
const order = async () => (await admin.get('/admin/catalogue/featured-races')).body.items.map((r: { slug: string }) => r.slug) as string[];
const reorder = (raceIds: string[], client: Client = admin) => client.put('/admin/catalogue/featured-races/order', { raceIds });
const idsOf = async () => (await admin.get('/admin/catalogue/featured-races')).body.items.map((r: { id: string }) => r.id) as string[];

describe('featuring a race', () => {
  it('appends the race last, audits it and shows it publicly', async () => {
    const a = await published();
    const b = await published();
    expect((await feature(a.id, a.version)).status).toBe(200);
    expect((await feature(b.id, b.version)).status).toBe(200);
    expect(await order()).toEqual([a.slug, b.slug]);
    expect(await t.prisma.auditLog.count({ where: { entityType: 'Race', entityId: a.id, action: 'catalogue.race.featured' } })).toBe(1);
    const pub = await anonymous(t).get('/catalogue/featured-races');
    expect(pub.status).toBe(200);
    expect(pub.body.items.map((r: { slug: string }) => r.slug)).toEqual([a.slug, b.slug]);
    expect(pub.body.items[0]).toMatchObject({ slug: a.slug, countryCode: 'AU', distances: [], claims: [] });
    expect(pub.body.items[0].editions).toHaveLength(0); // the edition is a draft, so not public
  });

  it('featuring a featured race again changes nothing', async () => {
    const a = await published();
    const first = await feature(a.id, a.version);
    expect(first.status).toBe(200);
    expect((await feature(a.id, a.version + 1)).status).toBe(200);
    expect(await order()).toEqual([a.slug]);
  });

  it.each([
    ['a draft race', async () => (await admin.post('/admin/catalogue/races', raceBody())).body, 'race_not_published'],
    ['an archived race', async () => {
      const r = await published();
      return (await admin.post(`/admin/catalogue/races/${r.id}/status`, { status: 'archived', version: r.version })).body;
    }, 'race_not_published'],
    ['a demo race', async () => {
      const slugValue = slug('race-demo');
      return t.prisma.race.create({ data: { slug: slugValue, name: { 'en-AU': 'Demo' }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'Demo' }, isDemo: true } });
    }, 'demo_cannot_be_featured'],
  ])('refuses %s', async (_n, make, code) => {
    const race = (await make()) as { id: string; version: number };
    const res = await feature(race.id, race.version);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(code);
    expect(await order()).toEqual([]);
  });

  it('refuses an unknown race and a deleted race', async () => {
    expect((await feature('00000000-0000-4000-8000-000000000000', 0)).status).toBe(404);
    const draft = (await admin.post('/admin/catalogue/races', raceBody())).body;
    expect((await admin.delete(`/admin/catalogue/races/${draft.id}`)).status).toBe(204);
    expect((await feature(draft.id, draft.version + 1)).status).toBe(404);
  });

  it('stops at the limit with a clear error, and unfeaturing makes room', async () => {
    const races = [];
    for (let i = 0; i < MAX_FEATURED_RACES + 1; i++) races.push(await published());
    for (const r of races.slice(0, MAX_FEATURED_RACES)) expect((await feature(r.id, r.version)).status).toBe(200);
    const extra = races[MAX_FEATURED_RACES]!;
    const over = await feature(extra.id, extra.version);
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('featured_limit_reached');
    expect(over.body.message).toContain(String(MAX_FEATURED_RACES));
    const first = races[0]!;
    expect((await feature(first.id, first.version + 1, false)).status).toBe(200);
    expect((await feature(extra.id, extra.version)).status).toBe(200);
    expect(await order()).toEqual([...races.slice(1, MAX_FEATURED_RACES), extra].map((r) => r.slug));
  });

  it('refuses a stale version and a body it does not know', async () => {
    const a = await published();
    const stale = await feature(a.id, a.version - 1);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
    expect((await admin.put(`/admin/catalogue/races/${a.id}/featured`, { featured: true, version: a.version, rank: 1 })).status).toBe(422);
    expect((await admin.put(`/admin/catalogue/races/${a.id}/featured`, { featured: 'yes', version: a.version })).status).toBe(422);
    expect(await order()).toEqual([]);
  });

  it('unfeaturing closes the gap', async () => {
    const [a, b, c] = [await published(), await published(), await published()] as const;
    for (const r of [a, b, c]) await feature(r.id, r.version);
    const bNow = (await admin.get(`/admin/catalogue/races/${b.id}`)).body;
    expect((await feature(b.id, bNow.version, false)).status).toBe(200);
    const ranks = await t.prisma.race.findMany({ where: { featuredRank: { not: null } }, orderBy: { featuredRank: 'asc' }, select: { slug: true, featuredRank: true } });
    expect(ranks).toEqual([{ slug: a.slug, featuredRank: 1 }, { slug: c.slug, featuredRank: 2 }]);
    expect(await t.prisma.auditLog.count({ where: { entityType: 'Race', entityId: b.id, action: 'catalogue.race.unfeatured' } })).toBe(1);
  });
});

describe('ordering', () => {
  async function three() {
    const rs = [await published(), await published(), await published()];
    for (const r of rs) await feature(r.id, r.version);
    return rs;
  }

  it('rewrites the order in one go and audits the races that moved', async () => {
    const [a, b, c] = await three();
    const res = await reorder([c!.id, a!.id, b!.id]);
    expect(res.status).toBe(200);
    expect(res.body.items.map((r: { slug: string }) => r.slug)).toEqual([c!.slug, a!.slug, b!.slug]);
    expect((await anonymous(t).get('/catalogue/featured-races')).body.items.map((r: { slug: string }) => r.slug)).toEqual([c!.slug, a!.slug, b!.slug]);
    expect(await t.prisma.auditLog.count({ where: { entityType: 'Race', action: 'catalogue.race.featured_reordered', entityId: { in: [a!.id, b!.id, c!.id] } } })).toBe(3);
  });

  it.each([
    ['a race that is not featured', async (ids: string[]) => [ids[0]!, ids[1]!, (await published()).id]],
    ['a missing race', async (ids: string[]) => [ids[0]!, ids[1]!]],
    ['a repeated race', async (ids: string[]) => [ids[0]!, ids[0]!, ids[1]!]],
    ['an extra race', async (ids: string[]) => [...ids, (await published()).id]],
  ])('refuses a list with %s and leaves the order alone', async (_n, build) => {
    const rs = await three();
    const before = await idsOf();
    const res = await reorder(await build(rs.map((r) => r.id)));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('featured_set_changed');
    expect(await idsOf()).toEqual(before);
  });

  it('refuses an empty list, a bad id and too many ids', async () => {
    await three();
    expect((await reorder([])).status).toBe(422);
    expect((await reorder(['nope'])).status).toBe(422);
    expect((await reorder(Array.from({ length: MAX_FEATURED_RACES + 1 }, () => '00000000-0000-4000-8000-000000000000'))).status).toBe(422);
  });

  it('two reorders at once leave one complete order, never a mix', async () => {
    const [a, b, c] = await three();
    const x = [c!.id, b!.id, a!.id];
    const y = [b!.id, a!.id, c!.id];
    const [rx, ry] = await Promise.all([reorder(x), reorder(y)]);
    expect([rx.status, ry.status]).toEqual([200, 200]);
    const ranks = await t.prisma.race.findMany({ where: { featuredRank: { not: null } }, orderBy: { featuredRank: 'asc' }, select: { id: true, featuredRank: true } });
    expect(ranks.map((r) => r.featuredRank)).toEqual([1, 2, 3]);
    expect([x, y]).toContainEqual(ranks.map((r) => r.id));
  });
});

describe('a race that stops being public leaves the list', () => {
  it.each([['draft'], ['archived']])('moving it to %s removes it and closes the gap', async (status) => {
    const [a, b, c] = [await published(), await published(), await published()] as const;
    for (const r of [a, b, c]) await feature(r.id, r.version);
    const bNow = (await admin.get(`/admin/catalogue/races/${b.id}`)).body;
    expect((await admin.post(`/admin/catalogue/races/${b.id}/status`, { status, version: bNow.version })).status).toBe(200);
    expect(await order()).toEqual([a.slug, c.slug]);
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: b.id } })).featuredRank).toBeNull();
    expect((await anonymous(t).get('/catalogue/featured-races')).body.items.map((r: { slug: string }) => r.slug)).toEqual([a.slug, c.slug]);
    const ranks = (await t.prisma.race.findMany({ where: { featuredRank: { not: null } }, orderBy: { featuredRank: 'asc' } })).map((r) => r.featuredRank);
    expect(ranks).toEqual([1, 2]);
    const audit = await t.prisma.auditLog.findFirst({ where: { entityType: 'Race', entityId: b.id, action: 'catalogue.race.status_changed' }, orderBy: { occurredAt: 'desc' } });
    expect(JSON.stringify(audit?.changes)).toContain('featuredRank');
  });

  it('publishing again does not bring it back on its own', async () => {
    const a = await published();
    await feature(a.id, a.version);
    const now = (await admin.get(`/admin/catalogue/races/${a.id}`)).body;
    const draft = (await admin.post(`/admin/catalogue/races/${a.id}/status`, { status: 'draft', version: now.version })).body;
    await admin.post(`/admin/catalogue/races/${a.id}/status`, { status: 'published', version: draft.version });
    expect(await order()).toEqual([]);
  });
});

describe('the database refuses what the service would not allow', () => {
  it('two races cannot share a position', async () => {
    const a = await published();
    const b = await published();
    await t.prisma.$executeRaw`UPDATE races SET "featuredRank" = 1 WHERE id = ${a.id}::uuid`;
    await expect(t.prisma.$executeRaw`UPDATE races SET "featuredRank" = 1 WHERE id = ${b.id}::uuid`).rejects.toThrow();
  });

  it.each([[0], [1001], [-1]])('a position of %i is refused', async (rank) => {
    const a = await published();
    await expect(t.prisma.$executeRaw`UPDATE races SET "featuredRank" = ${rank} WHERE id = ${a.id}::uuid`).rejects.toThrow();
  });

  it('a draft or a deleted race cannot hold a position', async () => {
    const draft = (await admin.post('/admin/catalogue/races', raceBody())).body;
    await expect(t.prisma.$executeRaw`UPDATE races SET "featuredRank" = 5 WHERE id = ${draft.id}::uuid`).rejects.toThrow();
    const a = await published();
    await expect(t.prisma.$executeRaw`UPDATE races SET "featuredRank" = 5, "deletedAt" = now() WHERE id = ${a.id}::uuid`).rejects.toThrow();
  });
});

describe('who may change the list', () => {
  it('staff who can only read the catalogue may list but not change', async () => {
    const reader = await staffClient(t, [P.raceRead]);
    const a = await published();
    expect((await reader.get('/admin/catalogue/featured-races')).status).toBe(200);
    expect((await feature(a.id, a.version, true, reader)).status).toBe(403);
    expect((await reorder([a.id], reader)).status).toBe(403);
    expect(await order()).toEqual([]);
  });

  it('staff with no catalogue permission cannot even list; a visitor gets 401', async () => {
    const nobody = await staffClient(t, []);
    expect((await nobody.get('/admin/catalogue/featured-races')).status).toBe(403);
    expect((await t.http().get('/admin/catalogue/featured-races')).status).toBe(401);
  });

  it('the public list needs no sign-in and is empty when nothing is featured', async () => {
    const res = await anonymous(t).get('/catalogue/featured-races');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });
});
