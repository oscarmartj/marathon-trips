import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LEAVING_SOON_DAYS, LEAVING_SOON_SLUG, MAX_COLLECTION_RACES } from '@mt/shared';
import { TestApp, makeApp } from '../../support/auth';
import { Client, P, anonymous, closeCatalogue, raceBody, slug, staffClient } from '../../support/catalogue';
import { clearOfUtcMidnight } from '../../support/trip';

// Task 17.3: race collections managed in the panel, the public list, the race filter and the automatic "Leaving soon".
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => closeCatalogue(t));

const en = (s: string) => ({ 'en-AU': s });
const dayOffset = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

interface Made { id: string; slug: string; version: number }
/** A race; `published` also announces its edition so the public list shows it. */
async function race(o: { published?: boolean; startDate?: string; dateStatus?: 'provisional' | 'confirmed'; announce?: boolean } = {}): Promise<Made & { editionId: string }> {
  const { published = true, startDate = '2027-10-30', dateStatus = 'confirmed', announce = true } = o;
  const created = (await admin.post('/admin/catalogue/races', raceBody({ firstEdition: { startDate, dateStatus } }))).body as Made;
  const detail = (await admin.get(`/admin/catalogue/races/${created.id}`)).body;
  const editionId = detail.editions[0].id as string;
  let version = detail.version as number;
  if (published) version = (await admin.post(`/admin/catalogue/races/${created.id}/status`, { status: 'published', version })).body.version;
  if (announce) {
    const ed = (await admin.get(`/admin/catalogue/editions/${editionId}`)).body;
    expect((await admin.post(`/admin/catalogue/editions/${editionId}/status`, { status: 'announced', version: ed.version })).status).toBe(200);
  }
  return { id: created.id, slug: created.slug, version, editionId };
}
const body = (over: Record<string, unknown> = {}) => ({ slug: slug('col'), name: en('Most extreme'), ...over });
const make = async (over: Record<string, unknown> = {}, c: Client = admin) => (await c.post('/admin/catalogue/collections', body(over))).body as Made & { published: boolean; races: unknown[] };
const setRaces = (id: string, version: number, raceIds: string[], c: Client = admin) => c.put(`/admin/catalogue/collections/${id}/races`, { version, raceIds });
const publicList = async () => (await anonymous(t).get('/catalogue/collections')).body.items as Array<{ slug: string; name: Record<string, string>; description: Record<string, string>; automatic: boolean; raceCount: number }>;
const filtered = async (collection: string, extra = '') => (await anonymous(t).get(`/catalogue/races?collection=${collection}${extra}`)).body as { items: Array<{ slug: string }>; total: number };

