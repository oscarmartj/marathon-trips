import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OwnedBy, Public, RequirePermission } from '../../src/platform/access/access.decorators';
import { ZodPipe } from '../../src/platform/http/zod.pipe';
import { AccessGuard } from '../../src/platform/access/access.guard';
import { AccessService, OWNER_ROLE, computeEffective } from '../../src/platform/access/access.service';
import { PERMISSIONS, PermissionRegistry } from '../../src/platform/access/permissions';
import { FlagRegistry } from '../../src/platform/flags/flag-registry';
import { SettingsService } from '../../src/platform/flags/flags.service';
import { SessionService } from '../../src/platform/auth/session.service';
import { APP_CONFIG, PrismaService } from '../../src/platform/database/prisma.service';
import { configureApp } from '../../src/platform/http/configure-app';
import { STATE_HEADERS, TestApp, cookieFrom, createStaff, makeApp, signInCustomer, signInStaff, signInStaffWithRecoveryCode, freshCode, uniqueEmail } from '../support/auth';
import { OWNED_ROUTE_FIXTURES } from '../support/owned-route-fixtures';
import { checkOwnedRoutes } from '../support/owned-routes';
import { allRoutes } from '../support/routes';
import { newToken, tokenHash } from '../../src/platform/auth/tokens';

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
  // A financial setting (its change needs platform.setting.manageFinancial, a step-up permission that is not critical).
  const settings = t.app.get(SettingsService);
  if (!settings.definition('test.money')) settings.define('test.money', z.string().length(3), 1, { financial: true, description: 'test financial setting' });
});
afterAll(async () => t.close());

const stepUpOld = (userId: string) => t.prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });

