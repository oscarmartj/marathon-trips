// Task 19.3 (plan docs/plans/19.3.md): the search at the top of the panel, through HTTP and a real PostgreSQL. Accent- and
// case-insensitive matching, one group per kind of record the session may read (and nothing at all about the others),
// the minimum of a customer's personal data, bounded answers, no search words in any log line or the audit trail, the
// rate limit, and the accent-insensitive Customers and Bookings lists.
import { randomBytes } from 'node:crypto';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { PANEL_SEARCH_PERMISSIONS, PANEL_SEARCH_TYPES } from '@mt/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listWords, searchWords } from '../../../src/platform/database/folded-search';
import { PANEL_SEARCHES_PER_MINUTE_PER_IP, PANEL_SEARCHES_PER_MINUTE_PER_USER } from '../../../src/modules/panel-search/rate-limit.guard';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff } from '../../support/auth';
import { CATALOGUE_AND_PRICING, Client, buildWorld, closeCatalogue, raceBody, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, makeBookingFor, makeCustomer } from '../../support/bookings';
import { ALL_CUSTOMER_PERMISSIONS } from '../../support/crm';
import { trip } from '../../support/trip';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const SEARCH = '/admin/search/records';
/** Letters only, so the folded forms are predictable; unique per run so leftovers in a shared database never match. */
const tag = Array.from(randomBytes(8), (b) => 'bcdfghjklmnpqrstvwxz'[b % 20]).join('');

let t: TestApp;
let owner: Client;
let fernandez: string;
let raceId: string;
let packageId: string;
let bookingId: string;
let bookingReference: string;
let taskId: string;

type Group = { type: string; items: Array<Record<string, unknown>>; more: boolean };
const groupsOf = (body: { groups: Group[] }) => Object.fromEntries(body.groups.map((g) => [g.type, g]));
const search = (c: Client, q: string) => c.post(SEARCH, { q });
const onlyWith = (permissions: string[]) => staffClient(t, permissions);

beforeAll(async () => {
  t = await makeApp();
  const o = await createStaff(t, { owner: true });
  const cookie = await signInStaff(t, o);
  owner = {
    get: (p: string) => t.http().get(p).set('Cookie', cookie),
    post: (p: string, b: object = {}) => t.http().post(p).set(STATE_HEADERS).set('Cookie', cookie).send(b),
    patch: (p: string, b: object) => t.http().patch(p).set(STATE_HEADERS).set('Cookie', cookie).send(b),
    put: (p: string, b: object) => t.http().put(p).set(STATE_HEADERS).set('Cookie', cookie).send(b),
    delete: (p: string) => t.http().delete(p).set(STATE_HEADERS).set('Cookie', cookie),
  };
  const admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS]);
  fernandez = await makeCustomer(t, { givenName: 'María', familyName: `Fernández${tag}`, email: `maria.${tag}@example.test` });
  const race = await admin.post('/admin/catalogue/races', raceBody({ name: { 'en-AU': `Ñandú ${tag} Marathon` }, city: 'São Paulo' }));
  if (race.status !== 201) throw new Error(`race ${race.status} ${JSON.stringify(race.body)}`);
  raceId = race.body.id;
  const w = await buildWorld(admin, { packageOver: { name: { 'en-AU': `Café ${tag} weekend` } } });
  packageId = w.pkg.id;
  const versionId = (await admin.get(`/admin/pricing/packages/${packageId}/price-versions`)).body.currentId as string;
  const b = await makeBookingFor(t, { pkg: w.pkg, edition: w.edition, versionId }, fernandez);
  bookingId = b.bookingId;
  bookingReference = (await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).reference;
  taskId = (await t.prisma.task.create({ data: { title: `Ring Zoë ${tag} about her visa` } })).id;
});

afterAll(async () => {
  await t.prisma.task.deleteMany({ where: { id: taskId } });
  await closeCatalogue(t);
  await t.close();
});