describe('race collections: managing them', () => {
  it('creates a collection (unpublished, order 0), audits it, and reads it back', async () => {
    const c = await make({ description: en('The toughest courses.'), displayOrder: 3 });
    expect(c).toMatchObject({ published: false, version: 0, displayOrder: 3, description: en('The toughest courses.'), races: [] });
    const audit = await t.prisma.auditLog.findMany({ where: { entityType: 'RaceCollection', entityId: c.id, action: 'catalogue.collection.created' } });
    expect(audit).toHaveLength(1);
    expect((await admin.get(`/admin/catalogue/collections/${c.id}`)).body).toMatchObject({ slug: c.slug });
    const list = (await admin.get('/admin/catalogue/collections')).body;
    expect(list.items.find((x: { id: string }) => x.id === c.id)).toMatchObject({ raceCount: 0, published: false });
    expect(list.automatic).toMatchObject({ slug: LEAVING_SOON_SLUG, windowDays: LEAVING_SOON_DAYS });
  });

  it('edits fields, bumps the version and audits before and after', async () => {
    const c = await make();
    const res = await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version, name: en('Big city classics'), published: true, displayOrder: 7, reason: 'Launch' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: en('Big city classics'), published: true, displayOrder: 7, version: c.version + 1 });
    const audit = await t.prisma.auditLog.findMany({ where: { entityId: c.id, action: 'catalogue.collection.updated' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.changes).toMatchObject({ published: { before: false, after: true }, displayOrder: { before: 0, after: 7 } });
  });

  it('sets the races as a whole, audits the ids, and a second call replaces the first', async () => {
    const [a, b, c2] = [await race(), await race(), await race()];
    const c = await make();
    const first = await setRaces(c.id, c.version, [a.id, b.id]);
    expect(first.status).toBe(200);
    expect(first.body.races.map((r: { id: string }) => r.id).sort()).toEqual([a.id, b.id].sort());
    const second = await setRaces(c.id, first.body.version, [b.id, c2.id]);
    expect(second.body.races.map((r: { id: string }) => r.id).sort()).toEqual([b.id, c2.id].sort());
    expect(second.body.version).toBe(c.version + 2);
    const audit = await t.prisma.auditLog.findMany({ where: { entityId: c.id, action: 'catalogue.collection.races_set' }, orderBy: { occurredAt: 'asc' } });
    expect(audit).toHaveLength(2);
    expect(audit[1]!.changes).toMatchObject({ raceIds: { before: [a.id, b.id].sort(), after: [b.id, c2.id].sort() } });
    expect((await setRaces(c.id, second.body.version, [])).body.races).toEqual([]);
  });

  it('a race can be in several collections', async () => {
    const r = await race();
    const [c1, c2] = [await make(), await make()];
    await setRaces(c1.id, 0, [r.id]);
    await setRaces(c2.id, 0, [r.id]);
    expect(await t.prisma.raceCollectionRace.count({ where: { raceId: r.id } })).toBe(2);
  });

  it('deleting a collection removes its memberships and keeps the race', async () => {
    const r = await race();
    const c = await make();
    await setRaces(c.id, 0, [r.id]);
    expect((await admin.delete(`/admin/catalogue/collections/${c.id}`)).status).toBe(204);
    expect(await t.prisma.raceCollectionRace.count({ where: { collectionId: c.id } })).toBe(0);
    expect(await t.prisma.race.count({ where: { id: r.id } })).toBe(1);
    expect((await admin.get(`/admin/catalogue/collections/${c.id}`)).status).toBe(404);
    expect(await t.prisma.auditLog.count({ where: { entityId: c.id, action: 'catalogue.collection.deleted' } })).toBe(1);
  });
});

