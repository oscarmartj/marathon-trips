import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, clearDelay, cookieFrom, createStaff, freshCode, makeApp, signInStaff } from '../../support/auth';
import { closeCatalogue, raceBody, slug } from '../../support/catalogue';
import { CP, contentAdmin, must, publishedRace } from '../../support/content';

// Task 21.5: a redirect set up in the panel never takes over a page of the application, and one that leaves the site needs
// a recent authenticator code. Everything here is asked for through the admin routes by someone who holds only
// content.redirect.manage, the weakest role that can create a redirect.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const ROUTE = '/admin/content/redirects';
const OUTSIDE = 'https://elsewhere.example/collect';

let t: TestApp;
type Staff = Awaited<ReturnType<typeof redirectStaff>>;
let editor: Staff;

/** Signs in a member of staff and keeps the cookie the API gives back (a step-up renews it), as a browser does. */
async function redirectStaff(opts: { owner?: boolean } = {}) {
  const staff = await createStaff(t, opts.owner ? { owner: true } : { permissions: [CP.redirectManage] });
  let cookie = await signInStaff(t, staff);
  const send = (method: 'post' | 'patch' | 'delete', path: string, body?: object) => t.http()[method](path).set(STATE_HEADERS).set('Cookie', cookie).send(body);
  return {
    id: staff.id,
    create: (fromPath: string, toPath: string, more: object = {}) => send('post', ROUTE, { fromPath, toPath, ...more }),
    update: (id: string, body: object) => send('patch', `${ROUTE}/${id}`, body),
    remove: (id: string) => send('delete', `${ROUTE}/${id}`),
    /** The last code was entered six minutes ago: outside the five minute window. */
    staleCode: () => t.prisma.session.updateMany({ where: { userId: staff.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } }),
    enterCode: async () => {
      await clearDelay(t, staff.id);
      const res = await send('post', '/auth/staff/step-up', { code: await freshCode(t, staff) });
      expect(res.status).toBe(200);
      const set = res.headers['set-cookie'] as unknown as string[] | undefined;
      const name = cookie.split('=')[0]!;
      const renewed = set && cookieFrom(res, name);
      if (renewed) cookie = renewed.includes('=') ? renewed : `${name}=${renewed}`;
    },
  };
}

beforeAll(async () => {
  t = await makeApp();
  editor = await redirectStaff();
});
afterAll(async () => {
  await closeCatalogue(t);
});

const old = () => `/${slug('old')}`;
const stored = (fromPath: string) => t.prisma.contentRedirect.count({ where: { fromPath } });
const lastAudit = (entityId: string) => t.prisma.auditLog.findFirstOrThrow({ where: { entityType: 'ContentRedirect', entityId }, orderBy: { occurredAt: 'desc' } });

/** The pages that read a one-time secret or a signed reference from their address. */
const SECRET_PAGES = ['/account/sign-in/verify', '/pay', '/pay/return', '/alerts/confirm', '/alerts/unsubscribe', '/unsubscribe'];
const OTHER_PAGES = [
  '/about', '/account', '/account/sign-in', '/account/bookings/TR-1', '/checkout', '/checkout/TR-1', '/contact', '/docs/api', '/faq', '/legal/terms', '/legal/privacy',
  '/payments/return', '/pay/card/abc', '/quotes/Q-1', '/races', '/races/sample/build', '/races/sample/request', '/races/sample/opengraph-image', '/races/sample/anything', '/races/sample.pdf', '/trips/requests/TR-1', '/waitlist/1',
  '/admin', '/admin/sign-in', '/api/health', '/health', '/_next/static/x', '/media/a/b', '/robots.txt', '/sitemap.xml', '/opengraph-image', '/.well-known/security', '/some-file.pdf',
];
const encodeFirst = (p: string) => `/%${p.charCodeAt(1).toString(16)}${p.slice(2)}`;
const variants = (p: string) => [
  p, `${p}/`, p.toUpperCase(), encodeFirst(p), encodeFirst(p).replace('%', '%25'), `/en-AU${p}`, `/es-ES${p}`, `/ES-es${p}/`, `/es-ES/en-AU${p}`, `/es-ES${encodeFirst(p)}`,
];