describe('matching', () => {
  it('fernandez_finds_fernandez_with_accent', async () => {
    for (const q of [`fernandez${tag}`, `FERNÁNDEZ${tag}`, `maria fern`.replace('fern', `fernandez${tag}`), `Maria ${tag}`]) {
      const r = await search(owner, q);
      expect(r.status, q).toBe(200);
      expect((groupsOf(r.body).customers!.items as Array<{ id: string }>).map((i) => i.id), q).toEqual([fernandez]);
    }
    const miss = await search(owner, `fernandes${tag}`);
    expect(groupsOf(miss.body).customers!.items).toEqual([]);
  });

  it('finds races, packages, bookings and tasks without accents', async () => {
    const g = groupsOf((await search(owner, `nandu ${tag}`)).body);
    expect(g.races!.items).toEqual([{ id: raceId, name: `Ñandú ${tag} Marathon`, city: 'São Paulo', status: 'draft' }]);
    const p = groupsOf((await search(owner, `cafe ${tag}`)).body);
    expect(p.packages!.items).toEqual([expect.objectContaining({ id: packageId, name: `Café ${tag} weekend`, year: trip.year })]);
    const b = groupsOf((await search(owner, bookingReference.toLowerCase())).body);
    expect(b.bookings!.items).toEqual([{ id: bookingId, reference: bookingReference, status: 'requested', raceName: 'Test Marathon', year: trip.year }]);
    const k = groupsOf((await search(owner, `zoe ${tag}`)).body);
    expect(k.tasks!.items).toEqual([{ id: taskId, title: `Ring Zoë ${tag} about her visa` }]);
  });

  it('the owner gets every group, in a fixed order', async () => {
    const r = await search(owner, tag);
    expect(r.body.groups.map((g: Group) => g.type)).toEqual(PANEL_SEARCH_TYPES);
  });

  it('wildcards are literal, full-width ones too, and words are bound, not SQL', async () => {
    expect(searchWords(`o'brien  a@b.c; DROP TABLE x --`)).toEqual(["o'brien", 'a@b.c', 'DROP', 'TABLE', 'x', '--']);
    // unaccent folds ％ ＿ ＼ into % _ \ (task 19.fix-4): matching is a plain substring test, so none of them is a wildcard.
    const folded = await t.prisma.$queryRaw<Array<{ f: string }>>`SELECT public.mt_fold('％＿＼') AS f`;
    expect(folded[0]!.f).toBe('%_\\');
    for (const q of ['%%', '__', '%_%', '％％', '＿＿', '＼＼', '％＿', `' OR 1=1 --`]) {
      const r = await search(owner, q);
      expect(r.status, q).toBe(200);
      for (const g of r.body.groups as Group[]) expect(g.items, `${q} ${g.type}`).toEqual([]);
    }
  });

  it('deleted and anonymised records are not found', async () => {
    const gone = await makeCustomer(t, { givenName: 'Gone', familyName: `Deleted${tag}`, deletedAt: new Date() });
    const anon = await makeCustomer(t, { givenName: 'Anon', familyName: `Anonymised${tag}`, anonymisedAt: new Date() });
    const g = groupsOf((await search(owner, tag)).body);
    const ids = (g.customers!.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).not.toContain(gone);
    expect(ids).not.toContain(anon);
    await t.prisma.race.update({ where: { id: raceId }, data: { deletedAt: new Date() } });
    expect(groupsOf((await search(owner, `nandu ${tag}`)).body).races!.items).toEqual([]);
    await t.prisma.race.update({ where: { id: raceId }, data: { deletedAt: null } });
  });

  it('a group holds at most five hits and says there are more, never how many', async () => {
    const many = `many${tag}`;
    for (let i = 0; i < 7; i++) await makeCustomer(t, { givenName: 'Same', familyName: `${many}` });
    const c = groupsOf((await search(owner, many)).body).customers!;
    expect(c.items).toHaveLength(5);
    expect(c.more).toBe(true);
    expect(Object.keys(c).sort()).toEqual(['items', 'more', 'type']);
  });

  it('validation: too short or too long is 422 and the words are not echoed', async () => {
    const short = await search(owner, 'x');
    expect(short.status).toBe(422);
    const long = await search(owner, `${tag}${'y'.repeat(100)}`);
    expect(long.status).toBe(422);
    expect(JSON.stringify(long.body)).not.toContain(tag);
    expect((await owner.post(SEARCH, { q: tag, extra: 1 })).status).toBe(422);
  });
});

