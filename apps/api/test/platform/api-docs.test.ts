import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { CanActivate } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Validator } from '@seriousme/openapi-schema-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Public } from '../../src/platform/access/access.decorators';
import { PERMISSIONS, PermissionRegistry } from '../../src/platform/access/permissions';
import { ApiDocsModule } from '../../src/platform/api-docs/api-docs.module';
import { ApiDocsService } from '../../src/platform/api-docs/api-docs.service';
import { ALSO_REQUIRES, BODY_DOCS, DOC_EXCLUSIONS, PUBLIC_DOC_ROUTES, PUBLIC_NOT_FOR_THIRD_PARTIES, REQUEST_WITHOUT_BODY } from '../../src/platform/api-docs/classification';
import { buildDocuments, type Json } from '../../src/platform/api-docs/openapi';
import { collectRoutes } from '../../src/platform/api-docs/routes';
import type { AppConfig } from '../../src/platform/config/config';
import { FLAGS } from '../../src/platform/flags/flag-registry';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { ZodPipe } from '../../src/platform/http/zod.pipe';
import { INTEGRATIONS_PERMISSIONS as IP } from '../../src/platform/integrations/permissions';
import { KINDS } from '../../src/modules/content/kinds';
import * as shared from '@mt/shared';
import { STATE_HEADERS, type TestApp, createStaff, makeApp, signInCustomer, signInStaff } from '../support/auth';
import { allRoutes } from '../support/routes';

let t: TestApp;
let full: Json;
let pub: Json;
beforeAll(async () => {
  // Every public operation is called once below with one key: lift the per-key limit for this file only.
  t = await makeApp({ API_KEY_RATE_LIMIT_PER_MINUTE: '100000', API_KEY_FAILED_PER_MINUTE: '100000' });
  ({ full, public: pub } = t.app.get(ApiDocsService).documents());
}, 60_000);
afterAll(async () => t.close(), 60_000);

const setDocsFlag = async (enabled: boolean) => {
  await t.app.get(FeatureFlagService).ensure(FLAGS.publicApiDocs, enabled);
  await t.prisma.featureFlag.update({ where: { key: FLAGS.publicApiDocs }, data: { enabled } });
};

type Op = { key: string; method: string; path: string; op: Json };
const nestPath = (p: string) => p.replace(/\{([^}]+)\}/g, ':$1');
const opsOf = (doc: Json): Op[] =>
  Object.entries(doc.paths as Json).flatMap(([p, ops]) => Object.entries(ops as Json).map(([m, op]) => ({ key: `${m.toUpperCase()} ${nestPath(p)}`, method: m.toUpperCase(), path: nestPath(p), op: op as Json })));

/** Routes as Express really has them registered, whoever registered them. */
function expressRoutes(app: TestApp['app']): string[] {
  const router = (app.getHttpAdapter().getInstance() as { router: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> } }).router;
  return router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route!.methods).filter((m) => m !== '_all').map((m) => `${m.toUpperCase()} ${l.route!.path}`));
}

/** Registered routes missing from the document (minus the exclusions), and documented operations with no route. */
function coverageGaps(registered: string[], doc: Json): { undocumented: string[]; phantom: string[]; staleExclusions: string[] } {
  const documented = new Set(opsOf(doc).map((o) => o.key));
  const reg = new Set(registered);
  return {
    undocumented: [...reg].filter((k) => !documented.has(k) && !DOC_EXCLUSIONS[k]).sort(),
    phantom: [...documented].filter((k) => !reg.has(k)).sort(),
    staleExclusions: Object.keys(DOC_EXCLUSIONS).filter((k) => !reg.has(k)),
  };
}

function refsIn(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const n of node) refsIn(n, out);
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.add(v);
      else refsIn(v, out);
    }
  }
  return out;
}