describe('the pages of the application can never be the source', () => {
  it.each(SECRET_PAGES)('%s, however it is written', async (page) => {
    for (const from of [...variants(page), page.replace(/(.)\//g, '$1%2F'), page.replace(/(.)\//g, '$1//')]) {
      const res = await editor.create(from, OUTSIDE);
      expect([res.status, res.body.code], from).toEqual([422, 'redirect_path_reserved']);
      expect((await editor.create(from, '/faq')).body.code, `${from} to a page of the site`).toBe('redirect_path_reserved');
    }
  });

  it('every other page, the panel, the API, build output and files', async () => {
    for (const page of OTHER_PAGES) for (const from of variants(page)) expect((await editor.create(from, '/pages/anything')).body.code, from).toBe('redirect_path_reserved');
    // The home page in each language, and addresses that cannot be read in one way only.
    for (const from of ['/en-AU', '/es-ES/', '/x/../pay', '/x/%2e%2e/pay', '/100%', '/%2', '/x%00', '/old%20page', '/old//page', '/races/x%3F/build', '/races/x%23/request', '/races/%20/pay', '/races/Not-A-Slug', '/races/not_a_slug']) expect((await editor.create(from, '/faq')).body.code, from).toBe('redirect_path_reserved');
  });

  it('an existing redirect cannot be moved onto one, and a row from before this rule cannot be edited in place, only moved away or deleted', async () => {
    const r = (await editor.create(old(), '/faq')).body;
    for (const from of ['/pay', '/es-ES/Account/sign-in/verify/', '/%70ay']) {
      const res = await editor.update(r.id, { fromPath: from, version: r.version });
      expect([res.status, res.body.code], from).toEqual([422, 'redirect_path_reserved']);
    }
    // The API refuses to write such a row now, so the one left from before is put in place directly.
    const legacy = await t.prisma.contentRedirect.create({ data: { fromPath: `/pay/${randomUUID()}`, toPath: '/faq', enabled: false } });
    expect((await editor.update(legacy.id, { enabled: true, version: 0 })).body.code).toBe('redirect_path_reserved');
    expect((await editor.update(legacy.id, { statusCode: 302, version: 0 })).body.code).toBe('redirect_path_reserved');
    expect((await editor.update(legacy.id, { fromPath: old(), version: 0 })).status).toBe(200);
    const other = await t.prisma.contentRedirect.create({ data: { fromPath: `/pay/${randomUUID()}`, toPath: '/faq' } });
    expect((await editor.remove(other.id)).status).toBe(204);
  });

  it('old content pages and addresses the application does not use still redirect', async () => {
    for (const from of [`/pages/${slug('old')}`, old(), `${old()}/deeper`, `/payday-${slug('x')}`, `/accounts-${slug('x')}`, `/old+page-${slug('x')}`]) {
      expect((await editor.create(from, `/pages/${slug('new')}`)).status, from).toBe(201);
    }
  });

  it('the panel is told which stored redirects the website no longer applies', async () => {
    const reader = await createStaff(t, { permissions: [CP.contentRead] });
    const cookie = await signInStaff(t, reader);
    const legacy = await t.prisma.contentRedirect.create({ data: { fromPath: `/pay/${randomUUID()}`, toPath: '/faq' } });
    const target = await t.prisma.contentRedirect.create({ data: { fromPath: old(), toPath: 'https://name:word@elsewhere.example/' } });
    const fine = (await editor.create(old(), '/faq')).body;
    const { items } = (await t.http().get(ROUTE).set('Cookie', cookie)).body as { items: Array<{ id: string; notApplied: string | null }> };
    const of = (id: string) => items.find((i) => i.id === id)?.notApplied;
    expect([of(legacy.id), of(target.id), of(fine.id)]).toEqual(['path_reserved', 'target_not_allowed', null]);
    await t.prisma.contentRedirect.deleteMany({ where: { id: { in: [legacy.id, target.id] } } });
  });
});

describe('a race whose address changed', () => {
  type Admin = Awaited<ReturnType<typeof contentAdmin>>;
  let admin: Admin;
  beforeAll(async () => {
    admin = await contentAdmin(t);
  });
  /** What the web app is given to apply. */
  const applied = async (from: string) => ((await t.http().get('/content/redirects')).body.items as Array<{ fromPath: string; toPath: string }>).find((i) => i.fromPath === from) ?? null;
  const flagOf = async (id: string) => ((await admin.get(ROUTE)).body.items as Array<{ id: string; notApplied: string | null }>).find((i) => i.id === id)?.notApplied;
  const rename = async (id: string, to: string) => must(await admin.patch(`/admin/catalogue/races/${id}`, { slug: to, version: (await admin.get(`/admin/catalogue/races/${id}`)).body.version }), 'rename').body;

  it('its old address can lead to the new one, and only that address: nothing below it', async () => {
    const race = await publishedRace(admin);
    const renamed = slug('renamed');
    expect((await t.http().get(`/catalogue/races/${race.slug}`)).status).toBe(200);
    await rename(race.id, renamed);
    expect((await t.http().get(`/catalogue/races/${race.slug}`)).status).toBe(404);
    const from = `/races/${race.slug}`;
    const made = await editor.create(from, `/races/${renamed}`);
    expect(made.status).toBe(201);
    expect(await applied(from)).toEqual({ fromPath: from, toPath: `/races/${renamed}`, statusCode: 301 });
    expect(await flagOf(made.body.id)).toBeNull();
    for (const below of ['/build', '/request', '/opengraph-image', '/anything']) for (const path of variants(`${from}${below}`)) expect((await editor.create(path, `/races/${renamed}`)).body.code, path).toBe('redirect_path_reserved');
    expect((await editor.create('/races', `/races/${renamed}`)).body.code).toBe('redirect_path_reserved');
  });

  it('the address of a race that exists cannot be taken, however it is written, whether or not the race is published', async () => {
    const live = await publishedRace(admin);
    const draft = must(await admin.post('/admin/catalogue/races', raceBody()), 'draft race').body as { slug: string };
    for (const race of [live, draft]) for (const from of variants(`/races/${race.slug}`)) {
      const res = await editor.create(from, '/faq');
      // In capitals it is not the address of a race at all, so it is refused before any race is looked for.
      expect([res.status, res.body.code], from).toEqual(from === from.toUpperCase() ? [422, 'redirect_path_reserved'] : [409, 'redirect_race_exists']);
    }
    const r = (await editor.create(old(), '/faq')).body;
    expect((await editor.update(r.id, { fromPath: `/races/${live.slug}`, version: 0 })).body.code).toBe('redirect_race_exists');
  });

  it('a new race that takes the old address wins it back once it is public, and the panel says so', async () => {
    const race = await publishedRace(admin);
    const from = `/races/${race.slug}`;
    await rename(race.id, slug('renamed'));
    const made = (await editor.create(from, '/races')).body;
    // The race now on the old address: a draft has no page yet, so visitors are still sent on until it is published.
    const second = await publishedRace(admin);
    const { status, version } = (await admin.get(`/admin/catalogue/races/${second.id}`)).body;
    expect(status).toBe('published');
    must(await admin.post(`/admin/catalogue/races/${second.id}/status`, { status: 'draft', version }), 'unpublish');
    await rename(second.id, race.slug);
    expect([(await applied(from))?.toPath, await flagOf(made.id)]).toEqual(['/races', null]);
    const draft = (await admin.get(`/admin/catalogue/races/${second.id}`)).body;
    must(await admin.post(`/admin/catalogue/races/${second.id}/status`, { status: 'published', version: draft.version }), 'publish');
    expect((await t.http().get(`/catalogue${from}`)).status).toBe(200);
    expect([await applied(from), await flagOf(made.id)]).toEqual([null, 'race_exists']);
    // The new race moves on in turn: the redirect works again.
    await rename(second.id, slug('third'));
    expect([(await applied(from))?.toPath, await flagOf(made.id)]).toEqual(['/races', null]);
  });
});

describe('where a redirect may lead', () => {
  const REFUSED = [
    '//elsewhere.example', '/\\elsewhere.example', '\\\\elsewhere.example', '/a\\b', '/%5Celsewhere.example', '/%2Felsewhere.example', '/a//b', '/.//elsewhere.example', '/a/../b', '/a/%2e%2e/b',
    'http://elsewhere.example', 'HTTP://elsewhere.example', 'javascript:alert(1)', 'data:text/html,x', 'ftp://elsewhere.example', 'https:elsewhere.example', 'https:/elsewhere.example', 'https:///elsewhere.example',
    'https://', 'https://name:word@elsewhere.example', 'https://name@elsewhere.example', 'https://@elsewhere.example', 'https://elsewhere.example\\@other.example', 'https://else where.example',
    '/a\u0001b', '/a\tb', '/a\nb', '/a%0d%0ab', 'https://elsewhere.example/\u0001', 'elsewhere.example', '', '/100%',
  ];
  it.each(REFUSED)('refuses %j', async (to) => {
    const from = old();
    expect((await editor.create(from, to)).status).toBe(422);
    expect(await stored(from)).toBe(0);
  });

  // Task 24.12: a NUL character is refused for every route before the redirect's own rules.
  it('refuses a NUL character as text that cannot be accepted', async () => {
    const from = old();
    const res = await editor.create(from, '/a\u0000b');
    expect([res.status, res.body.code]).toEqual([400, 'invalid_text']);
    expect(await stored(from)).toBe(0);
  });

  it.each(['/', '/faq', '/faq#pay', '/races?country=AU', '/pages/a-b', '/x?next=//y', 'https://elsewhere.example', 'https://elsewhere.example:8443/a/b?c=d#e'])('accepts %j', async (to) => {
    await editor.enterCode();
    expect((await editor.create(old(), to)).status).toBe(201);
  });

  it('checks the stored destination again when another field changes', async () => {
    const row = await t.prisma.contentRedirect.create({ data: { fromPath: old(), toPath: 'https://name:word@elsewhere.example/', enabled: false } });
    const res = await editor.update(row.id, { enabled: true, version: 0 });
    expect([res.status, res.body.code]).toEqual([422, 'redirect_target_not_allowed']);
  });
});

describe('leaving the site needs a recent authenticator code', () => {
  it('without one nothing is written; with one it is, and the audit log says it leaves the site', async () => {
    const from = old();
    await editor.staleCode();
    const refused = await editor.create(from, OUTSIDE);
    expect([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    expect(await stored(from)).toBe(0);
    await editor.enterCode();
    const made = await editor.create(from, OUTSIDE);
    expect(made.status).toBe(201);
    const log = await lastAudit(made.body.id);
    expect(log).toMatchObject({ action: 'content.redirect.created', actorId: editor.id });
    expect(log.changes).toMatchObject({ _context: { externalTarget: true } });
  });

  it('changing one needs it too: any field, or bringing it back inside; and so does pointing an inside one out', async () => {
    await editor.enterCode();
    const out = (await editor.create(old(), OUTSIDE)).body;
    const inside = (await editor.create(old(), '/faq')).body;
    await editor.staleCode();
    const attempts: Array<[string, object]> = [
      [out.id, { fromPath: old() }], [out.id, { statusCode: 302 }], [out.id, { enabled: false }], [out.id, { toPath: '/faq' }], [out.id, { toPath: 'https://third.example/' }], [inside.id, { toPath: OUTSIDE }],
    ];
    for (const [id, change] of attempts) expect((await editor.update(id, { ...change, version: 0 })).body.code, JSON.stringify(change)).toBe('step_up_required');
    expect(await t.prisma.contentRedirect.count({ where: { id: { in: [out.id, inside.id] }, version: 0 } })).toBe(2);
    await editor.enterCode();
    expect((await editor.update(inside.id, { toPath: OUTSIDE, version: 0 })).status).toBe(200);
    expect((await lastAudit(inside.id)).changes).toMatchObject({ toPath: { before: '/faq', after: OUTSIDE }, _context: { externalTarget: true } });
  });

  // Requirement of the review of 21.5: deleting used to need no code, so an outside redirect could be deleted and made again
  // as another one without the code that changing it asks for.
  it('deleting one that leaves the site needs it, and the audit log says so', async () => {
    await editor.enterCode();
    const out = (await editor.create(old(), OUTSIDE)).body;
    await editor.staleCode();
    const refused = await editor.remove(out.id);
    expect([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    expect(await stored(out.fromPath)).toBe(1);
    await editor.enterCode();
    expect((await editor.remove(out.id)).status).toBe(204);
    expect(await lastAudit(out.id)).toMatchObject({ action: 'content.redirect.deleted', changes: { _context: { externalTarget: true } } });
  });

  it('a redirect inside the site needs no code, to create, change or delete', async () => {
    await editor.staleCode();
    const r = await editor.create(old(), '/faq');
    expect(r.status).toBe(201);
    expect((await editor.update(r.body.id, { toPath: '/about', version: 0 })).status).toBe(200);
    expect((await lastAudit(r.body.id)).changes).not.toHaveProperty('_context');
    expect((await editor.remove(r.body.id)).status).toBe(204);
    expect((await lastAudit(r.body.id)).changes).not.toHaveProperty('_context');
  });

  it('an owner may rely on the code they signed in with, and the audit log says so', async () => {
    const owner = await redirectStaff({ owner: true });
    await owner.staleCode();
    const made = await owner.create(old(), OUTSIDE);
    expect(made.status).toBe(201);
    expect((await lastAudit(made.body.id)).changes).toMatchObject({ _context: { externalTarget: true, stepUp: 'session_mfa' } });
  });
});