describe('race collections: refusals', () => {
  it('409 collection_slug_taken on create and on edit', async () => {
    const a = await make();
    const dup = await admin.post('/admin/catalogue/collections', body({ slug: a.slug }));
    expect([dup.status, dup.body.code]).toEqual([409, 'collection_slug_taken']);
    const b = await make();
    const edit = await admin.patch(`/admin/catalogue/collections/${b.id}`, { version: b.version, slug: a.slug });
    expect([edit.status, edit.body.code]).toEqual([409, 'collection_slug_taken']);
    expect((await t.prisma.raceCollection.findUniqueOrThrow({ where: { id: b.id } })).version).toBe(b.version);
  });

  it.each([
    ['the reserved slug', { slug: LEAVING_SOON_SLUG }],
    ['an uppercase slug', { slug: 'Big-City' }],
    ['an empty name', { name: en('') }],
    ['a name without en-AU', { name: { 'es-ES': 'Los más duros' } }],
    ['a name over 60 characters', { name: en('x'.repeat(61)) }],
    ['a description over 200 characters', { description: en('x'.repeat(201)) }],
    ['an order of 1000', { displayOrder: 1000 }],
    ['a negative order', { displayOrder: -1 }],
    ['an unknown field', { colour: 'red' }],
  ])('422 for %s', async (_n, over) => {
    const res = await admin.post('/admin/catalogue/collections', body(over));
    expect(res.status).toBe(422);
  });

  it.each([
    ['official in the name', { name: en('Official partner races') }],
    ['accredited in the description', { description: en('Accredited agent trips') }],
    ['guaranteed in the name', { name: en('Guaranteed entry') }],
    ['a Spanish claim in es-ES', { name: { 'en-AU': 'Sold out soon', 'es-ES': 'Plaza garantizada' } }],
  ])('422 collection_claim_text for %s, on create and on edit', async (_n, over) => {
    const res = await admin.post('/admin/catalogue/collections', body(over));
    expect([res.status, res.body.code]).toEqual([422, 'collection_claim_text']);
    const c = await make();
    const edit = await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version, ...over });
    expect([edit.status, edit.body.code]).toEqual([422, 'collection_claim_text']);
    expect((await t.prisma.raceCollection.findUniqueOrThrow({ where: { id: c.id } })).version).toBe(c.version);
  });

  it('409 version_conflict on edit and on set races, and nothing changes', async () => {
    const r = await race();
    const c = await make();
    expect((await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version, published: true })).status).toBe(200);
    const stale = await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version, name: en('Late') });
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
    const staleRaces = await setRaces(c.id, c.version, [r.id]);
    expect([staleRaces.status, staleRaces.body.code]).toEqual([409, 'version_conflict']);
    expect(await t.prisma.raceCollectionRace.count({ where: { collectionId: c.id } })).toBe(0);
  });

  it('422 collection_race_not_found for an unknown race or a deleted one, 422 for duplicates, too many, and a bad id', async () => {
    const r = (await admin.post('/admin/catalogue/races', raceBody())).body as Made;
    const c = await make();
    const unknown = await setRaces(c.id, c.version, ['0190aaaa-0000-7000-8000-000000000000']);
    expect([unknown.status, unknown.body.code]).toEqual([422, 'collection_race_not_found']);
    expect((await admin.delete(`/admin/catalogue/races/${r.id}`)).status).toBe(204);
    const gone = await setRaces(c.id, c.version, [r.id]);
    expect([gone.status, gone.body.code]).toEqual([422, 'collection_race_not_found']);
    const live = await race();
    expect((await setRaces(c.id, c.version, [live.id, live.id])).status).toBe(422);
    expect((await setRaces(c.id, c.version, Array.from({ length: MAX_COLLECTION_RACES + 1 }, () => crypto.randomUUID()))).status).toBe(422);
    expect((await setRaces(c.id, c.version, ['nope'])).status).toBe(422);
    expect(await t.prisma.raceCollectionRace.count({ where: { collectionId: c.id } })).toBe(0);
    expect((await t.prisma.raceCollection.findUniqueOrThrow({ where: { id: c.id } })).version).toBe(c.version);
  });

  it('404 for an unknown collection, 422 for an edit that changes nothing', async () => {
    const missing = '0190aaaa-0000-7000-8000-000000000001';
    expect((await admin.get(`/admin/catalogue/collections/${missing}`)).status).toBe(404);
    expect((await admin.patch(`/admin/catalogue/collections/${missing}`, { version: 0, published: true })).status).toBe(404);
    expect((await setRaces(missing, 0, [])).status).toBe(404);
    expect((await admin.delete(`/admin/catalogue/collections/${missing}`)).status).toBe(404);
    const c = await make();
    expect((await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version })).status).toBe(422);
  });

  it('permissions: a reader may read but not write; no permission and no sign-in are refused', async () => {
    const c = await make();
    const reader = await staffClient(t, [P.raceRead]);
    const nobody = await staffClient(t, [P.packageRead]);
    expect((await reader.get('/admin/catalogue/collections')).status).toBe(200);
    expect((await reader.get(`/admin/catalogue/collections/${c.id}`)).status).toBe(200);
    expect((await reader.post('/admin/catalogue/collections', body())).status).toBe(403);
    expect((await reader.patch(`/admin/catalogue/collections/${c.id}`, { version: 0, published: true })).status).toBe(403);
    expect((await setRaces(c.id, 0, [], reader)).status).toBe(403);
    expect((await reader.delete(`/admin/catalogue/collections/${c.id}`)).status).toBe(403);
    expect((await nobody.get('/admin/catalogue/collections')).status).toBe(403);
    expect((await t.http().get('/admin/catalogue/collections')).status).toBe(401);
    expect((await t.prisma.raceCollection.findUniqueOrThrow({ where: { id: c.id } })).published).toBe(false);
  });
});