describe('access marks (plan 4.1)', () => {
  it('every_route_has_exactly_one_access_mark', () => {
    const routes = allRoutes(t.app);
    expect(routes.length).toBeGreaterThan(20);
    const bad = routes.filter((r) => r.marks.length !== 1).map((r) => `${r.method} ${r.path} (${r.marks.length})`);
    expect(bad).toEqual([]);
  });

  it('a route with no mark or with two is denied by the guard', async () => {
    @Controller('probe')
    class Probe {
      @Get('none') none() { return { ok: true }; }
      @Get('two') @Public('test') @RequirePermission(PERMISSIONS.flagRead) two() { return { ok: true }; }
      @Get('open') @Public('test') open() { return { ok: true }; }
    }
    const mod = await Test.createTestingModule({
      controllers: [Probe],
      providers: [
        { provide: APP_CONFIG, useValue: t.config }, { provide: PrismaService, useValue: t.prisma }, PermissionRegistry, AccessService, SessionService,
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    const app = mod.createNestApplication({ logger: false });
    configureApp(app, t.config);
    await app.init();
    try {
      expect((await request(app.getHttpServer()).get('/probe/none')).body.code).toBe('route_not_marked');
      expect((await request(app.getHttpServer()).get('/probe/two')).body.code).toBe('route_not_marked');
      expect((await request(app.getHttpServer()).get('/probe/open')).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('every_owned_route_rejects_other_customer and self_routes_take_no_resource_ids (path, query and body)', async () => {
    const a = await signInCustomer(t);
    const b = await signInCustomer(t);
    const { problems, checked } = await checkOwnedRoutes(t, OWNED_ROUTE_FIXTURES, a, b);
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(5);
    // Customer-resource fixtures build real data (task 2.4: a priced, open package and a booking request).
  }, 60_000);

  it('the owned-route harness catches a leaky route, a missing fixture and self routes that take ids', async () => {
    let db: TestApp['prisma'] | null = null;
    const ownsSession = async ({ userId, params }: { userId: string; params: Record<string, string> }) =>
      !!(await db!.session.findFirst({ where: { id: params.id, userId } }));
    @Controller('probe')
    class Probe {
      @Get('sessions/:id') @OwnedBy({ kind: 'customer', resource: 'session', fixture: 'probeSession', owns: ownsSession }) good() { return { ok: true }; }
      @Get('leaky/:id') @OwnedBy({ kind: 'customer', resource: 'session', fixture: 'probeLeaky', owns: async () => true }) leaky() { return { ok: true }; }
      @Get('unfixtured/:id') @OwnedBy({ kind: 'customer', resource: 'session', fixture: 'nobodyWroteThis', owns: ownsSession }) unfixtured() { return { ok: true }; }
      @Post('self-body') @OwnedBy({ kind: 'customer', resource: 'self' }) selfBody(@Body(new ZodPipe(z.strictObject({ bookingId: z.string() }))) _b: unknown) { return {}; }
      @Get('self-query') @OwnedBy({ kind: 'customer', resource: 'self' }) selfQuery(@Query('id') _id: string) { return {}; }
    }
    const probe = await makeApp({}, { controllers: [Probe] });
    db = probe.prisma;
    try {
      const a = await signInCustomer(probe);
      const b = await signInCustomer(probe);
      const sessionOf = async (c: { userId: string }) => (await probe.prisma.session.findFirstOrThrow({ where: { userId: c.userId, revokedAt: null } })).id;
      const fixture = (path: string) => ({
        create: async (tt: TestApp, owner: typeof a, other: typeof b) => {
          const id = await sessionOf(owner);
          return { asOwner: () => tt.http().get(`/probe/${path}/${id}`).set('Cookie', owner.cookie), asOther: () => tt.http().get(`/probe/${path}/${id}`).set('Cookie', other.cookie) };
        },
      });
      // The app's own customer-resource routes (task 2.4 on) bring their fixtures; the probes add theirs.
      const { problems } = await checkOwnedRoutes(probe, { ...OWNED_ROUTE_FIXTURES, probeSession: fixture('sessions'), probeLeaky: fixture('leaky') }, a, b);
      expect(problems.sort()).toEqual([
        'GET /probe/leaky/:id: other customer got 200, expected 404',
        'GET /probe/self-query: self route reads the query',
        'GET /probe/unfixtured/:id: no fixture "nobodyWroteThis"',
        'POST /probe/self-body: self route takes bookingId in the body',
      ]);
    } finally {
      await probe.close();
    }
  }, 60_000);

  it('a handler mark never hides a controller mark: two marks at any level are denied and reported', async () => {
    @Controller('probe2')
    @RequirePermission(PERMISSIONS.flagManage)
    class Mixed {
      @Get('open') @Public('looks public but the controller needs a permission') open() { return { ok: true }; }
    }
    const probe = await makeApp({}, { controllers: [Mixed] });
    try {
      expect((await probe.http().get('/probe2/open')).body.code).toBe('route_not_marked');
      const bad = allRoutes(probe.app).filter((r) => r.marks.length !== 1).map((r) => r.path);
      expect(bad).toEqual(['/probe2/open']);
    } finally {
      await probe.close();
    }
  });
});

describe('permissions (plan 4.3)', () => {
  it('role_without_permission_gets_403 (401 without a session, 200 with the permission)', async () => {
    const without = await createStaff(t, { permissions: [PERMISSIONS.roleRead] });
    const withIt = await createStaff(t, { permissions: [PERMISSIONS.flagRead] });
    expect((await t.http().get('/admin/flags')).status).toBe(401);
    const denied = await t.http().get('/admin/flags').set('Cookie', await signInStaff(t, without));
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ code: 'forbidden', message: 'You do not have permission to do this' });
    expect((await t.http().get('/admin/flags').set('Cookie', await signInStaff(t, withIt))).status).toBe(200);
  });

  // Task fix-owner-step-up (decision of 2026-12-06): this test used to sign in an owner and expect every step-up route to
  // refuse. The requirement changed: an owner's sign-in TOTP check now satisfies step-up except on critical permissions.
  // So the manifest is checked with a non-owner holding every step-up permission (unchanged rule for them), and the
  // owner is checked against the critical list.
  it('step_up_enforced_from_permission_manifest: a non-owner with an old TOTP check is refused on every step-up route; an owner only on critical ones', async () => {
    const registry = t.app.get(PermissionRegistry);
    const stepUpRoutes = allRoutes(t.app).filter((r) => r.marks[0]?.type === 'permission' && registry.get((r.marks[0] as { key: string }).key)?.requiresStepUp);
    expect(stepUpRoutes.length).toBeGreaterThanOrEqual(5);
    const critical = (r: (typeof stepUpRoutes)[number]) => registry.get((r.marks[0] as { key: string }).key)?.alwaysFreshStepUp === true;
    expect(stepUpRoutes.filter(critical).length).toBeGreaterThanOrEqual(5);
    const stepUpKeys = registry.all().filter((d) => d.requiresStepUp).map((d) => d.key);
    const holder = await createStaff(t, { permissions: stepUpKeys });
    const holderCookie = await signInStaff(t, holder);
    await stepUpOld(holder.id);
    const owner = await createStaff(t, { owner: true });
    const ownerCookie = await signInStaff(t, owner);
    await stepUpOld(owner.id);
    // Task 6.2: a module whose flag is off (or not yet created in a fresh database) answers 404 before any permission
    // check, so every module is switched on here, whatever ran before this file, and put back afterwards.
    const moduleFlags = t.app.get(FlagRegistry).all().filter((f) => f.key.startsWith('module.')).map((f) => f.key);
    const before = await t.prisma.featureFlag.findMany({ where: { key: { in: moduleFlags } }, select: { key: true, enabled: true } });
    for (const key of moduleFlags) await t.prisma.featureFlag.upsert({ where: { key }, create: { key, enabled: true, description: '' }, update: { enabled: true } });
    try {
      for (const r of stepUpRoutes) {
        // A path id nobody holds: the owner's requests that get past step-up reach the handler and fail there (404 or
        // 422), changing nothing.
        const path = r.path.replace(':id', '00000000-0000-7000-8000-000000000000').replace(':key', 'some_role');
        const send = (cookie: string) => t.http()[r.method.toLowerCase() as 'post'](path).set(STATE_HEADERS).set('Cookie', cookie).send({});
        const res = await send(holderCookie);
        expect(res.status, `non-owner ${r.method} ${r.path}`).toBe(403);
        expect(res.body.code, `non-owner ${r.method} ${r.path}`).toBe('step_up_required');
        const own = await send(ownerCookie);
        if (critical(r)) expect([own.status, own.body.code], `owner ${r.method} ${r.path} (critical)`).toEqual([403, 'step_up_required']);
        else expect(own.body.code, `owner ${r.method} ${r.path} (not critical)`).not.toBe('step_up_required');
      }
    } finally {
      for (const f of before) await t.prisma.featureFlag.update({ where: { key: f.key }, data: { enabled: f.enabled } });
    }
  });

  // Task 21.5: some permissions need step-up only for some requests, which the route's mark cannot say, so the sweep above does
  // not see them. The manifest declares each one (stepUpWhen) and this has a case for each: one missing fails here.
  it('every_conditional_step_up_is_enforced: with an old TOTP check, each use the manifest describes is refused and the other uses are not', async () => {
    const path = () => `/sweep-${Math.random().toString(36).slice(2, 10)}`;
    type Send = (body: object) => { method: 'post' | 'patch' | 'delete'; path: string; body: object };
    const redirect = { from: await t.prisma.contentRedirect.create({ data: { fromPath: path(), toPath: 'https://elsewhere.example/' } }), inside: await t.prisma.contentRedirect.create({ data: { fromPath: path(), toPath: '/faq' } }) };
    const create: Send = (body) => ({ method: 'post', path: '/admin/content/redirects', body: { fromPath: path(), ...body } });
    const patch = (id: string): Send => (body) => ({ method: 'patch', path: `/admin/content/redirects/${id}`, body: { version: 0, ...body } });
    const remove = (id: string) => ({ method: 'delete' as const, path: `/admin/content/redirects/${id}`, body: {} });
    // Task 22.3: a page of each sort, with the image of each, and a change waiting on one of the legal ones.
    const image = () => t.prisma.mediaAsset.create({ data: { label: 'x', src: '/placeholders/x.svg', altText: 'x' } });
    const [onLegal, onOrdinary] = [await image(), await image()];
    const page = (kind: 'legal' | 'general', live: boolean, heroMediaId: string | null = null) =>
      t.prisma.contentPage.create({ data: { slug: path().slice(1), title: 'x', body: 'x', kind, heroMediaId, ...(live ? { status: 'published', publishedAt: new Date() } : {}) } });
    const pages = { legal: await page('legal', true, onLegal.id), legalDraft: await page('legal', false), waiting: await page('legal', true), ordinary: await page('general', true, onOrdinary.id), gone: await page('general', true) };
    await t.prisma.contentPendingChange.create({ data: { pageId: pages.waiting.id, changes: { title: 'y' }, base: { title: 'x' } } });
    const content = (method: 'post' | 'patch' | 'delete', to: string, body: object = {}) => ({ method, path: `/admin/content/${to}`, body: method === 'delete' ? body : { version: 0, ...body } });
    // `with`: what else the routes ask for, so that the code is the only thing missing.
    const cases: Record<string, { with?: string[]; refused: Array<ReturnType<Send>>; allowed: Array<ReturnType<Send>> }> = {
      'content.content.publish': {
        with: ['content.content.manage'],
        refused: [
          content('post', `pages/${pages.legalDraft.id}/status`, { status: 'published' }), content('post', `pages/${pages.legal.id}/status`, { status: 'draft' }), content('patch', `pages/${pages.legal.id}`, { title: 'y' }),
          content('delete', `pages/${pages.legal.id}`), content('post', `pages/${pages.waiting.id}/pending/publish`, { change: { id: pages.waiting.id, digest: '0'.repeat(64) } }), content('patch', `media/${onLegal.id}`, { altText: 'y' }), content('delete', `media/${onLegal.id}`),
        ],
        allowed: [
          content('patch', `pages/${pages.legalDraft.id}`, { title: 'y' }), content('patch', `pages/${pages.ordinary.id}`, { title: 'y' }), content('patch', `media/${onOrdinary.id}`, { altText: 'y' }),
          content('post', `pages/${pages.ordinary.id}/status`, { status: 'draft', version: 2 }), content('delete', `pages/${pages.gone.id}`),
        ],
      },
      'content.redirect.manage': {
        refused: [create({ toPath: 'https://elsewhere.example/' }), patch(redirect.inside.id)({ toPath: 'https://elsewhere.example/' }), patch(redirect.from.id)({ toPath: '/faq' }), patch(redirect.from.id)({ statusCode: 302 }), remove(redirect.from.id)],
        allowed: [create({ toPath: '/faq' }), patch(redirect.inside.id)({ toPath: '/about' }), remove(redirect.inside.id)],
      },
    };
    const declared = t.app.get(PermissionRegistry).all().filter((d) => d.stepUpWhen !== undefined);
    expect(declared.map((d) => d.key).sort()).toEqual(Object.keys(cases).sort());
    for (const d of declared) {
      const holder = await createStaff(t, { permissions: [d.key, ...(cases[d.key]!.with ?? [])] });
      const cookie = await signInStaff(t, holder);
      await stepUpOld(holder.id);
      const send = (r: ReturnType<Send>) => t.http()[r.method](r.path).set(STATE_HEADERS).set('Cookie', cookie).send(r.body);
      for (const r of cases[d.key]!.refused) {
        const res = await send(r);
        expect([res.status, res.body.code], `${d.key} ${r.method} ${JSON.stringify(r.body)}`).toEqual([403, 'step_up_required']);
      }
      for (const r of cases[d.key]!.allowed) expect((await send(r)).status, `${d.key} ${r.method} ${JSON.stringify(r.body)}`).toBeLessThan(300);
    }
  });

  it('critical permissions (alwaysFreshStepUp) are exactly the declared list', () => {
    const registry = t.app.get(PermissionRegistry);
    expect(registry.all().filter((d) => d.alwaysFreshStepUp).map((d) => d.key).sort()).toEqual([
      'access.role.manage',
      'access.user.manage',
      'integrations.apiKey.manage',
      'payments.method.manage',
      'payments.providerAccount.manage',
      'payments.providerAccount.manageCredentials',
      'payments.refund.confirmManual',
      'privacy.customer.erase',
    ]);
    for (const d of registry.all()) if (d.alwaysFreshStepUp) expect(d.requiresStepUp, d.key).toBe(true);
  });

  it('owner with a stale sign-in check: a non-critical step-up permission passes; a critical one asks, and after a fresh code is audited as before', async () => {
    const owner = await createStaff(t, { owner: true });
    let cookie = await signInStaff(t, owner);
    await stepUpOld(owner.id);
    // platform.setting.manageFinancial (checked in the service, M12) is a step-up permission but not a critical one.
    await t.prisma.setting.deleteMany({ where: { key: 'test.money' } });
    const money = await t.http().put('/admin/settings/test.money').set(STATE_HEADERS).set('Cookie', cookie).send({ value: 'AUD', version: 0 });
    expect(money.status).toBe(200);
    // A role change is critical (access.role.manage): still asks, even for the owner.
    const createRole = () => t.http().post('/admin/roles').set(STATE_HEADERS).set('Cookie', cookie).send({ key: `r${Date.now().toString(36)}`, name: 'Guides' });
    expect((await createRole()).body.code).toBe('step_up_required');
    const up = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, owner) });
    expect(up.status).toBe(200);
    cookie = `mt_staff_session=${cookieFrom(up, 'mt_staff_session')}`;
    expect((await createRole()).status).toBe(201);
    // Confirmed with a fresh code: audited as before, with no session_mfa mark.
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { actorId: owner.id, action: { startsWith: 'access.role.' } }, orderBy: { occurredAt: 'desc' } });
    expect((log.changes as { _context?: { stepUp?: string } })._context?.stepUp).toBeUndefined();
  });

  it('the owner exemption rests on how the session signed in: a recovery-code sign-in gets none, even after a TOTP step-up', async () => {
    const s = await createStaff(t, { owner: true });
    let cookie = await signInStaffWithRecoveryCode(t, s);
    const put = (version: number) => t.http().put('/admin/settings/test.money').set(STATE_HEADERS).set('Cookie', cookie).send({ value: 'AUD', version });
    await t.prisma.setting.deleteMany({ where: { key: 'test.money' } });
    const row = await t.prisma.session.findFirstOrThrow({ where: { userId: s.id, revokedAt: null }, select: { mfaVerifiedAt: true, signInTotpAt: true } });
    expect(row).toEqual({ mfaVerifiedAt: null, signInTotpAt: null });
    expect((await put(0)).body.code).toBe('step_up_required');
    // A TOTP step-up: a fresh code for 5 minutes, and nothing more.
    const up = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, s) });
    expect(up.status).toBe(200);
    cookie = `mt_staff_session=${cookieFrom(up, 'mt_staff_session')}`;
    expect((await put(0)).status).toBe(200);
    const after = await t.prisma.session.findFirstOrThrow({ where: { userId: s.id, revokedAt: null }, select: { mfaVerifiedAt: true, signInTotpAt: true } });
    expect(after.mfaVerifiedAt).not.toBeNull();
    expect(after.signInTotpAt).toBeNull(); // a step-up never sets it
    // Six minutes later the same owner session is asked again on a non-critical action.
    await stepUpOld(s.id);
    expect((await put(1)).body.code).toBe('step_up_required');
    const view = await t.http().get('/auth/staff/session').set('Cookie', cookie);
    expect(view.body).toMatchObject({ isOwner: true, stepUpBySession: false });
    expect(view.body.freshCodeRequired).toContain(PERMISSIONS.settingManageFinancial);
  });

  it('signInTotpAt cannot be changed once the session exists (trigger), not even by the app role', async () => {
    const s = await createStaff(t, { owner: true });
    await signInStaff(t, s);
    const where = { userId: s.id, revokedAt: null };
    await expect(t.prisma.session.updateMany({ where, data: { signInTotpAt: new Date() } })).rejects.toThrow(/signInTotpAt cannot be changed/);
    await expect(t.prisma.session.updateMany({ where, data: { signInTotpAt: null } })).rejects.toThrow(/signInTotpAt cannot be changed/);
  });

  it('signInTotpAt cannot be set later on a session that was created without it (null to a value), by the trigger', async () => {
    const s = await createStaff(t, { owner: true });
    await signInStaffWithRecoveryCode(t, s);
    const where = { userId: s.id, revokedAt: null };
    expect((await t.prisma.session.findFirstOrThrow({ where, select: { signInTotpAt: true } })).signInTotpAt).toBeNull();
    // Without this, a recovery-code session could be upgraded to the owner exemption after the fact.
    await expect(t.prisma.session.updateMany({ where, data: { signInTotpAt: new Date() } })).rejects.toThrow(/signInTotpAt cannot be changed/);
    expect((await t.prisma.session.findFirstOrThrow({ where, select: { signInTotpAt: true } })).signInTotpAt).toBeNull();
    // Other columns of the same row still change as usual (the trigger guards one column).
    await expect(stepUpOld(s.id)).resolves.toMatchObject({ count: 1 });
  });

  it('a customer session cannot carry signInTotpAt (CHECK sessions_sign_in_totp_staff_check)', async () => {
    const c = await signInCustomer(t);
    const data = { userId: c.userId, kind: 'customer' as const, tokenHash: tokenHash(newToken()), lastSeenAt: new Date(), expiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 3600_000) };
    await expect(t.prisma.session.create({ data: { ...data, signInTotpAt: new Date() } })).rejects.toThrow(/sessions_sign_in_totp_staff_check/);
    // The same row without it is fine, so the CHECK is what refused it.
    await expect(t.prisma.session.create({ data })).resolves.toMatchObject({ kind: 'customer', signInTotpAt: null });
  });

  it('a session from before signInTotpAt existed (null) gets no exemption', async () => {
    const s = await createStaff(t, { owner: true });
    await t.prisma.setting.deleteMany({ where: { key: 'test.money' } });
    // As a row created before migration 0048: a TOTP check at sign-in an hour ago, and no signInTotpAt.
    const token = newToken();
    const now = Date.now();
    await t.prisma.session.create({
      data: {
        userId: s.id, kind: 'staff', tokenHash: tokenHash(token), createdAt: new Date(now - 3600_000), lastSeenAt: new Date(now), expiresAt: new Date(now + 3600_000),
        idleExpiresAt: new Date(now + 3600_000), mfaVerifiedAt: new Date(now - 3600_000),
      },
    });
    const res = await t.http().put('/admin/settings/test.money').set(STATE_HEADERS).set('Cookie', `mt_staff_session=${token}`).send({ value: 'AUD', version: 0 });
    expect(res.body.code).toBe('step_up_required');
  });

  it('the owner exemption needs the owner role now: none once the role is gone', async () => {
    const s = await createStaff(t, { owner: true, permissions: [PERMISSIONS.settingManage, PERMISSIONS.settingManageFinancial] });
    const cookie = await signInStaff(t, s);
    const put = (version: number) => t.http().put('/admin/settings/test.money').set(STATE_HEADERS).set('Cookie', cookie).send({ value: 'AUD', version });
    await t.prisma.setting.deleteMany({ where: { key: 'test.money' } });
    await stepUpOld(s.id);
    expect((await put(0)).status).toBe(200);
    // The owner role is taken away mid-session: the same session is asked at once.
    await t.prisma.userRole.deleteMany({ where: { userId: s.id, role: { key: OWNER_ROLE } } });
    expect((await put(1)).body.code).toBe('step_up_required');
    const view = await t.http().get('/auth/staff/session').set('Cookie', cookie);
    expect(view.body).toMatchObject({ isOwner: false, stepUpBySession: false, freshCodeRequired: [PERMISSIONS.settingManageFinancial] });
  });

  it('the staff session names the modules that are switched on, so the menu can hide the others (task 19.1)', async () => {
    const s = await createStaff(t, { permissions: [] });
    const cookie = await signInStaff(t, s);
    const read = async () => (await t.http().get('/auth/staff/session').set('Cookie', cookie)).body.enabledModules as string[];
    await t.prisma.featureFlag.upsert({ where: { key: 'module.keydates' }, create: { key: 'module.keydates', enabled: true, description: 'test' }, update: { enabled: true } });
    await t.prisma.featureFlag.upsert({ where: { key: 'module.reports' }, create: { key: 'module.reports', enabled: true, description: 'test' }, update: { enabled: true } });
    expect(await read()).toEqual(expect.arrayContaining(['keydates', 'reports']));
    await t.prisma.featureFlag.update({ where: { key: 'module.reports' }, data: { enabled: false } });
    const after = await read();
    expect(after).toContain('keydates');
    expect(after).not.toContain('reports');
    // Only module flags: a platform flag never appears, and nothing else about the flags leaks.
    expect(after.every((m) => !m.includes('.'))).toBe(true);
    await t.prisma.featureFlag.update({ where: { key: 'module.reports' }, data: { enabled: true } });
  });

  it('a financial setting changed on the strength of the sign-in check is audited with _context.stepUp: session_mfa; with a fresh code, unmarked', async () => {
    const owner = await createStaff(t, { owner: true });
    let cookie = await signInStaff(t, owner);
    await t.prisma.setting.deleteMany({ where: { key: 'test.money' } });
    await stepUpOld(owner.id);
    const put = (version: number) => t.http().put('/admin/settings/test.money').set(STATE_HEADERS).set('Cookie', cookie).send({ value: 'AUD', version });
    expect((await put(0)).status).toBe(200);
    const lastLog = () => t.prisma.auditLog.findFirstOrThrow({ where: { actorId: owner.id, action: 'platform.setting.updated' }, orderBy: { occurredAt: 'desc' } });
    expect(((await lastLog()).changes as { _context?: { stepUp?: string } })._context?.stepUp).toBe('session_mfa');
    const up = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, owner) });
    cookie = `mt_staff_session=${cookieFrom(up, 'mt_staff_session')}`;
    expect((await put(1)).status).toBe(200);
    expect(((await lastLog()).changes as { _context?: { stepUp?: string } })._context?.stepUp).toBeUndefined();
  });

  it('GET /auth/staff/session tells an owner which permissions still need a fresh code', async () => {
    const owner = await createStaff(t, { owner: true });
    const cookie = await signInStaff(t, owner);
    expect((await t.http().get('/auth/staff/session').set('Cookie', cookie)).body).toMatchObject({ stepUpBySession: true, freshCodeRequired: [] });
    await stepUpOld(owner.id);
    const stale = (await t.http().get('/auth/staff/session').set('Cookie', cookie)).body;
    expect(stale.stepUpBySession).toBe(true);
    expect(stale.stepUpValidUntil).toBeNull();
    expect(stale.freshCodeRequired).toEqual(t.app.get(PermissionRegistry).all().filter((d) => d.alwaysFreshStepUp).map((d) => d.key).sort());
  });

  it('step_up_without_recent_totp_403, then allowed after stepping up', async () => {
    const owner = await createStaff(t, { owner: true });
    let cookie = await signInStaff(t, owner);
    const create = () => t.http().post('/admin/roles').set(STATE_HEADERS).set('Cookie', cookie).send({ key: `r${Date.now().toString(36)}`, name: 'Guides' });
    await stepUpOld(owner.id);
    expect((await create()).body.code).toBe('step_up_required');
    const up = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, owner) });
    expect(up.status).toBe(200);
    // Task 8.5: stepping up renews the session token; the old cookie no longer works (test/security/auth-hardening.test.ts).
    expect((await create()).status).toBe(401);
    cookie = `mt_staff_session=${cookieFrom(up, 'mt_staff_session')}`;
    expect((await create()).status).toBe(201);
  });

  it('non_empty_role_scope_rejected_and_denies', async () => {
    const declared = new Set([PERMISSIONS.flagRead, PERMISSIONS.flagManage]);
    expect(computeEffective([{ scope: { editionIds: ['x'] }, role: { key: 'guide', permissions: [{ permissionKey: PERMISSIONS.flagRead }] } }], declared).keys.size).toBe(0);
    expect(computeEffective([{ scope: { editionIds: ['x'] }, role: { key: OWNER_ROLE, permissions: [] } }], declared).isOwner).toBe(false);
    expect(computeEffective([{ scope: null, role: { key: 'guide', permissions: [{ permissionKey: PERMISSIONS.flagRead }, { permissionKey: 'not.declared.anywhere' }] } }], declared).keys).toEqual(new Set([PERMISSIONS.flagRead]));
    const owner = await createStaff(t, { owner: true });
    const target = await createStaff(t);
    const res = await t.http().patch(`/admin/staff/${target.id}/roles`).set(STATE_HEADERS).set('Cookie', await signInStaff(t, owner)).send({ roleKeys: [], scope: { editionIds: [] } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('role_scope_not_supported');
  });
});

