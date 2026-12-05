import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OWNER_ROLE } from '../../../src/platform/access/access.service';
import { testConfig } from '../../support/platform';
import { PermissionRegistry } from '../../../src/platform/access/permissions';
import { CONTENT_PERMISSIONS as CP } from '../../../src/modules/content/manifest';
import { CATALOGUE_PERMISSIONS as C } from '../../../src/modules/catalogue/manifest';
import { SITE_LOCALES_AUDIT_ACTION, SITE_LOCALES_SETTING } from '../../../src/modules/content/site-locales.service';
import { STATE_HEADERS, StaffFixture, TestApp, cookieFrom, createStaff, freshCode, makeApp, signInStaff } from '../../support/auth';

// Task 12.1: the es-ES switch. Owner only (step-up, never an API key), its own routes, never the generic settings routes.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ API_KEY_FAILED_PER_MINUTE: '100000', API_KEY_RATE_LIMIT_PER_MINUTE: '100000' });
  await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
});
afterAll(async () => {
  await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
  await t.close();
});

type Client = Awaited<ReturnType<typeof client>>;
async function client(s: StaffFixture) {
  let cookie = await signInStaff(t, s);
  const http = () => t.http();
  // A step-up renews the session token (task 8.5): keep the cookie the API gives back, as a browser does.
  const keep = <R extends { headers: Record<string, unknown> }>(r: R): R => {
    const renewed = cookieFrom(r, 'mt_staff_session');
    if (renewed) cookie = `mt_staff_session=${renewed}`;
    return r;
  };
  return {
    staff: s,
    get: (path: string) => http().get(path).set('Cookie', cookie),
    put: (path: string, body: unknown) => http().put(path).set(STATE_HEADERS).set('Cookie', cookie).send(body as object),
    post: (path: string, body: unknown) => http().post(path).set(STATE_HEADERS).set('Cookie', cookie).send(body as object),
    staleStepUp: () => t.prisma.session.updateMany({ where: { userId: s.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } }),
    stepUp: async () => expect(keep(await http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, s) })).status).toBe(200),
  };
}
const owner = async (): Promise<Client> => client(await createStaff(t, { owner: true }));
const reason = 'Native review done';
const current = async () => (await t.http().get('/content/site')).body.locales as string[];
const version = async () => (await t.prisma.setting.findUnique({ where: { key: SITE_LOCALES_SETTING } }))?.version ?? 0;
const audits = async () => t.prisma.auditLog.count({ where: { action: SITE_LOCALES_AUDIT_ACTION } });

describe('public reading', () => {
  it('with no row serves only en-AU, with a short public cache and nothing else in the body', async () => {
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
    const res = await t.http().get('/content/site');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ defaultLocale: 'en-AU', locales: ['en-AU'] });
    expect(res.headers['cache-control']).toBe('public, max-age=10');
  });

  it('a stored value the code no longer accepts never breaks the route: only known languages, en-AU first', async () => {
    for (const [value, expected] of [
      [{ locales: ['fr-FR', 'es-ES'] }, ['en-AU', 'es-ES']],
      [{ locales: ['es-ES'] }, ['en-AU', 'es-ES']],
      ['garbage', ['en-AU']],
      [{ locales: 'es-ES' }, ['en-AU']],
    ] as const) {
      await t.prisma.setting.upsert({ where: { key: SITE_LOCALES_SETTING }, create: { key: SITE_LOCALES_SETTING, value: value as never, version: 1 }, update: { value: value as never } });
      const res = await t.http().get('/content/site');
      expect(res.status, JSON.stringify(value)).toBe(200);
      expect(res.body.locales, JSON.stringify(value)).toEqual(expected);
    }
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
  });
});

