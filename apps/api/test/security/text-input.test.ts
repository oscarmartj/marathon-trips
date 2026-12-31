import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RouteDoc, collectRoutes } from '../../src/platform/api-docs/routes';
import { FLAGS, FlagRegistry } from '../../src/platform/flags/flag-registry';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { KEPT_HEADERS, assertStorableRequest } from '../../src/platform/http/text-input.guard';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInCustomer, signInStaff } from '../support/auth';

/**
 * Task 24.12. Text the database cannot store or compare (a NUL character, an unpaired surrogate) is refused as a bad
 * request, on every route. The routes come from the application's own metadata, so a new one is covered without a line
 * here.
 */
vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

const NUL = '\u0000';
const BAD_URL = '%00';

let t: TestApp;
let routes: RouteDoc[];
let staff: string;
let customer: string;
let flagsBefore: Array<{ key: string; enabled: boolean }>;

beforeAll(async () => {
  t = await makeApp();
  // A module or flag that is off answers 404 before the request is looked at: all on, then put back.
  flagsBefore = await t.prisma.featureFlag.findMany({ select: { key: true, enabled: true } });
  for (const def of t.app.get(FlagRegistry).all()) {
    await t.app.get(FeatureFlagService).ensure(def.key, false);
    if (def.key !== FLAGS.maintenance) await t.prisma.featureFlag.update({ where: { key: def.key }, data: { enabled: true } });
  }
  routes = collectRoutes(t.app.get(ModulesContainer));
  staff = await signInStaff(t, await createStaff(t, { owner: true }));
  customer = (await signInCustomer(t)).cookie;
});

afterAll(async () => {
  const known = new Map(flagsBefore.map((f) => [f.key, f.enabled]));
  for (const def of t.app.get(FlagRegistry).all()) {
    await t.prisma.featureFlag.updateMany({ where: { key: def.key }, data: { enabled: known.get(def.key) ?? def.seedEnabled ?? false } });
  }
  await t.close();
});

/** The names a query schema reads, however it is wrapped. */
function keysOf(schema: unknown, out: Set<string> = new Set()): Set<string> {
  const s = schema as { shape?: Record<string, unknown>; def?: { in?: unknown; out?: unknown; options?: unknown[]; innerType?: unknown; left?: unknown; right?: unknown } } | undefined;
  if (!s) return out;
  if (s.shape) for (const k of Object.keys(s.shape)) out.add(k);
  for (const inner of [s.def?.in, s.def?.out, s.def?.innerType, s.def?.left, s.def?.right, ...(s.def?.options ?? [])]) if (inner) keysOf(inner, out);
  return out;
}

const validParam = (type: 'string' | 'uuid' | 'integer'): string =>
  type === 'uuid' ? '00000000-0000-4000-8000-000000000000' : type === 'integer' ? String(new Date().getUTCFullYear()) : 'abc';

interface Case { route: RouteDoc; where: string; url: string }

/** One request per string a route takes from its address: each path parameter in turn, and each query name. */
function addressCases(route: RouteDoc): Case[] {
  const params = route.args.flatMap((a) => (a.in === 'path' ? [a] : []));
  const queryNames = new Set<string>();
  let takesQuery = false;
  for (const a of route.args) {
    if (a.in !== 'query') continue;
    takesQuery = true;
    if ('schema' in a) keysOf(a.schema, queryNames);
    else queryNames.add(a.name);
  }
  const build = (bad: string | null, query: string): string =>
    route.path.split('/').map((seg) => {
      if (!seg.startsWith(':')) return seg;
      const name = seg.slice(1);
      return name === bad ? `a${BAD_URL}b` : validParam(params.find((p) => p.name === name)!.type);
    }).join('/') + query;
  const cases = params.map((p) => ({ route, where: `path ${p.name}`, url: build(p.name, '') }));
  // Every route that takes a query, or a parameter, also gets a name it does not read.
  if (takesQuery || params.length > 0) {
    for (const name of [...queryNames, 'unknown']) cases.push({ route, where: `query ${name}`, url: build(null, `?${name}=a${BAD_URL}b`) });
    cases.push({ route, where: 'query key', url: build(null, `?a${BAD_URL}b=1`) });
  }
  return cases;
}

function send(method: string, url: string, mark: RouteDoc['mark']) {
  const agent = t.http()[method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](url);
  if (method !== 'GET') agent.set(STATE_HEADERS);
  if (mark.type === 'permission') agent.set('Cookie', staff);
  else if (mark.type === 'owned') agent.set('Cookie', mark.spec.kind === 'staff' ? staff : customer);
  return agent;
}

describe('text in the address of a request', () => {
  it('is refused as a bad request on every route, never answered as a server error', async () => {
    const cases = routes.flatMap(addressCases);
    expect(cases.length).toBeGreaterThan(300);
    const failed: string[] = [];
    const other: string[] = [];
    for (const c of cases) {
      const res = await send(c.route.method, c.url, c.route.mark);
      if (res.status >= 500) failed.push(`${c.route.key} (${c.where})`);
      else if (res.status !== 400 || res.body.code !== 'invalid_text') other.push(`${c.route.key} (${c.where}): ${res.status} ${res.body.code}`);
    }
    const routesFailed = new Set(failed.map((f) => f.split(' (')[0]));
    expect.soft(routesFailed.size, `routes with a server error:\n${failed.join('\n')}`).toBe(0);
    expect(other).toEqual([]);
  });

  it('refuses the catalogue search with the usual error shape', async () => {
    const res = await t.http().get('/catalogue/races?q=%00');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'invalid_text', message: expect.any(String) });
  });
});

