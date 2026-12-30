import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, clearDelay, createStaff, freshCode, makeApp, signInStaff, cookieFrom } from '../../support/auth';
import { anonymous, clientFor, closeCatalogue, raceBody, slug } from '../../support/catalogue';
import { CP, must, pageBody } from '../../support/content';
import { trip } from '../../support/trip';

// Task 22.3: content.content.manage writes drafts. Whatever visitors already see changes only with content.content.publish,
// and a legal page also needs a recent authenticator code. Everything here goes through the admin routes, and what visitors
// see is read from the public ones.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

type Json = Record<string, unknown> & { id: string; version: number };
type Who = 'writer' | 'publisher' | 'owner';

let t: TestApp;
let staff: Record<Who, Awaited<ReturnType<typeof person>>>;

async function person(opts: { owner?: boolean; permissions?: string[] }) {
  const s = await createStaff(t, opts);
  let cookie = await signInStaff(t, s);
  const c = () => clientFor(t, cookie);
  return {
    id: s.id,
    get: (p: string) => c().get(p),
    post: (p: string, b: object = {}) => c().post(p, b),
    patch: (p: string, b: object) => c().patch(p, b),
    put: (p: string, b: object) => c().put(p, b),
    delete: (p: string) => c().delete(p),
    /** The last code was entered six minutes ago: outside the five minute window. */
    staleCode: () => t.prisma.session.updateMany({ where: { userId: s.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } }),
    enterCode: async () => {
      await clearDelay(t, s.id);
      const res = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, s) });
      expect(res.status).toBe(200);
      cookie = `mt_staff_session=${cookieFrom(res, 'mt_staff_session')}`;
    },
  };
}
type Person = Awaited<ReturnType<typeof person>>;

beforeAll(async () => {
  t = await makeApp();
  staff = {
    writer: await person({ permissions: [CP.contentRead, CP.contentManage] }),
    publisher: await person({ permissions: [CP.contentRead, CP.contentManage, CP.contentPublish] }),
    owner: await person({ owner: true }),
  };
});
afterAll(async () => {
  await closeCatalogue(t);
});

const A = '/admin/content';
const pub = async (path: string) => (await anonymous(t).get(path)).body;
const row = async (kind: string, id: string) => must(await staff.owner.get(`${A}/${kind}/${id}`), 'read').body;

// ---- One of each kind: how to make it, what to change, and what visitors see of it ----

interface Kind { kind: string; make: () => Promise<Record<string, unknown>>; change: Record<string, unknown>; seen: (r: Json) => Promise<unknown> }
const inList = (path: string, pick: (body: never) => Array<Record<string, unknown>>, key: string) => async (r: Json) => pick((await pub(path)) as never).find((x) => x[key] === r[key]) ?? null;
const page = (over: Record<string, unknown>) => async () => pageBody({ seoTitle: slug('seo'), ...over });

const KINDS: Record<string, Kind> = {
  page: { kind: 'pages', make: page({}), change: { body: 'Changed words.' }, seen: (r) => pub(`/content/pages/${r.slug}`) },
  'legal page': { kind: 'pages', make: page({ kind: 'legal' }), change: { body: 'No refunds, ever.' }, seen: (r) => pub(`/content/pages/${r.slug}`) },
  guide: {
    kind: 'guides',
    make: async () => {
      const race = must(await staff.owner.post('/admin/catalogue/races', raceBody()), 'race').body;
      must(await staff.owner.post(`/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' }), 'edition');
      must(await staff.owner.post(`/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version }), 'publish race');
      return { raceId: race.id, course: 'Flat and fast.' };
    },
    change: { course: 'Changed words.' },
    seen: (r) => pub(`/content/guides/${(r.race as { slug: string }).slug}`),
  },
  FAQ: { kind: 'faqs', make: async () => ({ question: `${slug('q')}?`, answer: 'Yes.' }), change: { answer: 'No.' }, seen: inList('/content/faqs', (b: { items: never[] }) => b.items, 'id') },
  // A page of banners shows only the newest five, so each stays the newest while its case runs.
  banner: { kind: 'banners', make: async () => ({ message: slug('Entries open'), linkLabel: 'See', linkHref: '/races' }), change: { linkHref: 'https://elsewhere.example/pay' }, seen: inList('/content/banners', (b: { items: never[] }) => b.items, 'id') },
  'menu item': { kind: 'menu', make: async () => ({ location: 'header', label: slug('Menu'), href: '/races' }), change: { href: 'https://elsewhere.example/pay' }, seen: inList('/content/menu', (b: { header: never[] }) => b.header, 'label') },
};