describe('permissions', () => {
  it.each(PANEL_SEARCH_TYPES)('a role with only the %s permissions gets that group and nothing else', async (type) => {
    const c = await onlyWith([...PANEL_SEARCH_PERMISSIONS[type]]);
    const r = await search(c, tag);
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g: Group) => g.type)).toEqual([type]);
    expect(Object.keys(r.body)).toEqual(['groups']);
  });

  it('tasks need table use as well as "See tasks", as the task table and GET /admin/search do', async () => {
    expect(PANEL_SEARCH_PERMISSIONS.tasks).toEqual(['common.task.read', 'common.table.use']);
    const readOnly = await onlyWith(['common.task.read']);
    expect((await search(readOnly, `zoe ${tag}`)).body).toEqual({ groups: [] });
    const tableOnly = await onlyWith(['common.table.use']);
    expect((await search(tableOnly, `zoe ${tag}`)).body).toEqual({ groups: [] });
    // The old index search answers the same way for the same session.
    const both = await onlyWith(['common.task.read', 'common.table.use']);
    expect(groupsOf((await search(both, `zoe ${tag}`)).body).tasks!.items).toEqual([{ id: taskId, title: `Ring Zoë ${tag} about her visa` }]);
  });

  it('a role without any read permission gets no group and no count', async () => {
    const c = await onlyWith([]);
    const r = await search(c, tag);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ groups: [] });
    const other = await onlyWith(['catalogue.hotel.manage', 'catalogue.race.manage']);
    expect((await search(other, tag)).body).toEqual({ groups: [] });
  });

  it('bookings permission alone gives no customer detail; customer hits hold only id, name and email', async () => {
    const bookings = await onlyWith([...PANEL_SEARCH_PERMISSIONS.bookings]);
    const b = groupsOf((await search(bookings, bookingReference)).body).bookings!;
    expect(Object.keys(b.items[0]!).sort()).toEqual(['id', 'raceName', 'reference', 'status', 'year']);
    expect(JSON.stringify(b)).not.toContain(`Fernández${tag}`);
    expect(JSON.stringify(b)).not.toContain(`maria.${tag}`);
    const customers = await onlyWith([...PANEL_SEARCH_PERMISSIONS.customers]);
    const c = groupsOf((await search(customers, `fernandez${tag}`)).body).customers!;
    expect(c.items).toEqual([{ id: fernandez, name: `María Fernández${tag}`, email: `maria.${tag}@example.test` }]);
  });

  it('without a session: 401; with an API key, even one scoped to the catalogue: refused', async () => {
    expect((await t.http().post(SEARCH).set(STATE_HEADERS).send({ q: tag })).status).toBe(401);
    const manager = await createStaff(t, { permissions: ['catalogue.race.read', 'catalogue.package.read', 'integrations.apiKey.read', 'integrations.apiKey.manage'] });
    const cookie = await signInStaff(t, manager);
    const key = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', cookie).send({ name: 'Search', scopes: ['catalogue.race.read'] });
    expect(key.status).toBe(201);
    // Without the panel's headers the CSRF check refuses it first; with them, the access guard refuses an API key here.
    expect((await t.http().post(SEARCH).set('Authorization', `Bearer ${key.body.token}`).send({ q: tag })).status).toBe(403);
    const r = await t.http().post(SEARCH).set(STATE_HEADERS).set('Authorization', `Bearer ${key.body.token}`).send({ q: tag });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('api_key_not_allowed');
    expect(JSON.stringify(r.body)).not.toContain(tag);
  });
});