/** One write route of each module; the refusal comes before the route's own validation, so the body need not be valid. */
const WRITES: Array<[string, string]> = [
  ['alerts', 'POST /alerts/subscriptions'],
  ['automations', 'POST /admin/automations'],
  ['bookings', 'POST /bookings'],
  ['catalogue', 'POST /admin/catalogue/races'],
  ['complaints', 'POST /admin/complaints'],
  ['content', 'POST /admin/content/:kind'],
  ['crm', 'POST /admin/quotes'],
  ['customer-portal', 'PUT /account/bookings/:reference/travellers/:slot'],
  ['dashboard', 'PUT /admin/go-live/:key'],
  ['keydates', 'POST /admin/key-dates'],
  ['organiser-exports', 'POST /admin/organiser-exports'],
  ['panel-search', 'POST /admin/search/records'],
  ['payments', 'POST /payment-links/view'],
  ['pricing', 'POST /pricing/quotes'],
  ['privacy', 'PUT /account/privacy/marketing-consent'],
  ['reports', 'POST /admin/reports'],
  ['suppliers', 'POST /admin/suppliers'],
  ['templates', 'POST /admin/templates/:channel'],
  ['waitlist', 'POST /waitlist'],
  ['platform auth', 'POST /auth/customer/magic-link'],
  ['platform access', 'POST /admin/staff'],
  ['platform common', 'POST /admin/tags'],
  ['platform integrations', 'POST /admin/integrations/webhooks'],
];

describe('text in the body of a request', () => {
  it.each([
    ['a NUL character in a value', { name: `a${NUL}b` }],
    ['an unpaired high surrogate', { name: 'a\ud800b' }],
    ['an unpaired low surrogate', { name: '\udc00' }],
    ['a NUL character deep in lists', { a: [{ b: ['fine', { c: `x${NUL}` }] }] }],
    ['a NUL character in a key', { [`k${NUL}`]: 1 }],
  ])('refuses %s', async (_label, body) => {
    const failed: string[] = [];
    for (const [module, key] of WRITES) {
      const route = routes.find((r) => r.key === key) ?? routes.find((r) => r.tag === module && r.method !== 'GET');
      expect(route, `no write route for ${module}: ${key}`).toBeDefined();
      const url = route!.path.replace(/:[A-Za-z0-9_]+/g, 'abc');
      const res = await send(route!.method, url, route!.mark).send(body);
      if (res.status !== 400 || res.body.code !== 'invalid_text') failed.push(`${route!.key}: ${res.status} ${res.body.code}`);
    }
    expect(failed).toEqual([]);
  });

  it('refuses it in a body that is otherwise valid, before anything is written', async () => {
    const before = await t.prisma.tag.count();
    const res = await t.http().post('/admin/tags').set(STATE_HEADERS).set('Cookie', staff).send({ name: `a${NUL}b`, colour: '#112233' });
    expect([res.status, res.body.code]).toEqual([400, 'invalid_text']);
    expect(await t.prisma.tag.count()).toBe(before);
  });

  it('refuses it in a form-encoded body', async () => {
    const res = await t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).type('form').send('email=a%00%40example.test');
    expect([res.status, res.body.code]).toEqual([400, 'invalid_text']);
  });

  it('walks a very deeply nested body without failing', async () => {
    const depth = 20_000;
    const body = `{"a":${'['.repeat(depth)}"x\\u0000"${']'.repeat(depth)}}`;
    const res = await t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).set('Content-Type', 'application/json').send(body);
    expect([res.status, res.body.code]).toEqual([400, 'invalid_text']);
  });

  it('refuses it in a header the application keeps', () => {
    for (const name of KEPT_HEADERS) expect(() => assertStorableRequest({ headers: { [name]: `a${NUL}b` } })).toThrow(expect.objectContaining({ status: 400, code: 'invalid_text' }));
    expect(() => assertStorableRequest({ headers: { 'user-agent': 'Mozilla/5.0', 'idempotency-key': 'abc' } })).not.toThrow();
  });

  it('leaves the bytes of a raw body alone', () => {
    expect(() => assertStorableRequest({ body: Buffer.from([0, 1, 2]), headers: {} })).not.toThrow();
  });

  it('stores valid text exactly as it was sent', async () => {
    const name = `Zoë 🏃 ${Date.now().toString(36)}`;
    const res = await request(t.app.getHttpServer()).post('/admin/tags').set(STATE_HEADERS).set('Cookie', staff).send({ name, colour: '#112233' });
    expect(res.status).toBe(201);
    const row = await t.prisma.tag.findFirst({ where: { name } });
    expect(row?.name).toBe(name);
    await t.prisma.tag.deleteMany({ where: { name } });
  });
});