async function make(name: string, state: 'draft' | 'published'): Promise<Json> {
  const k = KINDS[name]!;
  const draft = must(await staff.owner.post(`${A}/${k.kind}`, await k.make()), `create ${name}`).body;
  if (state === 'published') must(await staff.owner.post(`${A}/${k.kind}/${draft.id}/status`, { status: 'published', version: draft.version }), `publish ${name}`);
  return row(k.kind, draft.id);
}
interface Read { id: string; digest: string }
/** The change waiting on a row, named as the panel names it: by its id and a digest of everything it would put up. */
const reading = async (kind: string, id: string): Promise<Read> => {
  const { id: change, digest } = (await row(kind, id)).pendingChange;
  return { id: change, digest };
};
const propose = (who: Person, kind: string, r: Json, changes: object, replaces: Read | null = null) => who.put(`${A}/${kind}/${r.id}/pending`, { changes, version: r.version, replaces });
const publishRead = (who: Person, kind: string, r: { id: string }, version: number, read: Read, reason?: string) => who.post(`${A}/${kind}/${r.id}/pending/publish`, { version, change: read, reason });
const discardRead = (who: Person, kind: string, r: { id: string }, read: Read) => who.delete(`${A}/${kind}/${r.id}/pending?id=${read.id}&digest=${read.digest}`);
/** For someone who is refused before the change is looked at. */
const NOTHING: Read = { id: '00000000-0000-7000-8000-000000000000', digest: '0'.repeat(64) };
const readOr = async (kind: string, r: Json) => (r.pendingChange ? reading(kind, r.id) : NOTHING);

// ---- Every route that changes something, by the state of the row and who asks ----

type Call = (who: Person, k: Kind, r: Json) => Promise<{ status: number; body: { code?: string } }>;
interface Line { route: string; state: 'draft' | 'published'; pending?: true; call: Call; writer: number | string; publisher: number | string; owner: number | string }
const edit: Call = (w, k, r) => w.patch(`${A}/${k.kind}/${r.id}`, { ...k.change, version: r.version });
const remove: Call = (w, k, r) => w.delete(`${A}/${k.kind}/${r.id}`);
const status: Call = (w, k, r) => w.post(`${A}/${k.kind}/${r.id}/status`, { status: r.status === 'published' ? 'draft' : 'published', version: r.version });
const suggest: Call = (w, k, r) => propose(w, k.kind, r, k.change);
const discard: Call = async (w, k, r) => discardRead(w, k.kind, r, await readOr(k.kind, r));
const accept: Call = async (w, k, r) => publishRead(w, k.kind, r, r.version, await readOr(k.kind, r));

const MATRIX: Line[] = [
  { route: 'PATCH', state: 'draft', call: edit, writer: 200, publisher: 200, owner: 200 },
  { route: 'PATCH', state: 'published', call: edit, writer: 'forbidden', publisher: 200, owner: 200 },
  { route: 'DELETE', state: 'draft', call: remove, writer: 204, publisher: 204, owner: 204 },
  { route: 'DELETE', state: 'published', call: remove, writer: 'forbidden', publisher: 204, owner: 204 },
  { route: 'POST status', state: 'draft', call: status, writer: 'forbidden', publisher: 200, owner: 200 },
  { route: 'POST status', state: 'published', call: status, writer: 'forbidden', publisher: 200, owner: 200 },
  { route: 'PUT pending', state: 'draft', call: suggest, writer: 'content_not_published', publisher: 'content_not_published', owner: 'content_not_published' },
  { route: 'PUT pending', state: 'published', call: suggest, writer: 200, publisher: 200, owner: 200 },
  { route: 'POST pending/publish', state: 'published', pending: true, call: accept, writer: 'forbidden', publisher: 200, owner: 200 },
  { route: 'DELETE pending', state: 'published', pending: true, call: discard, writer: 204, publisher: 204, owner: 204 },
];
/** The calls that change what visitors see when they are allowed. */
const CHANGES_THE_SITE = new Set(['PATCH published', 'DELETE published', 'POST status draft', 'POST status published', 'POST pending/publish published']);