describe('permission and step-up', () => {
  it('declares content.locale.manage with step-up and never as an API key scope; neither start-up nor db:seed gives it to any role', async () => {
    const def = t.app.get(PermissionRegistry).get(CP.localeManage);
    expect(def).toMatchObject({ requiresStepUp: true, apiKeyScopable: false, module: 'content' });
    // The owner holds it implicitly (every declared permission), never through a row.
    const owner = await t.prisma.role.findUniqueOrThrow({ where: { key: OWNER_ROLE }, select: { id: true } });
    const holders = () => t.prisma.rolePermission.findMany({ where: { permissionKey: CP.localeManage }, select: { roleId: true }, orderBy: { roleId: 'asc' } });
    // Every role that holds it here was made by a test fixture (createStaff) in this database; none is a system role and
    // none is the owner role. The seed adds no holder.
    const before = await holders();
    const { seed } = await import('../../../prisma/seed/seed');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await seed(t.prisma as never, 'test', testConfig());
    } finally {
      log.mockRestore();
    }
    const after = await holders();
    expect(after.filter((h) => !before.some((b) => b.roleId === h.roleId))).toEqual([]);
    expect(after.some((h) => h.roleId === owner.id)).toBe(false);
    expect(await t.prisma.rolePermission.count({ where: { permissionKey: CP.localeManage, role: { isSystem: true } } })).toBe(0);
    // And no code grants it: only its manifest, its route and its service name it.
    const grep = execFileSync('grep', ['-rlE', "content\\.locale\\.manage|localeManage", 'src', 'prisma/seed', 'scripts'], { cwd: join(__dirname, '..', '..', '..'), encoding: 'utf8' });
    expect(grep.trim().split('\n').sort()).toEqual(['src/modules/content/manifest.ts', 'src/modules/content/site-locales.controller.ts', 'src/modules/content/site-locales.service.ts']);
  });

  it('without the permission 403, with it but no recent step-up step_up_required, with both 200 and audited', async () => {
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
    const reader = await client(await createStaff(t, { permissions: [CP.contentRead, CP.contentManage, CP.contentPublish] }));
    expect((await reader.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: 0, reason })).status).toBe(403);
    // Task fix-owner-step-up (requirement change, 2026-12-06): content.locale.manage is not a critical permission, so an
    // owner's old sign-in check now covers it. The 5-minute rule is checked with a non-owner holding the permission.
    const manager = await client(await createStaff(t, { permissions: [CP.contentRead, CP.localeManage] }));
    await manager.staleStepUp();
    const stale = await manager.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: 0, reason });
    expect(stale.status).toBe(403);
    expect(stale.body.code).toBe('step_up_required');
    expect(await current()).toEqual(['en-AU']);
    await manager.stepUp();
    expect((await manager.put('/admin/site-locales', { locales: ['en-AU'], version: 0, reason })).status).toBe(200);
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
    // The owner, signed in a while ago: no new code, and the audit entry says the sign-in check was used.
    const o = await owner();
    await o.staleStepUp();
    const ok = await o.put('/admin/site-locales', { locales: ['es-ES', 'en-AU'], version: 0, reason });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ locales: ['en-AU', 'es-ES'], version: 1 });
    expect(await current()).toEqual(['en-AU', 'es-ES']);
    const row = await t.prisma.setting.findUniqueOrThrow({ where: { key: SITE_LOCALES_SETTING } });
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { action: SITE_LOCALES_AUDIT_ACTION, entityId: row.id }, orderBy: { occurredAt: 'desc' } });
    expect(log.actorId).toBe(o.staff.id);
    expect(log.changes).toEqual({ value: { before: null, after: { locales: ['en-AU', 'es-ES'] } }, _reason: '[pii]', _context: { stepUp: 'session_mfa' } });
    // Back off, so the before value is recorded too.
    expect((await o.put('/admin/site-locales', { locales: ['en-AU'], version: 1, reason })).body).toEqual({ locales: ['en-AU'], version: 2 });
    const off = await t.prisma.auditLog.findFirstOrThrow({ where: { action: SITE_LOCALES_AUDIT_ACTION, entityId: row.id }, orderBy: { occurredAt: 'desc' } });
    expect(off.changes).toEqual({ value: { before: { locales: ['en-AU', 'es-ES'] }, after: { locales: ['en-AU'] } }, _reason: '[pii]', _context: { stepUp: 'session_mfa' } });
  });

  it('an API key can never switch languages, and cannot even hold the scope', async () => {
    await t.prisma.featureFlag.upsert({ where: { key: 'module.integrations' }, create: { key: 'module.integrations', enabled: true }, update: { enabled: true } });
    const o = await owner();
    const refused = await o.post('/admin/integrations/api-keys', { name: 'x', scopes: [CP.localeManage] });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('scope_requires_step_up');
    const key = await o.post('/admin/integrations/api-keys', { name: 'x', scopes: [C.raceRead] });
    expect(key.status).toBe(201);
    const before = await version();
    const res = await t.http().put('/admin/site-locales').set('Authorization', `Bearer ${key.body.token}`).send({ locales: ['en-AU', 'es-ES'], version: before, reason });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('api_key_cannot_use_step_up_permission');
    expect(await version()).toBe(before);
  });
});