describe('HTTP protections', () => {
  it('state_change_without_origin_or_header_rejected', async () => {
    const body = { email: uniqueEmail(), password: 'whatever-password' };
    for (const headers of [{}, { Origin: 'http://localhost:3000' }, { 'X-MT-CSRF': '1' }, { Origin: 'https://evil.example', 'X-MT-CSRF': '1' }]) {
      const res = await t.http().post('/auth/staff/sign-in').set(headers).send(body);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(res.body.code).toBe('csrf_rejected');
    }
    expect((await t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).send(body)).status).toBe(401);
  });

  it('forwarded_for_ignored_without_trust_proxy (rate limit and stored IP prefix)', async () => {
    const limited = await makeApp({ AUTH_RATE_LIMIT_PER_MINUTE: '3' });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await limited.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', `203.0.113.${i}`).send({ email: uniqueEmail(), password: 'whatever-password' });
        statuses.push(r.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
    } finally {
      await limited.close();
    }
    // The stored prefix comes from the socket address, not from the header.
    const s = await createStaff(t);
    const step1 = await t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', '203.0.113.9').send({ email: s.email, password: s.password });
    const mfa = /mt_staff_mfa=([^;]+)/.exec(String(step1.headers['set-cookie']))![1];
    await t.http().post('/auth/staff/sign-in/second-factor').set(STATE_HEADERS).set('X-Forwarded-For', '203.0.113.9').set('Cookie', `mt_staff_mfa=${mfa}`).send({ code: await freshCode(t, s) });
    const session = await t.prisma.session.findFirstOrThrow({ where: { userId: s.id } });
    expect(session.ipPrefix).toBe('127.0.0.0/24');
  });

  it('errors never echo request values', async () => {
    const res = await t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).send({ email: 'not-an-email<script>', password: 'x' });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).not.toContain('script');
    expect(res.body).toEqual({ code: 'validation_failed', message: 'Some fields are not valid', fields: ['email'] });
  });
});