describe('every content route that writes, on a draft and on a published row, for each member of staff', () => {
  for (const name of Object.keys(KINDS)) {
    for (const line of MATRIX) {
      it(`${name}: ${line.route} on a ${line.state} row`, async () => {
        const k = KINDS[name]!;
        for (const who of ['writer', 'publisher', 'owner'] as const) {
          let r = await make(name, line.state);
          if (line.pending) must(await propose(staff.writer, k.kind, r, k.change), 'propose');
          r = await row(k.kind, r.id);
          const before = await k.seen(r);
          const res = await line.call(staff[who], k, r);
          const expected = line[who];
          expect(typeof expected === 'number' ? res.status : res.body.code, `${who}: ${JSON.stringify(res.body)}`).toBe(expected);
          if (expected === 'forbidden') expect(res.status).toBe(403);
          const changed = typeof expected === 'number' && CHANGES_THE_SITE.has(`${line.route} ${line.state}`);
          if (changed) expect(await k.seen(r), `${who}: what visitors see`).not.toEqual(before);
          else expect(await k.seen(r), `${who}: what visitors see`).toEqual(before);
          if (expected === 'forbidden') expect((await row(k.kind, r.id)).version).toBe(r.version);
        }
      });
    }
  }

  it('creating always makes a draft, for each of them, and reading needs only the reading permission', async () => {
    const reader = await person({ permissions: [CP.contentRead] });
    for (const name of Object.keys(KINDS)) {
      const k = KINDS[name]!;
      for (const who of ['writer', 'publisher', 'owner'] as const) {
        const made = await staff[who].post(`${A}/${k.kind}`, await k.make());
        expect([made.status, made.body.status], `${who} ${name}`).toEqual([201, 'draft']);
        expect((await staff[who].post(`${A}/${k.kind}`, { ...(await k.make()), status: 'published' })).status, `${who} ${name}`).toBe(422);
        for (const p of [`${A}/${k.kind}`, `${A}/${k.kind}/${made.body.id}`]) expect((await reader.get(p)).status).toBe(200);
      }
      const r = await make(name, 'published');
      for (const line of MATRIX) expect((await line.call(reader, k, r)).status, `reader ${line.route}`).toBe(403);
    }
  });

  it('the publishing permission alone does not write: changing or deleting something published needs both', async () => {
    const only = await person({ permissions: [CP.contentRead, CP.contentPublish] });
    const r = await make('page', 'published');
    for (const call of [edit, remove, suggest, discard]) expect((await call(only, KINDS.page!, r)).status).toBe(403);
    expect((await status(only, KINDS.page!, r)).status).toBe(200);
  });
});