describe('race collections: what the public sees', () => {
  it('lists a published collection that holds a visible race, with its text, and hides it while unpublished', async () => {
    const r = await race();
    const c = await make({ name: { 'en-AU': 'Most extreme', 'es-ES': 'Las más extremas' }, description: en('Tough courses.') });
    await setRaces(c.id, c.version, [r.id]);
    expect((await publicList()).find((x) => x.slug === c.slug)).toBeUndefined(); // unpublished
    expect((await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version + 1, published: true })).status).toBe(200);
    expect((await publicList()).find((x) => x.slug === c.slug)).toEqual({ slug: c.slug, name: { 'en-AU': 'Most extreme', 'es-ES': 'Las más extremas' }, description: en('Tough courses.'), automatic: false, raceCount: 1 });
    expect((await filtered(c.slug)).items.map((i) => i.slug)).toEqual([r.slug]);
    // Unpublishing hides both the list entry and the filter.
    await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version + 2, published: false });
    expect((await publicList()).find((x) => x.slug === c.slug)).toBeUndefined();
    expect(await filtered(c.slug)).toMatchObject({ items: [], total: 0 });
  });

  it('hides an empty published collection, and one whose races are all hidden', async () => {
    const empty = await make({ published: true });
    const draft = await race({ published: false, announce: false });
    const hidden = await make({ published: true });
    await setRaces(hidden.id, 0, [draft.id]);
    const list = await publicList();
    expect(list.find((x) => x.slug === empty.slug)).toBeUndefined();
    expect(list.find((x) => x.slug === hidden.slug)).toBeUndefined();
  });

  it('never leaks a draft, demo, archived or deleted race, in the list, the count or the filter', async () => {
    const visible = await race();
    const draft = await race({ published: false, announce: false });
    const archived = await race();
    const deleted = await race();
    const demo = await t.prisma.race.create({ data: { slug: slug('demo'), name: en('Demo run'), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: en('Demo.'), status: 'draft', isDemo: true } });
    const c = await make({ published: true });
    await setRaces(c.id, 0, [visible.id, draft.id, archived.id, deleted.id]);
    await t.prisma.raceCollectionRace.create({ data: { collectionId: c.id, raceId: demo.id } });
    expect((await admin.post(`/admin/catalogue/races/${archived.id}/status`, { status: 'archived', version: archived.version })).status).toBe(200);
    await t.prisma.race.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
    expect((await publicList()).find((x) => x.slug === c.slug)?.raceCount).toBe(1);
    expect((await filtered(c.slug)).items.map((i) => i.slug)).toEqual([visible.slug]);
    // The panel still sees what it should: no deleted race, drafts and the demo race marked.
    const detail = (await admin.get(`/admin/catalogue/collections/${c.id}`)).body.races as Array<{ id: string; isDemo: boolean }>;
    expect(detail.map((r) => r.id)).not.toContain(deleted.id);
    expect(detail.find((r) => r.id === demo.id)?.isDemo).toBe(true);
  });

  it('orders by display order then slug, and puts the automatic collection last', async () => {
    const r = await race();
    const soon = await race({ startDate: dayOffset(10) });
    const [b, a, z] = [await make({ slug: slug('ord-b'), displayOrder: 5, published: true }), await make({ slug: slug('ord-a'), displayOrder: 5, published: true }), await make({ slug: slug('ord-z'), displayOrder: 1, published: true })];
    for (const c of [a, b, z]) await setRaces(c.id, 0, [r.id]);
    const slugs = (await publicList()).map((x) => x.slug);
    const mine = [z.slug, a.slug, b.slug];
    expect(slugs.filter((s) => mine.includes(s))).toEqual(mine);
    expect(slugs.at(-1)).toBe(LEAVING_SOON_SLUG);
    expect((await publicList()).at(-1)).toMatchObject({ automatic: true, name: { 'en-AU': 'Leaving soon' } });
    expect((await filtered(LEAVING_SOON_SLUG, `&q=${soon.slug}`)).items).toHaveLength(1);
  });

  it('drops claim wording stored before the rule, and a name without en-AU', async () => {
    const r = await race();
    const c = await make({ published: true });
    await setRaces(c.id, 0, [r.id]);
    await t.prisma.raceCollection.update({ where: { id: c.id }, data: { name: { 'en-AU': 'Official picks', 'es-ES': 'Las mejores' } } });
    expect((await publicList()).find((x) => x.slug === c.slug)).toBeUndefined();
    await t.prisma.raceCollection.update({ where: { id: c.id }, data: { name: en('Our picks'), description: { 'en-AU': 'Guaranteed fun', 'es-ES': 'Diversión' } } });
    expect((await publicList()).find((x) => x.slug === c.slug)).toMatchObject({ name: en('Our picks'), description: { 'es-ES': 'Diversión' } });
  });
});