describe('validation, versions and idempotence', () => {
  it('rejects every list that is not defined in code, has duplicates or lacks en-AU, and bodies without reason or version (422, nothing written)', async () => {
    const o = await owner();
    const v = await version();
    const n = await audits();
    for (const body of [
      { locales: [], version: v, reason },
      { locales: ['es-ES'], version: v, reason },
      { locales: ['en-AU', 'fr-FR'], version: v, reason },
      { locales: ['en-AU', 'en-AU'], version: v, reason },
      { locales: ['en-AU', 'es-ES', 'es-ES'], version: v, reason },
      { locales: [1], version: v, reason },
      { locales: 'en-AU', version: v, reason },
      { locales: ['en-AU', 'es-ES'], version: v, reason, extra: true },
      { locales: ['en-AU', 'es-ES'], version: v },
      { locales: ['en-AU', 'es-ES'], version: v, reason: '   ' },
      { locales: ['en-AU', 'es-ES'], reason },
    ]) {
      const res = await o.put('/admin/site-locales', body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await version()).toBe(v);
    expect(await audits()).toBe(n);
  });

  it('a stale version is a 409; the same list again is a 200 with no new audit row, even with the old version (a retry)', async () => {
    const o = await owner();
    const v = await version();
    const on = await o.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: v, reason });
    expect(on.status).toBe(200);
    const n = await audits();
    const retry = await o.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: v, reason });
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual({ locales: ['en-AU', 'es-ES'], version: v + 1 });
    expect(await audits()).toBe(n);
    const stale = await o.put('/admin/site-locales', { locales: ['en-AU'], version: v, reason });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
    expect(await current()).toEqual(['en-AU', 'es-ES']);
  });

  it('two first writes at once: one wins, the other is a 409', async () => {
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
    const [a, b] = await Promise.all([owner(), owner()]);
    const results = await Promise.all([a.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: 0, reason }), b.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: 0, reason })]);
    const statuses = results.map((r) => r.status).sort();
    // The loser either sees the row and finds the same list (200, no-op) or hits the unique key while creating (409).
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
    expect(await version()).toBe(1);
    const [c, d] = await Promise.all([owner(), owner()]);
    const racing = await Promise.all([c.put('/admin/site-locales', { locales: ['en-AU'], version: 1, reason }), d.put('/admin/site-locales', { locales: ['en-AU'], version: 1, reason })]);
    expect(racing.map((r) => r.status).sort()).toEqual([200, 200]);
    expect(await version()).toBe(2);
  });
});

describe('generic settings and the panel view', () => {
  it('the generic settings routes neither list nor change the key, even for an owner with step-up', async () => {
    const o = await owner();
    const list = await o.get('/admin/settings');
    expect(list.status).toBe(200);
    expect((list.body as Array<{ key: string }>).map((s) => s.key)).not.toContain(SITE_LOCALES_SETTING);
    const v = await version();
    const res = await o.put(`/admin/settings/${SITE_LOCALES_SETTING}`, { value: { locales: ['en-AU', 'es-ES'] }, version: v });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('setting_unknown');
    expect(await version()).toBe(v);
  });

  it('GET /admin/site-locales is answered by its own route (not the content :kind route) with state, last change and canManage', async () => {
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
    const reader = await client(await createStaff(t, { permissions: [CP.contentRead] }));
    const empty = await reader.get('/admin/site-locales');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      defaultLocale: 'en-AU', locales: ['en-AU'], version: 0, changedAt: null, changedBy: null, canManage: false,
      registered: [{ tag: 'en-AU', enabled: true, alwaysOn: true }, { tag: 'es-ES', enabled: false, alwaysOn: false }],
    });
    const o = await owner();
    expect((await o.put('/admin/site-locales', { locales: ['en-AU', 'es-ES'], version: 0, reason })).status).toBe(200);
    const after = await o.get('/admin/site-locales');
    expect(after.body).toMatchObject({ locales: ['en-AU', 'es-ES'], version: 1, canManage: true, changedBy: { email: o.staff.email } });
    expect(typeof after.body.changedAt).toBe('string');
    const none = await client(await createStaff(t, { permissions: [] }));
    expect((await none.get('/admin/site-locales')).status).toBe(403);
    expect([401, 403]).toContain((await t.http().get('/admin/site-locales')).status);
    await t.prisma.setting.deleteMany({ where: { key: SITE_LOCALES_SETTING } });
  });
});