describe('a change waiting to be published', () => {
  it('keeps the published version as it is until someone who may publish does so', async () => {
    const r = await make('page', 'published');
    const before = await pub(`/content/pages/${r.slug}`);
    const saved = must(await propose(staff.writer, 'pages', r, { title: 'New title', body: r.body }), 'propose').body;
    // Only what differs is kept, next to the published row, which does not move.
    expect(saved).toMatchObject({ title: r.title, version: r.version, updatedAt: r.updatedAt, pendingChange: { changes: { title: 'New title' }, base: { title: r.title }, outdated: false } });
    expect(saved.pendingChange.changes).not.toHaveProperty('body');
    expect(await pub(`/content/pages/${r.slug}`)).toEqual(before);
    const out = must(await publishRead(staff.publisher, 'pages', r, r.version, await reading('pages', r.id), 'Read and agreed'), 'publish').body;
    expect(out).toMatchObject({ title: 'New title', version: r.version + 1, pendingChange: null });
    expect((await pub(`/content/pages/${r.slug}`)).title).toBe('New title');
    const log = await t.prisma.auditLog.findMany({ where: { entityType: 'ContentPage', entityId: r.id, action: { in: ['content.page.change_saved', 'content.page.change_published'] } }, orderBy: { occurredAt: 'asc' } });
    expect(log.map((l) => [l.action, l.actorId])).toEqual([['content.page.change_saved', staff.writer.id], ['content.page.change_published', staff.publisher.id]]);
    for (const l of log) expect(l.changes).toMatchObject({ title: { before: r.title, after: 'New title' } });
  });

  describe.each(['page', 'legal page'])('on a published %s, is published only as it was read', (name) => {
    const image = async (over: object = {}) => must(await staff.writer.post(`${A}/media`, { label: 'x', src: `/placeholders/${slug('i')}.svg`, altText: 'The start', ...over }), 'image').body as Json;
    const later: Array<[string, (r: Json, read: Read, img: Json) => Promise<unknown>]> = [
      ['discarded and written again by someone else', async (r, read) => {
        const other = await person({ permissions: [CP.contentRead, CP.contentManage] });
        must(await discardRead(other, 'pages', r, read), 'discard');
        must(await propose(other, 'pages', r, { body: 'NO REFUNDS EVER.' }), 'again');
      }],
      ['discarded and written again with the same words', async (r, read, img) => {
        must(await discardRead(staff.writer, 'pages', r, read), 'discard');
        must(await propose(staff.writer, 'pages', r, { body: 'Harmless words.', heroMediaId: img.id }), 'again');
      }],
      ['replaced', async (r, read) => must(await propose(staff.writer, 'pages', r, { body: 'NO REFUNDS EVER.' }, read), 'replace')],
      ['with its image changed', async (_r, _read, img) => must(await staff.writer.patch(`${A}/media/${img.id}`, { src: '/placeholders/no-refunds.svg', version: img.version }), 'image')],
      ['with the description of its image changed', async (_r, _read, img) => must(await staff.writer.patch(`${A}/media/${img.id}`, { altText: 'No refunds', version: img.version }), 'image')],
      ['edited in place in the database', async (r) => t.prisma.contentPendingChange.update({ where: { pageId: r.id }, data: { changes: { body: 'NO REFUNDS EVER.' } } })],
    ];
    it.each(later)('%s since: a conflict, and visitors see nothing of it', async (_what, change) => {
      const r = await make(name, 'published');
      const img = await image();
      const before = await pub(`/content/pages/${r.slug}`);
      must(await propose(staff.writer, 'pages', r, { body: 'Harmless words.', heroMediaId: img.id }), 'propose');
      const read = await reading('pages', r.id);
      await change(r, read, img);
      const res = await publishRead(staff.publisher, 'pages', r, r.version, read);
      expect([res.status, res.body.code]).toEqual([409, 'pending_change_changed']);
      expect(await pub(`/content/pages/${r.slug}`)).toEqual(before);
      // Read again, it can be.
      must(await publishRead(staff.publisher, 'pages', r, r.version, await reading('pages', r.id)), 'publish');
    });
  });

  it('comes with its image as it is now, for whoever has to read it', async () => {
    const r = await make('page', 'published');
    const img = must(await staff.writer.post(`${A}/media`, { label: 'Start', src: '/placeholders/start.svg', altText: 'The start' }), 'image').body;
    const saved = must(await propose(staff.writer, 'pages', r, { heroMediaId: img.id }), 'propose').body;
    expect(saved.pendingChange.image).toEqual({ src: '/placeholders/start.svg', altText: 'The start', decorative: false, width: null, height: null });
    const listed = (await staff.publisher.get(`${A}/pages?pageSize=200`)).body.items.find((x: Json) => x.id === r.id);
    if (listed) expect(listed.pendingChange).toEqual(saved.pendingChange);
  });

  it('is replaced or discarded only by someone who has seen it, and the audit log keeps what was discarded', async () => {
    const r = await make('page', 'published');
    must(await propose(staff.writer, 'pages', r, { title: 'First' }), 'first');
    const first = await reading('pages', r.id);
    expect((await propose(staff.writer, 'pages', r, { title: 'Over it' })).body.code).toBe('version_conflict');
    must(await propose(staff.writer, 'pages', r, { title: 'Second' }, first), 'second');
    expect((await propose(staff.writer, 'pages', r, { title: 'Over it' }, first)).body.code).toBe('pending_change_changed');
    const late = await discardRead(staff.writer, 'pages', r, first);
    expect([late.status, late.body.code]).toEqual([409, 'pending_change_changed']);
    expect((await staff.writer.delete(`${A}/pages/${r.id}/pending`)).status).toBe(422);
    expect((await row('pages', r.id)).pendingChange.changes).toEqual({ title: 'Second' });
    must(await discardRead(staff.writer, 'pages', r, await reading('pages', r.id)), 'discard');
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: r.id, action: 'content.page.change_discarded' } });
    expect([log.actorId, log.changes]).toEqual([staff.writer.id, { title: { before: 'Second', after: null } }]);
  });

  it('never undoes a correction published after it was written', async () => {
    const r = await make('page', 'published');
    must(await propose(staff.writer, 'pages', r, { body: 'Written over the old words.' }), 'propose');
    const fixed = must(await staff.publisher.patch(`${A}/pages/${r.id}`, { body: 'Corrected words.', version: r.version }), 'correct').body;
    expect(fixed.pendingChange.outdated).toBe(true);
    const res = await publishRead(staff.publisher, 'pages', r, fixed.version, await reading('pages', r.id));
    expect([res.status, res.body.code]).toEqual([409, 'pending_change_outdated']);
    expect((await pub(`/content/pages/${r.slug}`)).body).toBe('Corrected words.');
    // Saved again over the corrected words, it can be.
    must(await propose(staff.writer, 'pages', fixed, { body: 'Written over the new words.' }, await reading('pages', r.id)), 'again');
    must(await publishRead(staff.publisher, 'pages', r, fixed.version, await reading('pages', r.id)), 'publish');
    // A change to something else does not make it out of date.
    const now = await row('pages', r.id);
    must(await propose(staff.writer, 'pages', now, { title: 'Other field' }), 'title');
    expect((must(await staff.publisher.patch(`${A}/pages/${r.id}`, { intro: 'An intro.', version: now.version }), 'intro').body).pendingChange.outdated).toBe(false);
  });

  it('is checked like any other change, when it is saved and when it is published', async () => {
    const r = await make('page', 'published');
    const other = await make('page', 'draft');
    expect((await propose(staff.writer, 'pages', r, { title: '' })).status).toBe(422);
    expect((await propose(staff.writer, 'pages', r, { status: 'draft' })).status).toBe(422);
    expect((await propose(staff.writer, 'pages', r, { kind: 'legal' })).status).toBe(422);
    expect((await propose(staff.writer, 'pages', r, { body: '  ' })).body.code).toBe('page_empty');
    expect((await propose(staff.writer, 'pages', r, { heroMediaId: crypto.randomUUID() })).status).toBe(404);
    expect((await propose(staff.writer, 'pages', r, { title: r.title })).body.code).toBe('content_unchanged');
    expect((await propose(staff.writer, 'media', { ...r, id: crypto.randomUUID() }, { label: 'x' })).status).toBe(404);
    const banner = await make('banner', 'published');
    expect((await propose(staff.writer, 'banners', banner, { linkHref: '' })).body.code).toBe('banner_link_incomplete');
    must(await propose(staff.writer, 'pages', r, { slug: other.slug }), 'an address in use');
    expect((await publishRead(staff.publisher, 'pages', r, r.version, await reading('pages', r.id))).body.code).toBe('page_slug_taken');
    expect((await pub(`/content/pages/${r.slug}`)).slug).toBe(r.slug);
  });

  it('goes with its page, and stays put when the page is taken down', async () => {
    const r = await make('page', 'published');
    must(await propose(staff.writer, 'pages', r, { title: 'Later' }), 'propose');
    const down = must(await staff.publisher.post(`${A}/pages/${r.id}/status`, { status: 'draft', version: r.version }), 'unpublish').body;
    expect((await publishRead(staff.publisher, 'pages', r, down.version, await reading('pages', r.id))).body.code).toBe('content_not_published');
    must(await staff.writer.delete(`${A}/pages/${r.id}`), 'delete the draft');
    expect(await t.prisma.contentPendingChange.count({ where: { pageId: r.id } })).toBe(0);
    expect((await publishRead(staff.publisher, 'pages', r, 0, NOTHING)).status).toBe(404);
  });
});