describe('accent-insensitive lists (audit friction 7)', () => {
  it('Customers and Bookings find "Fernández" when "fernandez" is typed', async () => {
    const crm = await onlyWith([...ALL_CUSTOMER_PERMISSIONS, ...ALL_BOOKING_PERMISSIONS]);
    const customers = await crm.get(`/admin/customers?q=${encodeURIComponent(`fernandez${tag}`)}`);
    expect(customers.status).toBe(200);
    expect(customers.body.items.map((i: { id: string }) => i.id)).toEqual([fernandez]);
    const bookings = await crm.get(`/admin/bookings?q=${encodeURIComponent(`FERNANDEZ${tag}`)}`);
    expect(bookings.status).toBe(200);
    expect(bookings.body.items.map((i: { id: string }) => i.id)).toEqual([bookingId]);
    const byReference = await crm.get(`/admin/bookings?q=${bookingReference.toLowerCase()}`);
    expect(byReference.body.items.map((i: { id: string }) => i.id)).toEqual([bookingId]);
    // Every word must match: a second word that matches nothing gives nothing.
    expect((await crm.get(`/admin/customers?q=${encodeURIComponent(`maria fernandez${tag} zzzq${tag}`)}`)).body.items).toEqual([]);
    // Paging still works on a search.
    const page = await crm.get(`/admin/customers?q=many${tag}&limit=3`);
    expect(page.body.items).toHaveLength(3);
    const next = await crm.get(`/admin/customers?q=many${tag}&limit=3&cursor=${page.body.nextCursor}`);
    expect(next.body.items).toHaveLength(3);
    expect(next.body.items.map((i: { id: string }) => i.id)).not.toContain(page.body.items[0].id);
  });

  it('full-width wildcards match nothing in the lists either', async () => {
    const crm = await onlyWith([...ALL_CUSTOMER_PERMISSIONS, ...ALL_BOOKING_PERMISSIONS]);
    for (const q of ['％％', '＿＿', '＼＼', '%%', '__']) {
      expect((await crm.get(`/admin/customers?q=${encodeURIComponent(q)}`)).body.items, q).toEqual([]);
      expect((await crm.get(`/admin/bookings?q=${encodeURIComponent(q)}`)).body.items, q).toEqual([]);
    }
  });

  it('a word of combining marks only matches nothing (task 19.fix-5), and does not spoil the other words', async () => {
    expect(listWords('\u0301\u0301')).toEqual([]);
    expect(listWords('fernandez \u0301 %% e\u0301')).toEqual(['fernandez', 'e\u0301']);
    const crm = await onlyWith([...ALL_CUSTOMER_PERMISSIONS, ...ALL_BOOKING_PERMISSIONS]);
    // There are customers and bookings to match, so an empty answer means the words matched nothing.
    expect((await crm.get('/admin/customers')).body.items.length).toBeGreaterThan(0);
    for (const q of ['\u0301\u0301', '\u0301 \u0308', '\u0301\u0301\u0301 \u20dd']) {
      expect((await crm.get(`/admin/customers?q=${encodeURIComponent(q)}`)).body.items, JSON.stringify(q)).toEqual([]);
      expect((await crm.get(`/admin/bookings?q=${encodeURIComponent(q)}`)).body.items, JSON.stringify(q)).toEqual([]);
    }
    expect((await crm.get(`/admin/customers?q=${encodeURIComponent(`fernandez${tag} \u0301\u0301`)}`)).body.items.map((i: { id: string }) => i.id)).toEqual([fernandez]);
    // The same through the search at the top: its words never hold a mark alone either.
    const top = await crm.post('/admin/search/records', { q: '\u0301\u0301' });
    expect([top.status, top.body.groups]).toEqual([200, []]);
  });

  it('only the first six words count', async () => {
    expect(listWords('a b c d e f g')).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    const crm = await onlyWith([...ALL_CUSTOMER_PERMISSIONS]);
    const seven = `maria fernandez${tag} maria maria maria maria zzzq${tag}`;
    expect((await crm.get(`/admin/customers?q=${encodeURIComponent(seven)}`)).body.items.map((i: { id: string }) => i.id)).toEqual([fernandez]);
  });

  it('pages are complete: deletion, filters and the cursor are applied in the search itself (task 19.fix-4)', async () => {
    const crm = await onlyWith([...ALL_CUSTOMER_PERMISSIONS, ...ALL_BOOKING_PERMISSIONS]);
    const word = `paged${tag}`;
    // Newest first: two deleted and one anonymised customer that match, created after the live ones.
    const live = [] as string[];
    for (let i = 0; i < 4; i++) live.push(await makeCustomer(t, { givenName: 'Paged', familyName: word }));
    for (let i = 0; i < 2; i++) await makeCustomer(t, { givenName: 'Paged', familyName: word, deletedAt: new Date() });
    await makeCustomer(t, { givenName: 'Paged', familyName: word, anonymisedAt: new Date() });
    const seen: string[] = [];
    let cursor = '';
    for (let n = 0; n < 5; n++) {
      const r = await crm.get(`/admin/customers?q=${word}&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      expect(r.body.items).toHaveLength(1);
      seen.push(r.body.items[0].id);
      if (!r.body.nextCursor) break;
      cursor = r.body.nextCursor;
    }
    expect(seen).toEqual([...live].reverse());
    // Bookings: the oldest match is the only one in the filtered state; a one-row page still finds it.
    const w = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { packageId: true, editionId: true } });
    const versionId = (await t.prisma.bookingSnapshot.findFirstOrThrow({ where: { bookingId } })).priceVersionId!;
    const made: string[] = [];
    for (const cid of live) made.push((await makeBookingFor(t, { pkg: { id: w.packageId }, edition: { id: w.editionId }, versionId }, cid)).bookingId);
    await t.prisma.$executeRaw`UPDATE "bookings" SET "status" = 'expired', "expiredAt" = now(), "version" = "version" + 1 WHERE "id" = ${made[0]}::uuid`;
    const expired = await crm.get(`/admin/bookings?q=${word}&status=expired&limit=1`);
    expect(expired.body.items.map((i: { id: string }) => i.id)).toEqual([made[0]]);
    const byCustomer = await crm.get(`/admin/bookings?q=${word}&customerId=${live[1]}&packageId=${w.packageId}&editionId=${w.editionId}&limit=1`);
    expect(byCustomer.body.items.map((i: { id: string }) => i.id)).toEqual([made[1]]);
    const all = await crm.get(`/admin/bookings?q=${word}&limit=50`);
    expect(all.body.items.map((i: { id: string }) => i.id)).toEqual([...made].reverse());
  });
});

describe('no search words in logs or the audit trail', () => {
  it('no log line, console line or audit row holds the words, on success and on failure', async () => {
    const output: string[] = [];
    const spies: Array<ReturnType<typeof vi.spyOn>> = [];
    const previous = (Logger as unknown as { staticInstanceRef?: unknown }).staticInstanceRef;
    // The testing module drops every level below "error" (see bank-transfer-setup.test.ts): print them all while capturing.
    Logger.overrideLogger(new ConsoleLogger({ logLevels: ['error', 'warn', 'log', 'debug', 'verbose'] }));
    for (const stream of [process.stdout, process.stderr]) {
      spies.push(vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
        output.push(String(chunk));
        (rest.find((x) => typeof x === 'function') as (() => void) | undefined)?.();
        return true;
      }) as typeof stream.write));
    }
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) spies.push(vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void output.push(a.map(String).join(' '))));
    const audits = await t.prisma.auditLog.count();
    try {
      const secret = `secretword${tag}`;
      expect((await search(owner, `${secret} fernandez${tag}`)).status).toBe(200);
      expect((await search(owner, `${secret}${'q'.repeat(100)}`)).status).toBe(422);
      expect((await owner.post(SEARCH, { q: secret, other: secret })).status).toBe(422);
      expect((await t.http().post(SEARCH).set(STATE_HEADERS).send({ q: secret })).status).toBe(401);
      // Control: the capture works (a line written through the Nest logger at a level below "error" is seen).
      new Logger('Control').log('control-line');
      expect(output.join('\n')).toContain('control-line');
      expect(output.join('\n').toLowerCase()).not.toContain(tag);
      expect(await t.prisma.auditLog.count()).toBe(audits);
    } finally {
      for (const s of spies) s.mockRestore();
      if (previous) Logger.overrideLogger(previous as ConsoleLogger);
    }
  });
});

/** Everything printed while `run` runs, every Nest logger level included (see bank-transfer-setup.test.ts). */
async function captureOutput(run: () => Promise<void>): Promise<string> {
  const output: string[] = [];
  const spies: Array<ReturnType<typeof vi.spyOn>> = [];
  const previous = (Logger as unknown as { staticInstanceRef?: unknown }).staticInstanceRef;
  Logger.overrideLogger(new ConsoleLogger({ logLevels: ['error', 'warn', 'log', 'debug', 'verbose'] }));
  for (const stream of [process.stdout, process.stderr]) {
    spies.push(vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      output.push(String(chunk));
      (rest.find((x) => typeof x === 'function') as (() => void) | undefined)?.();
      return true;
    }) as typeof stream.write));
  }
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) spies.push(vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void output.push(a.map(String).join(' '))));
  try {
    await run();
    new Logger('Control').log('control-line');
  } finally {
    for (const sp of spies) sp.mockRestore();
    if (previous) Logger.overrideLogger(previous as ConsoleLogger);
  }
  const all = output.join('\n');
  expect(all).toContain('control-line');
  return all;
}

describe('rate limit (per person and per address, behind a trusted proxy)', () => {
  let tr: TestApp;
  beforeAll(async () => {
    // A proxy on the loopback address is trusted, so each test chooses its client address with X-Forwarded-For.
    tr = await makeApp({ TRUST_PROXY: 'loopback' });
  });
  afterAll(async () => {
    await tr.close();
  });
  const person = async (address: string) => {
    const s = await createStaff(tr, { permissions: [...PANEL_SEARCH_PERMISSIONS.races] });
    const cookie = await signInStaff(tr, s);
    return (q: string) => tr.http().post(SEARCH).set(STATE_HEADERS).set('Cookie', cookie).set('X-Forwarded-For', address).send({ q });
  };

  it(`the ${PANEL_SEARCHES_PER_MINUTE_PER_USER + 1}th search in a minute by one person is 429, and the words reach no log line`, async () => {
    const a = await person('203.0.113.10');
    const words = `limited${tag}`;
    const out = await captureOutput(async () => {
      for (let i = 0; i < PANEL_SEARCHES_PER_MINUTE_PER_USER; i++) expect((await a(`${words}${i}`)).status).toBe(200);
      const r = await a(words);
      expect(r.status).toBe(429);
      expect(r.headers['retry-after']).toBe('60');
      expect(JSON.stringify(r.body)).not.toContain(tag);
    });
    expect(out.toLowerCase()).not.toContain(tag);
    // Another person from another address is not affected.
    expect((await (await person('203.0.113.11'))(words)).status).toBe(200);
  });

  it(`${PANEL_SEARCHES_PER_MINUTE_PER_IP} searches a minute per address, an IPv6 /64 counting as one address`, async () => {
    const [a, b, c] = [await person('2001:db8:1:2::a'), await person('2001:db8:1:2::b'), await person('2001:db8:1:2:ffff::c')];
    const elsewhere = await person('2001:db8:1:3::1');
    const out = await captureOutput(async () => {
      for (let i = 0; i < PANEL_SEARCHES_PER_MINUTE_PER_IP / 2; i++) expect((await a(`ip${tag}${i}`)).status).toBe(200);
      for (let i = 0; i < PANEL_SEARCHES_PER_MINUTE_PER_IP / 2; i++) expect((await b(`ip${tag}${i}`)).status).toBe(200);
      // A third person in the same /64 has not searched yet, but the address has used its minute.
      expect((await c(`ip${tag}`)).status).toBe(429);
    });
    expect(out.toLowerCase()).not.toContain(tag);
    expect((await elsewhere(`ip${tag}`)).status).toBe(200);
  });
});