describe('coverage (criterion 2)', () => {
  it('every_registered_route_is_documented_and_every_operation_is_a_route', () => {
    const gaps = coverageGaps(expressRoutes(t.app), full);
    expect(gaps).toEqual({ undocumented: [], phantom: [], staleExclusions: [] });
    // The same with the independent walk of the controllers the access tests use.
    const viaControllers = coverageGaps(allRoutes(t.app).map((r) => `${r.method} ${r.path}`), full);
    expect(viaControllers).toEqual({ undocumented: [], phantom: [], staleExclusions: [] });
    expect(opsOf(full).length).toBeGreaterThan(300);
  });

  it('a route added outside a controller is caught', async () => {
    @Controller('probe-docs')
    class Probe {
      @Get('one') @Public('test') one() { return {}; }
    }
    const mod = await Test.createTestingModule({ controllers: [Probe], providers: [PermissionRegistry] }).compile();
    const app = mod.createNestApplication({ logger: false });
    await app.init();
    (app.getHttpAdapter().getInstance() as { get: (p: string, h: () => void) => void }).get('/raw-probe', () => undefined);
    const docs = buildDocuments({ routes: collectRoutes(app.get(ModulesContainer)), permissions: app.get(PermissionRegistry), staffCookie: 's', customerCookie: 'c', production: false, brandName: 'B', partial: true });
    const gaps = coverageGaps(expressRoutes(app as never), docs.full);
    expect(gaps.undocumented).toEqual(['GET /raw-probe']);
    await app.close();
  });

  it('the generator throws on what it cannot document faithfully', async () => {
    class UnknownGuard implements CanActivate { canActivate() { return true; } }
    @Controller('probe-header') class H { @Get() @Public('t') h(@Headers('x-secret-thing') _v: string) { return {}; } }
    @Controller('probe-body') class B { @Post() @Public('t') b(@Body() _b: unknown) { return {}; } }
    @Controller('probe-guard') @UseGuards(UnknownGuard) class G { @Get() @Public('t') g() { return {}; } }
    @Controller('probe-path') class P { @Get('{*rest}') @Public('t') p() { return {}; } }
    const attempt = async (ctrl: new () => object) => {
      const mod = await Test.createTestingModule({ controllers: [ctrl], providers: [PermissionRegistry] }).compile();
      try {
        buildDocuments({ routes: collectRoutes(mod.get(ModulesContainer)), permissions: mod.get(PermissionRegistry), staffCookie: 's', customerCookie: 'c', production: false, brandName: 'B', partial: true });
        return 'built';
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    expect(await attempt(H)).toBe('api_docs_header_unknown');
    expect(await attempt(B)).toBe('api_docs_body_unvalidated');
    expect(await attempt(G)).toBe('api_docs_guard_unclassified');
    expect(await attempt(P)).toBe('api_docs_path_syntax');
  });

  it('both_documents_pass_an_openapi_3_1_validator_and_every_ref_resolves', async () => {
    for (const doc of [full, pub]) {
      const v = new Validator();
      const res = await v.validate(structuredClone(doc));
      expect(res.errors ?? []).toEqual([]);
      expect(res.valid).toBe(true);
      expect(doc.openapi).toBe('3.1.0');
      for (const ref of refsIn(doc)) {
        const [, , kind, name] = ref.split('/');
        expect(doc.components[kind!]?.[name!], ref).toBeDefined();
      }
    }
  });

  it('no schema part is unrepresentable today (it would show as an empty schema)', () => {
    expect(JSON.stringify(full).split('x-mt-unrepresentable').length - 1).toBe(0);
  });
});

describe('stricter generator (task 18.fix-1)', () => {
  const build = async (ctrl: new () => object) => {
    const mod = await Test.createTestingModule({ controllers: [ctrl], providers: [PermissionRegistry] }).compile();
    return buildDocuments({ routes: collectRoutes(mod.get(ModulesContainer)), permissions: mod.get(PermissionRegistry), staffCookie: 's', customerCookie: 'c', production: false, brandName: 'B', partial: true });
  };
  const code = async (ctrl: new () => object) => build(ctrl).then(() => 'built', (e: { code?: string }) => e.code);

  it('a route that changes something and takes @Req without a documented body makes the generator throw', async () => {
    @Controller('probe-req') class R { @Post() @Public('t') r(@Req() _req: unknown) { return {}; } }
    @Controller('probe-req-body') class RB { @Post() @Public('t') r(@Body(new ZodPipe(z.object({ a: z.string() }))) _b: unknown, @Req() _req: unknown) { return {}; } }
    @Controller('probe-req-get') class RG { @Get() @Public('t') r(@Req() _req: unknown) { return {}; } }
    expect(await code(R)).toBe('api_docs_request_unclassified');
    expect(await code(RB)).toBe('built');
    expect(await code(RG)).toBe('built');
  });

  it('every REQUEST_WITHOUT_BODY entry is a non-GET route that takes @Req and has no body argument', () => {
    const routes = new Map(collectRoutes(t.app.get(ModulesContainer)).map((r) => [r.key, r]));
    for (const [key, reason] of Object.entries(REQUEST_WITHOUT_BODY)) {
      const r = routes.get(key)!;
      expect(r, key).toBeDefined();
      expect(r.method, key).not.toBe('GET');
      expect(r.readsRequest, key).toBe(true);
      expect(r.args.some((a) => a.in === 'body'), key).toBe(false);
      expect(reason, key).toMatch(/no body$/);
    }
  });

  it('only the excluded webhook and the documented image upload read a body from the request object', () => {
    const src = join(__dirname, '../../src');
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((n) => (statSync(join(d, n)).isDirectory() ? n !== 'generated' && walk(join(d, n)) : n.endsWith('.ts') && files.push(join(d, n))));
    walk(src);
    // Controllers only: guards may read the body a ZodPipe documents (the promo code attempts, for instance).
    const reading = files.filter((f) => readFileSync(f, 'utf8').includes('@Controller(')).filter((f) => /\breq\.(body|pipe\(|on\()|readUpload\(req\b/.test(readFileSync(f, 'utf8'))).map((f) => relative(src, f).split('\\').join('/')).sort();
    expect(reading).toEqual(['modules/catalogue/race-media.controller.ts', 'modules/payments/controllers.ts']);
    expect(DOC_EXCLUSIONS['POST /payments/webhooks/:pathToken']).toBeDefined();
    expect(BODY_DOCS['POST /admin/catalogue/races/:raceId/media/images']).toBeDefined();
  });

  it('a ZodPipe on a path parameter is documented from its schema, never as a plain string', async () => {
    @Controller('probe-zod')
    class ZP {
      @Post(':code') @Public('t')
      z(@Param('code', new ZodPipe(z.string().regex(/^[a-z]{3}$/))) _c: string) { return {}; }
    }
    @Controller('probe-zod-two') class Two { @Get(':id') @Public('t') z(@Param('id', new ParseUUIDPipe(), new ZodPipe(z.uuid())) _i: string) { return {}; } }
    const op = (await build(ZP)).full.paths['/probe-zod/{code}'].post;
    expect(op.parameters.find((p: Json) => p.in === 'path').schema).toEqual({ type: 'string', pattern: '^[a-z]{3}$' });
    expect(op.responses['422']).toBeDefined();
    expect(await code(Two)).toBe('api_docs_param_pipes');
  });
});

describe('operations follow the code (criterion 1)', () => {
  it('a second permission checked inside a route is documented (task 19.fix-5): x-mt-also-requires and the description', () => {
    const ops = new Map(opsOf(full).map((o) => [o.key, o.op]));
    expect(ALSO_REQUIRES['GET /admin/payments/customers/:id/balances']).toEqual(['bookings.customer.read']);
    for (const [key, keys] of Object.entries(ALSO_REQUIRES)) {
      const op = ops.get(key)!;
      expect(op, key).toBeDefined();
      expect(op['x-mt-also-requires'], key).toEqual(keys);
      for (const k of keys) expect(op.description, key).toContain(`Also needs \`${k}\``);
    }
    for (const [key, op] of ops) if (!ALSO_REQUIRES[key]) expect(op['x-mt-also-requires'], key).toBeUndefined();
    // The list says what the code checks: the balances route asserts customer read before it answers.
    const src = readFileSync(join(__dirname, '../../src/modules/payments/controllers.ts'), 'utf8');
    const handler = src.slice(src.indexOf("@Get('payments/customers/:id/balances')"), src.indexOf("@Get('payments/bookings/:id')"));
    expect(handler).toContain('assertPermission(this.prisma, req.auth, BOOKINGS_CRM_PERMISSIONS.customerRead)');
  });

  it('security, step-up, tag and body of every operation match the route marks and pipes', () => {
    const registry = t.app.get(PermissionRegistry);
    const ops = new Map(opsOf(full).map((o) => [o.key, o.op]));
    const ids = new Set<string>();
    for (const r of allRoutes(t.app)) {
      const key = `${r.method} ${r.path}`;
      if (DOC_EXCLUSIONS[key]) continue;
      const op = ops.get(key)!;
      expect(op, key).toBeDefined();
      expect(op.tags?.length, key).toBe(1);
      expect(ids.has(op.operationId), key).toBe(false);
      ids.add(op.operationId);
      const m = r.marks[0]!;
      if (m.type === 'public') expect(op.security, key).toEqual([]);
      else if (m.type === 'owned') expect(op.security, key).toEqual([{ [`${m.spec.kind}Session`]: [] }]);
      else {
        const def = registry.get(m.key)!;
        expect(op.security, key).toEqual(def.apiKeyScopable ? [{ staffSession: [] }, { apiKey: [m.key] }] : [{ staffSession: [] }]);
        expect(op['x-mt-step-up'], key).toBe(def.alwaysFreshStepUp ? 'always-fresh' : def.requiresStepUp ? 'recent' : 'none');
        expect(op['x-mt-permission'], key).toBe(m.key);
        // Task 21.5: a permission that needs step-up only for some requests says which.
        if (def.stepUpWhen && r.method !== 'DELETE') expect(op.description, key).toContain(`when ${def.stepUpWhen}`);
      }
      const params = r.path.split('/').filter((s) => s.startsWith(':')).map((s) => s.slice(1)).sort();
      expect(((op.parameters ?? []) as Json[]).filter((p) => p.in === 'path').map((p) => p.name).sort(), key).toEqual(params);
    }
  });

  it('a request body is documented exactly where a ZodPipe validates @Body, or BODY_DOCS says why not', () => {
    const container = t.app.get(ModulesContainer);
    for (const r of collectRoutes(container)) {
      if (DOC_EXCLUSIONS[r.key]) continue;
      const op = opsOf(full).find((o) => o.key === r.key)!.op;
      const zodBody = r.args.some((a) => a.in === 'body' && a.schema);
      expect(!!op.requestBody, r.key).toBe(zodBody || !!BODY_DOCS[r.key]);
      if (zodBody) {
        const schema = (r.args.find((a) => a.in === 'body') as { schema: unknown }).schema;
        expect(schema, r.key).toBeInstanceOf(Object);
      }
    }
  });

  it('BODY_DOCS for content names the very schemas content/kinds.ts validates with', () => {
    const name = (s: unknown) => Object.entries(shared).find(([, v]) => v === s)?.[0];
    const creates = Object.values(KINDS).map((k) => name(k.create)).sort();
    const updates = Object.values(KINDS).map((k) => name(k.update)).sort();
    const c = BODY_DOCS['POST /admin/content/:kind']!;
    const u = BODY_DOCS['PATCH /admin/content/:kind/:id']!;
    expect(c.kind === 'oneOfShared' && [...c.schemas].sort()).toEqual(creates);
    expect(u.kind === 'oneOfShared' && [...u.schemas].sort()).toEqual(updates);
  });

  it('documents rate limits, flags and idempotency keys where the code has them', () => {
    const get = (k: string) => opsOf(full).find((o) => o.key === k)!.op;
    expect(get('POST /alerts/subscriptions').responses['429']).toBeDefined(); // @AuthRateLimit on the handler
    expect(get('POST /payment-links/view').responses['429']).toBeDefined(); // @UseGuards on the controller
    expect(get('POST /admin/catalogue/races/:raceId/media/images').responses['429']).toBeDefined(); // MediaUploadGuard
    expect(get('GET /catalogue/races').responses['429']).toBeUndefined();
    expect(get('POST /auth/customer/magic-link')['x-mt-flag']).toBe(FLAGS.customerSignIn);
    const idem = get('POST /booking-requests');
    expect(idem.parameters.find((p: Json) => p.in === 'header')).toMatchObject({ name: 'idempotency-key', required: true });
    expect(get('POST /admin/catalogue/races/:raceId/media/images').requestBody.content['image/jpeg']).toEqual({ schema: { type: 'string', format: 'binary' } });
    expect(get('GET /admin/catalogue/races').responses['200']['x-mt-response-schema']).toBe('undocumented');
  });
});

describe('the public document (criterion 3)', () => {
  it('holds only third-party public routes and API-key operations, with the key scheme only', () => {
    const registry = t.app.get(PermissionRegistry);
    const routes = new Map(allRoutes(t.app).map((r) => [`${r.method} ${r.path}`, r]));
    expect(Object.keys(pub.components.securitySchemes)).toEqual(['apiKey']);
    const text = JSON.stringify(pub);
    expect(text).not.toContain('staffSession');
    expect(text).not.toContain('customerSession');
    for (const { key, op } of opsOf(pub)) {
      const m = routes.get(key)!.marks[0]!;
      expect(m.type, key).not.toBe('owned');
      expect(DOC_EXCLUSIONS[key], key).toBeUndefined();
      expect(PUBLIC_NOT_FOR_THIRD_PARTIES[key], key).toBeUndefined();
      if (m.type === 'public') {
        expect(PUBLIC_DOC_ROUTES, key).toContain(key);
        expect(op.security).toEqual([]);
      } else if (m.type === 'permission') {
        const def = registry.get(m.key)!;
        expect(def.apiKeyScopable, key).toBe(true);
        expect(def.requiresStepUp, key).toBe(false);
        expect(op.security, key).toEqual([{ apiKey: [m.key] }]);
        expect(op['x-mt-step-up'], key).toBeUndefined();
      }
    }
    // Nothing for the panel, the customer account or the platform internals.
    expect(opsOf(pub).some((o) => /^\/(account|auth|admin\/(staff|roles|flags|settings|system|audit|integrations|docs|privacy|payments))/.test(o.path))).toBe(false);
    expect(opsOf(pub).some((o) => o.key === 'POST /pricing/quotes' || o.key === 'POST /booking-requests')).toBe(false);
  });

  it('every_public_route_is_classified and every list entry is a public route', () => {
    const routes = allRoutes(t.app);
    const isPublic = new Set(routes.filter((r) => r.marks[0]?.type === 'public').map((r) => `${r.method} ${r.path}`));
    const classified = new Set([...PUBLIC_DOC_ROUTES, ...Object.keys(PUBLIC_NOT_FOR_THIRD_PARTIES), ...Object.keys(DOC_EXCLUSIONS)]);
    expect([...isPublic].filter((k) => !classified.has(k))).toEqual([]);
    expect([...PUBLIC_DOC_ROUTES, ...Object.keys(PUBLIC_NOT_FOR_THIRD_PARTIES)].filter((k) => !isPublic.has(k))).toEqual([]);
    expect(PUBLIC_DOC_ROUTES.filter((k) => PUBLIC_NOT_FOR_THIRD_PARTIES[k])).toEqual([]);
  });

  it('keeps no component it does not reference', () => {
    const refs = refsIn(pub);
    for (const kind of ['schemas', 'responses'] as const) {
      for (const name of Object.keys(pub.components[kind] ?? {})) expect(refs.has(`#/components/${kind}/${name}`), name).toBe(true);
    }
  });

  it('a third party can call every operation it lists: none answers 401 or 403', async () => {
    await setDocsFlag(true);
    const registry = t.app.get(PermissionRegistry);
    const scopes = registry.all().filter((d) => d.apiKeyScopable).map((d) => d.key);
    const owner = await createStaff(t, { permissions: [...scopes, IP.apiKeyManage] });
    const cookie = await signInStaff(t, owner);
    const created = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', cookie).send({ name: 'Docs check', scopes });
    expect(created.status).toBe(201);
    const token = created.body.token as string;
    const value = (p: Json) => (p.schema?.format === 'uuid' ? randomUUID() : p.schema?.type === 'integer' ? '2026' : 'example');
    const refused: string[] = [];
    for (const { method, path, op } of opsOf(pub)) {
      const url = path.replace(/:([A-Za-z0-9_]+)/g, (_, n: string) => value(((op.parameters ?? []) as Json[]).find((p) => p.name === n) ?? {}));
      let req = t.http()[method.toLowerCase() as 'get'](url);
      if ((op.security as Json[]).length > 0) req = req.set('Authorization', `Bearer ${token}`);
      if (((op.parameters ?? []) as Json[]).some((p) => p.name === 'idempotency-key')) req = req.set('Idempotency-Key', randomUUID());
      if (method !== 'GET' && method !== 'DELETE') req = req.send({});
      const res = await req;
      if (res.status === 401 || res.status === 403) refused.push(`${method} ${path} ${res.status} ${res.body?.code}`);
    }
    expect(refused).toEqual([]);
  }, 120_000);
});

describe('no leaks (criterion 4)', () => {
  const PATTERNS: Array<[string, RegExp]> = [
    ['API key', /mtk_[a-z2-7]{12}_/],
    ['private key', /-----BEGIN/],
    ['gateway key', /\b(sk|pk|rk)_(live|test)_/],
    ['database or cache URL', /(postgres(ql)?|redis|mysql):\/\//i],
    ['internal proxy header', /x-mt-proxied/i],
    ['CSRF header', /x-mt-csrf/i],
    ['secret variable name', /\b(DATABASE_URL|MIGRATION_DATABASE_URL|AUTH_HMAC_KEY|APP_ENCRYPTION_KEY|SMTP_PASS\w*)\b/],
    ['host name', /localhost|127\.0\.0\.1|\.internal\b/i],
    ['email address', /[A-Za-z0-9._%+-]+@(?!example\.(com|org|net)\b)[A-Za-z0-9-]+\.[A-Za-z.]{2,}/],
    ['bearer token', /Bearer\s+[A-Za-z0-9_-]{20,}/],
  ];

  it('no secret, key, internal header or real value appears in either document', () => {
    for (const doc of [full, pub]) {
      const text = JSON.stringify(doc);
      for (const [what, re] of PATTERNS) expect(re.test(text), what).toBe(false);
      // The configuration's secret-like values (keys, secrets, passwords, tokens, URLs) never appear.
      for (const [k, v] of Object.entries(t.config as Record<string, unknown>)) {
        if (!/KEY|SECRET|PASSWORD|TOKEN|URL/.test(k) || typeof v !== 'string' || v.length < 8) continue;
        expect(text.includes(v), k).toBe(false);
      }
    }
  });

  it('the pattern list finds what it is meant to find', () => {
    const planted = JSON.stringify({ a: 'mtk_abcdefghijkl_x', b: 'postgresql://u:p@h/d', c: 'x-mt-csrf', d: 'someone@realmail.com.au' });
    expect(PATTERNS.filter(([, re]) => re.test(planted)).map(([w]) => w)).toEqual(['API key', 'database or cache URL', 'CSRF header', 'email address']);
    expect(PATTERNS.some(([, re]) => re.test(JSON.stringify({ e: 'runner@example.com' })))).toBe(false);
  });
});

describe('access to the documents (criterion 5)', () => {
  it('public document follows docs.public_api; status says which', async () => {
    await setDocsFlag(false);
    expect((await t.http().get('/docs/public/openapi.json')).status).toBe(404);
    expect((await t.http().get('/docs/status')).body).toEqual({ publicApi: false });
    await setDocsFlag(true);
    const res = await t.http().get('/docs/public/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body['x-mt-try-it-out']).toEqual(['get']);
    expect((await t.http().get('/docs/status')).body).toEqual({ publicApi: true });
  });

  it('full document: anonymous 401, customer 401, staff without the permission 403, with it 200, API key 403', async () => {
    await setDocsFlag(false); // the full document does not depend on the flag
    expect((await t.http().get('/admin/docs/openapi.json')).status).toBe(401);
    const customer = await signInCustomer(t);
    expect((await t.http().get('/admin/docs/openapi.json').set('Cookie', customer.cookie)).status).toBe(401);
    const without = await createStaff(t, { permissions: [PERMISSIONS.flagRead] });
    expect((await t.http().get('/admin/docs/openapi.json').set('Cookie', await signInStaff(t, without))).status).toBe(403);
    const reader = await createStaff(t, { permissions: [PERMISSIONS.systemRead, ...t.app.get(PermissionRegistry).all().filter((d) => d.apiKeyScopable).map((d) => d.key), IP.apiKeyManage] });
    const cookie = await signInStaff(t, reader);
    const ok = await t.http().get('/admin/docs/openapi.json').set('Cookie', cookie);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body['x-mt-try-it-out']).toEqual(['get']); // not production
    const key = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', cookie).send({ name: 'All scopes', scopes: t.app.get(PermissionRegistry).all().filter((d) => d.apiKeyScopable).map((d) => d.key) });
    expect((await t.http().get('/admin/docs/openapi.json').set('Authorization', `Bearer ${key.body.token}`)).status).toBe(403);
  });

  it('production turns "Try it out" off for the full document only', () => {
    const container = t.app.get(ModulesContainer);
    const docs = buildDocuments({ routes: collectRoutes(container), permissions: t.app.get(PermissionRegistry), staffCookie: 's', customerCookie: 'c', production: true, brandName: 'B' });
    expect(docs.full['x-mt-try-it-out']).toEqual([]);
    expect(docs.public['x-mt-try-it-out']).toEqual(['get']);
  });
});

describe('the docs.public_api flag at start-up (review 1)', () => {
  const boot = async (appEnv: string, flags: Pick<FeatureFlagService, 'ensure'> = t.app.get(FeatureFlagService)) =>
    new ApiDocsModule(flags as FeatureFlagService, { APP_ENV: appEnv } as AppConfig).onApplicationBootstrap();
  const read = async () => (await t.prisma.featureFlag.findUnique({ where: { key: FLAGS.publicApiDocs } }))?.enabled;

  it.each([
    ['development', true],
    ['test', true],
    ['ci', true],
    ['staging', true],
    ['production', false],
  ])('a missing row in %s starts as %s', async (env, expected) => {
    await t.prisma.featureFlag.deleteMany({ where: { key: FLAGS.publicApiDocs } });
    await boot(env);
    expect(await read()).toBe(expected);
  });

  it('never changes a value set in the panel', async () => {
    await setDocsFlag(false);
    await boot('staging');
    expect(await read()).toBe(false);
    await setDocsFlag(true);
    await boot('production');
    expect(await read()).toBe(true);
  });

  it('a failure is logged and the API still starts', async () => {
    await expect(boot('staging', { ensure: async () => { throw new Error('database down'); } })).resolves.toBeUndefined();
  });
});

describe('the docs routes are ordinary routes', () => {
  it('carry their access marks and change no other route', () => {
    const docs = allRoutes(t.app).filter((r) => r.path.includes('/docs'));
    expect(docs.map((r) => `${r.method} ${r.path} ${r.marks.map((m) => m.type).join()}`).sort()).toEqual([
      'GET /admin/docs/openapi.json permission',
      'GET /docs/public/openapi.json public',
      'GET /docs/status public',
    ]);
  });
});