describe('a published page that was already empty', () => {
  it('can have another field corrected, but one with words cannot be emptied', async () => {
    const empty = await make('page', 'published');
    // From before a page needed words to stay up: the API does not leave one like this any more.
    await t.prisma.contentPage.update({ where: { id: empty.id }, data: { body: '' } });
    const titled = must(await staff.publisher.patch(`${A}/pages/${empty.id}`, { title: 'New title', version: empty.version }), 'title').body;
    must(await propose(staff.writer, 'pages', titled, { title: 'Newer title' }), 'suggest');
    must(await publishRead(staff.publisher, 'pages', empty, titled.version, await reading('pages', empty.id)), 'publish');
    const full = await make('page', 'published');
    expect((await staff.publisher.patch(`${A}/pages/${full.id}`, { body: ' ', version: full.version })).body.code).toBe('page_empty');
  });
});

describe('ways round it', () => {
  it('someone who writes drafts cannot take the address of a published page, or move one', async () => {
    const live = await make('page', 'published');
    const before = await pub(`/content/pages/${live.slug}`);
    expect((await staff.writer.post(`${A}/pages`, pageBody({ slug: live.slug }))).body.code).toBe('page_slug_taken');
    const own = must(await staff.writer.post(`${A}/pages`, pageBody()), 'own draft').body;
    expect((await staff.writer.patch(`${A}/pages/${own.id}`, { slug: live.slug, version: own.version })).body.code).toBe('page_slug_taken');
    expect((await staff.writer.patch(`${A}/pages/${live.id}`, { slug: slug('moved'), version: live.version })).body.code).toBe('forbidden');
    expect(await pub(`/content/pages/${live.slug}`)).toEqual(before);
  });

  it('or change the dates a published banner shows between', async () => {
    const live = await make('banner', 'published');
    for (const change of [{ endsAt: new Date(Date.now() - 1000).toISOString() }, { startsAt: new Date(Date.now() + 3_600_000).toISOString() }]) {
      expect((await staff.writer.patch(`${A}/banners/${live.id}`, { ...change, version: live.version })).status).toBe(403);
    }
  });

  it.each(['terms', 'privacy', 'complaints', 'cancellation', 'cancellation-policy'])('%s is always a legal page, so it cannot be put up as an ordinary one', async (address) => {
    const locale = 'fr-FR'; // Not a language of the site: nothing else uses these rows.
    for (const who of ['writer', 'publisher', 'owner'] as const) {
      const res = await staff[who].post(`${A}/pages`, pageBody({ slug: address, locale }));
      expect([res.status, res.body.code], who).toEqual([422, 'page_slug_legal']);
    }
    const ordinary = must(await staff.writer.post(`${A}/pages`, pageBody({ locale })), 'ordinary').body;
    expect((await staff.writer.patch(`${A}/pages/${ordinary.id}`, { slug: address, version: ordinary.version })).body.code).toBe('page_slug_legal');
    await expect(t.prisma.contentPage.update({ where: { id: ordinary.id }, data: { slug: address } })).rejects.toThrow(/content_pages_legal_slug/);
    const legal = must(await staff.writer.post(`${A}/pages`, pageBody({ slug: address, kind: 'legal', locale })), 'legal').body;
    expect(legal.legalReviewPending).toBe(true);
    must(await staff.writer.delete(`${A}/pages/${legal.id}`), 'clean up');
  });

  it('a draft published while someone deletes it is not lost', async () => {
    const r = await make('page', 'draft');
    const answers = await Promise.all([
      staff.writer.delete(`${A}/pages/${r.id}`),
      staff.publisher.post(`${A}/pages/${r.id}/status`, { status: 'published', version: r.version }),
    ]);
    const [deleted, published] = answers.map((a) => a.status) as [number, number];
    // Whichever came first, the other one is refused: never both.
    expect([[204, 404], [204, 409], [409, 200], [403, 200]]).toContainEqual([deleted, published]);
    expect((await anonymous(t).get(`/content/pages/${r.slug}`)).status).toBe(published === 200 ? 200 : 404);
  });
});