describe('race collections: the race list filter', () => {
  it('combines with the other filters, and an unknown slug gives an empty page', async () => {
    const inside = await race({ startDate: '2027-05-15' });
    const other = await race({ startDate: '2027-10-30' });
    const c = await make({ published: true });
    await setRaces(c.id, 0, [inside.id, other.id]);
    expect((await filtered(c.slug)).total).toBe(2);
    expect((await filtered(c.slug, '&month=5')).items.map((i) => i.slug)).toEqual([inside.slug]);
    expect((await filtered(c.slug, `&q=${other.slug}`)).items.map((i) => i.slug)).toEqual([other.slug]);
    expect((await filtered(c.slug, '&country=NZ')).items).toEqual([]);
    expect(await filtered('no-such-collection')).toMatchObject({ items: [], total: 0 });
    expect((await anonymous(t).get('/catalogue/races?collection=Bad_Slug')).status).toBe(422);
  });
});

describe('Leaving soon', () => {
  const inWindow = (slugOf: string) => filtered(LEAVING_SOON_SLUG, `&q=${slugOf}`).then((r) => r.total === 1);

  it('includes a race starting today, inside the window and on its last day; excludes yesterday and one day past it', async () => {
    await clearOfUtcMidnight();
    const cases: Array<[string, number, boolean]> = [['today', 0, true], ['soon', 10, true], ['last day', LEAVING_SOON_DAYS, true], ['yesterday', -1, false], ['past the window', LEAVING_SOON_DAYS + 1, false], ['far away', 400, false]];
    for (const [name, offset, expected] of cases) {
      const r = await race({ startDate: dayOffset(offset) });
      expect([name, await inWindow(r.slug)]).toEqual([name, expected]);
    }
  });

  it('excludes a provisional date, a draft edition, and a draft, deleted or demo race', async () => {
    const provisional = await race({ startDate: dayOffset(20), dateStatus: 'provisional' });
    const draftEdition = await race({ startDate: dayOffset(20), announce: false });
    const draftRace = await race({ published: false, announce: false, startDate: dayOffset(20) });
    const deleted = await race({ startDate: dayOffset(20) });
    await t.prisma.race.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
    const demo = await t.prisma.race.create({ data: { slug: slug('demo'), name: en('Demo run'), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: en('Demo.'), status: 'draft', isDemo: true } });
    await t.prisma.raceEdition.create({ data: { raceId: demo.id, year: 2027, startDate: new Date(`${dayOffset(20)}T00:00:00Z`), dateStatus: 'confirmed', status: 'announced' } });
    for (const r of [provisional, draftEdition, draftRace, deleted, demo]) expect([r.slug, await inWindow(r.slug)]).toEqual([r.slug, false]);
  });

  it('cannot be created, edited or filled by hand', async () => {
    expect((await admin.post('/admin/catalogue/collections', body({ slug: LEAVING_SOON_SLUG }))).status).toBe(422);
    const c = await make();
    expect((await admin.patch(`/admin/catalogue/collections/${c.id}`, { version: c.version, slug: LEAVING_SOON_SLUG })).status).toBe(422);
    // The database refuses it too.
    await expect(t.prisma.raceCollection.create({ data: { slug: LEAVING_SOON_SLUG, name: en('x') } })).rejects.toThrow();
  });
});