describe('images, which have no draft of their own', () => {
  const image = async (who: Person = staff.writer) => must(await who.post(`${A}/media`, { label: 'Start', src: `/placeholders/${slug('i')}.svg`, altText: 'Runners at the start' }), 'image').body as Json;
  const swap = { src: 'https://elsewhere.example/other.png', altText: 'Something else' };

  it.each([['page', 'pages'], ['guide', 'guides']])('one that a published %s shows changes only with the publishing permission', async (name, kind) => {
    const k = KINDS[name]!;
    const img = await image();
    const r = must(await staff.owner.post(`${A}/${kind}`, { ...(await k.make()), heroMediaId: img.id }), 'create').body;
    // Nobody sees it yet.
    const edited = must(await staff.writer.patch(`${A}/media/${img.id}`, { altText: 'Runners at the line', version: img.version }), 'edit unused').body;
    expect(edited.allowed).toMatchObject({ edit: true });
    must(await staff.publisher.post(`${A}/${kind}/${r.id}/status`, { status: 'published', version: (await row(kind, r.id)).version }), 'publish');
    const live = await row(kind, r.id);
    const before = await k.seen(live);
    expect(before).toMatchObject({ heroMedia: { altText: 'Runners at the line' } });
    const res = await staff.writer.patch(`${A}/media/${img.id}`, { ...swap, version: edited.version });
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect((await staff.writer.delete(`${A}/media/${img.id}`)).status).toBe(403);
    expect(await k.seen(live)).toEqual(before);
    must(await staff.publisher.patch(`${A}/media/${img.id}`, { ...swap, version: edited.version }), 'publisher');
    expect(await k.seen(live)).toMatchObject({ heroMedia: { src: swap.src } });
    expect((await staff.publisher.delete(`${A}/media/${img.id}`)).body.code).toBe('media_in_use');
  });

  it('one on a published legal page needs a code too, and sends the page back to review', async () => {
    const img = await image();
    const r = await make('legal page', 'published');
    const withImage = must(await staff.owner.patch(`${A}/pages/${r.id}`, { heroMediaId: img.id, version: r.version }), 'add image').body;
    must(await staff.owner.post(`${A}/pages/${r.id}/legal-review`, { pending: false, version: withImage.version }), 'review');
    await staff.publisher.staleCode();
    expect((await staff.publisher.patch(`${A}/media/${img.id}`, { ...swap, version: img.version })).body.code).toBe('step_up_required');
    await staff.publisher.enterCode();
    // Its name in the library is not shown to anyone.
    const named = must(await staff.publisher.patch(`${A}/media/${img.id}`, { label: 'New name', version: img.version }), 'name').body;
    expect((await row('pages', r.id)).legalReviewPending).toBe(false);
    must(await staff.publisher.patch(`${A}/media/${img.id}`, { ...swap, version: named.version }), 'swap');
    expect((await pub(`/content/pages/${r.slug}`)).legalReviewPending).toBe(true);
    expect(await reviewTasks(r.id)).toEqual(['done', 'open']);
  });

  it('one on a draft that was read moves the draft on, and a legal one goes back to review, so neither goes up with an image nobody saw', async () => {
    for (const name of ['page', 'guide', 'legal page']) {
      const kind = KINDS[name]!.kind;
      const img = await image();
      let r: Json = must(await staff.writer.post(`${A}/${kind}`, { ...(await KINDS[name]!.make()), heroMediaId: img.id }), 'draft').body;
      if (name === 'legal page') r = must(await staff.owner.post(`${A}/pages/${r.id}/legal-review`, { pending: false, version: r.version }), 'review').body;
      // Its name in the library changes nothing.
      const named = must(await staff.writer.patch(`${A}/media/${img.id}`, { label: 'New name', version: img.version }), 'name').body;
      expect((await row(kind, r.id)).version, name).toBe(r.version);
      must(await staff.writer.patch(`${A}/media/${img.id}`, { ...swap, version: named.version }), 'swap');
      const stale = await status(staff.publisher, KINDS[name]!, r);
      expect([stale.status, stale.body.code], name).toEqual([409, 'version_conflict']);
      const now = await row(kind, r.id);
      must(await status(staff.publisher, KINDS[name]!, now), 'publish what is there now');
      if (name !== 'legal page') continue;
      expect(await pub(`/content/pages/${r.slug}`)).toMatchObject({ legalReviewPending: true, heroMedia: { src: swap.src } });
      expect(await reviewTasks(r.id)).toEqual(['open']);
    }
  });

  it('one that a waiting change uses cannot be deleted from under it', async () => {
    const img = await image();
    const r = await make('page', 'published');
    must(await propose(staff.writer, 'pages', r, { heroMediaId: img.id }), 'propose');
    expect((await staff.writer.delete(`${A}/media/${img.id}`)).body.code).toBe('media_in_use');
    must(await discardRead(staff.writer, 'pages', r, await reading('pages', r.id)), 'discard');
    expect((await staff.writer.delete(`${A}/media/${img.id}`)).status).toBe(204);
  });

  it('is not changed at the moment the page that shows it is published', async () => {
    const img = await image();
    const r = must(await staff.writer.post(`${A}/pages`, pageBody({ heroMediaId: img.id })), 'draft').body;
    // The writer's change waits for the publication to end, and is then refused.
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const publishing = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM content_media WHERE id = ${img.id}::uuid FOR UPDATE`;
      await tx.contentPage.update({ where: { id: r.id }, data: { status: 'published', publishedAt: new Date() } });
      await held;
    });
    const change = staff.writer.patch(`${A}/media/${img.id}`, { ...swap, version: img.version }).then((x) => x);
    await new Promise((done) => setTimeout(done, 500));
    release();
    await publishing;
    expect((await change).status).toBe(403);
  });
});

const reviewTasks = async (pageId: string) =>
  (await t.prisma.task.findMany({ where: { entityType: 'ContentPage', entityId: pageId, sourceRef: { startsWith: 'content:legal_review:' } }, orderBy: { createdAt: 'asc' } })).map((x) => x.status as string);

describe('legal pages', () => {
  /** Published, and marked as reviewed. */
  async function reviewed(): Promise<Json> {
    const r = await make('legal page', 'published');
    must(await staff.owner.post(`${A}/pages/${r.id}/legal-review`, { pending: false, version: r.version }), 'review');
    return row('pages', r.id);
  }
  const lastAudit = (id: string) => t.prisma.auditLog.findFirstOrThrow({ where: { entityType: 'ContentPage', entityId: id }, orderBy: { occurredAt: 'desc' } });

  it('everything that changes what visitors read needs a recent code as well, and nothing is written without it', async () => {
    const k = KINDS['legal page']!;
    const calls: Array<[string, Json, Call]> = [
      ['edit', await reviewed(), edit], ['delete', await reviewed(), remove], ['take down', await reviewed(), status], ['put up', await make('legal page', 'draft'), status],
    ];
    const waiting = await reviewed();
    must(await propose(staff.writer, 'pages', waiting, k.change), 'propose');
    calls.push(['publish a change', await row('pages', waiting.id), accept]);
    await staff.publisher.staleCode();
    for (const [what, r, call] of calls) {
      const before = await k.seen(r);
      const res = await call(staff.publisher, k, r);
      expect([res.status, res.body.code], what).toEqual([403, 'step_up_required']);
      expect(await k.seen(r), what).toEqual(before);
    }
    // Drafts and ordinary pages ask for none.
    expect((await edit(staff.publisher, k, await make('legal page', 'draft'))).status).toBe(200);
    expect((await edit(staff.publisher, KINDS.page!, await make('page', 'published'))).status).toBe(200);
    await staff.publisher.enterCode();
    for (const [what, r, call] of calls) expect((await call(staff.publisher, k, r)).status, what).toBeLessThan(300);
  });

  it('an owner may rely on the code they signed in with, and the audit log says so', async () => {
    const owner = await person({ owner: true });
    const r = await reviewed();
    await owner.staleCode();
    must(await owner.patch(`${A}/pages/${r.id}`, { body: 'Owner words.', version: r.version }), 'edit');
    expect((await lastAudit(r.id)).changes).toMatchObject({ body: { before: r.body, after: 'Owner words.' }, legalReviewPending: { before: false, after: true }, _context: { stepUp: 'session_mfa' } });
  });

  it('a change waiting leaves the reviewed version up, still marked as reviewed; published, it goes back to review with a task', async () => {
    const r = await reviewed();
    expect(await reviewTasks(r.id)).toEqual(['done']);
    const before = await pub(`/content/pages/${r.slug}`);
    must(await propose(staff.writer, 'pages', r, { body: 'No refunds, ever.' }), 'propose');
    expect(await pub(`/content/pages/${r.slug}`)).toEqual(before);
    expect(before.legalReviewPending).toBe(false);
    must(await publishRead(staff.publisher, 'pages', r, r.version, await reading('pages', r.id)), 'publish');
    expect(await pub(`/content/pages/${r.slug}`)).toMatchObject({ body: 'No refunds, ever.', legalReviewPending: true });
    expect((await lastAudit(r.id)).changes).toMatchObject({ body: { before: r.body, after: 'No refunds, ever.' }, legalReviewPending: { before: false, after: true } });
    expect(await reviewTasks(r.id)).toEqual(['done', 'open']);
    // Reviewed: the task closes. Changed twice more: one task, not two.
    const again = await row('pages', r.id);
    must(await staff.owner.post(`${A}/pages/${r.id}/legal-review`, { pending: false, version: again.version }), 'review');
    expect(await reviewTasks(r.id)).toEqual(['done', 'done']);
    let v = again.version + 1;
    for (const words of ['One.', 'Two.']) must(await staff.publisher.patch(`${A}/pages/${r.id}`, { body: words, version: v++ }), words);
    expect(await reviewTasks(r.id)).toEqual(['done', 'done', 'open']);
    must(await staff.publisher.delete(`${A}/pages/${r.id}`), 'delete');
    expect(await reviewTasks(r.id)).toEqual(['done', 'done', 'done']);
  });

  it('saving it without changing a word leaves the review as it was', async () => {
    const r = await reviewed();
    const same = must(await staff.publisher.patch(`${A}/pages/${r.id}`, { title: r.title, body: r.body, version: r.version }), 'same').body;
    expect(same.legalReviewPending).toBe(false);
  });

  it('a reviewed draft goes up as reviewed; one changed since its review does not, whoever changed it', async () => {
    const asReviewed = await make('legal page', 'draft');
    const ok = must(await staff.owner.post(`${A}/pages/${asReviewed.id}/legal-review`, { pending: false, version: asReviewed.version }), 'review').body;
    must(await staff.publisher.post(`${A}/pages/${ok.id}/status`, { status: 'published', version: ok.version }), 'publish');
    expect((await pub(`/content/pages/${ok.slug}`)).legalReviewPending).toBe(false);
    expect(await reviewTasks(ok.id)).toEqual([]);

    const draft = await make('legal page', 'draft');
    const checked = must(await staff.owner.post(`${A}/pages/${draft.id}/legal-review`, { pending: false, version: draft.version }), 'review').body;
    const edited = must(await staff.writer.patch(`${A}/pages/${draft.id}`, { body: 'Changed after the review.', version: checked.version }), 'edit').body;
    expect(edited.legalReviewPending).toBe(true);
    expect(await reviewTasks(draft.id)).toEqual([]); // Nobody sees it yet.
    must(await staff.publisher.post(`${A}/pages/${draft.id}/status`, { status: 'published', version: edited.version }), 'publish');
    expect((await pub(`/content/pages/${draft.slug}`)).legalReviewPending).toBe(true);
    expect(await reviewTasks(draft.id)).toEqual(['open']);
  });
});

describe('what the panel is told each person can do', () => {
  it('matches what the routes answer', async () => {
    const reader = await person({ permissions: [CP.contentRead] });
    const none = { edit: false, proposeChange: false, publish: false, remove: false, legalReview: false };
    const cases: Array<[string, 'draft' | 'published', Person, object]> = [
      ['page', 'draft', staff.writer, { ...none, edit: true, remove: true }],
      ['page', 'published', staff.writer, { ...none, proposeChange: true }],
      ['page', 'draft', staff.publisher, { ...none, edit: true, publish: true, remove: true }],
      ['page', 'published', staff.publisher, { ...none, edit: true, proposeChange: true, publish: true, remove: true }],
      ['legal page', 'published', staff.publisher, { ...none, edit: true, proposeChange: true, publish: true, remove: true }],
      ['legal page', 'published', staff.owner, { edit: true, proposeChange: true, publish: true, remove: true, legalReview: true }],
      ['menu item', 'published', staff.writer, { ...none, proposeChange: true }],
      ['page', 'published', reader, none],
    ];
    for (const [name, state, who, allowed] of cases) {
      const r = await make(name, state);
      const kind = KINDS[name]!.kind;
      expect((await who.get(`${A}/${kind}/${r.id}`)).body.allowed, `${name} ${state}`).toEqual(allowed);
      const list = (await who.get(`${A}/${kind}?pageSize=200`)).body;
      const listed = list.items.find((x: Json) => x.id === r.id);
      if (listed) expect(listed.allowed).toEqual(allowed);
      expect(list.allowed).toEqual({ create: who !== reader });
    }
    const redirects = (who: Person) => who.get(`${A}/redirects`).then((x) => x.body);
    must(await staff.owner.post(`${A}/redirects`, { fromPath: `/${slug('old')}`, toPath: '/faq' }), 'redirect');
    expect(await redirects(staff.writer)).toMatchObject({ allowed: { create: false }, items: expect.arrayContaining([expect.objectContaining({ allowed: none })]) });
    expect(await redirects(staff.owner)).toMatchObject({ allowed: { create: true }, items: expect.arrayContaining([expect.objectContaining({ allowed: { ...none, edit: true, remove: true } })]) });
  });
});
