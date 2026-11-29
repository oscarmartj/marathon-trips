import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deviceOf } from '../../src/platform/auth/device';
import { SESSION_LIST_LIMIT } from '../../src/platform/auth/session-list.service';
import { STATE_HEADERS, TestApp, cookieFrom, createStaff, freshCode, makeApp, signInCustomer, signInStaff } from '../support/auth';
import { anotherSession, emailStepUp, sessionIdOf } from '../support/two-factor';

// Task 10.3 (S-13, plan 5.4): session lists and signing the other sessions out.

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(async () => t.close());

const post = (path: string, cookie: string) => t.http().post(path).set(STATE_HEADERS).set('Cookie', cookie).send({});
const list = (path: string, cookie: string) => t.http().get(path).set('Cookie', cookie);

describe('device labels (D11)', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0', 'edge', 'windows'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'safari', 'ios'],
    ['Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36', 'samsung', 'android'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:132.0) Gecko/20100101 Firefox/132.0', 'firefox', 'macos'],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'chrome', 'linux'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'chrome', 'chromeos'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 OPR/115.0', 'opera', 'windows'],
    ['curl/8.5', 'other', 'other'],
    [null, 'other', 'other'],
  ])('%s', (ua, browser, os) => {
    expect(deviceOf(ua)).toEqual({ browser, os });
  });
});

describe('customer sessions', () => {
  it('F21: lists only live sessions of this customer, marks the current one, and shows no IP or user agent', async () => {
    const c = await signInCustomer(t);
    const other = await anotherSession(t, c.email);
    const gone = await anotherSession(t, c.email);
    await t.prisma.session.update({ where: { id: gone.sessionId }, data: { revokedAt: new Date() } });
    const idle = await anotherSession(t, c.email);
    await t.prisma.session.update({ where: { id: idle.sessionId }, data: { idleExpiresAt: new Date(Date.now() - 1000) } });
    const stranger = await signInCustomer(t);
    const res = await list('/account/sessions', c.cookie);
    expect(res.status).toBe(200);
    const ids = (res.body.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids.sort()).toEqual([await sessionIdOf(t, c.cookie), other.sessionId].sort());
    expect(res.body.total).toBe(2);
    expect(ids).not.toContain(await sessionIdOf(t, stranger.cookie));
    expect(res.body.items.filter((i: { current: boolean }) => i.current)).toHaveLength(1);
    for (const i of res.body.items) expect(Object.keys(i).sort()).toEqual(['browser', 'createdAt', 'current', 'id', 'lastSeenAt', 'os']);
    expect(JSON.stringify(res.body)).not.toMatch(/superagent|\/24|::\/48/);
  });

  it('F21: at most 50 are listed, with the total', async () => {
    const c = await signInCustomer(t);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    const now = Date.now();
    await t.prisma.session.createMany({
      data: Array.from({ length: SESSION_LIST_LIMIT + 5 }, (_, i) => ({
        userId: user.id, kind: 'customer' as const, tokenHash: `test-${user.id}-${i}`, expiresAt: new Date(now + 86_400_000), idleExpiresAt: new Date(now + 86_400_000), lastSeenAt: new Date(now - i * 1000),
      })),
    });
    const res = await list('/account/sessions', c.cookie);
    expect(res.body.items).toHaveLength(SESSION_LIST_LIMIT);
    expect(res.body.total).toBe(SESSION_LIST_LIMIT + 6);
  });

  it('F19: signing out the others or one needs a step-up; then the current session stays', async () => {
    const c = await signInCustomer(t);
    const a = await anotherSession(t, c.email);
    const b = await anotherSession(t, c.email);
    expect((await post('/account/sessions/revoke-others', c.cookie)).body.code).toBe('step_up_required');
    expect((await post(`/account/sessions/${a.sessionId}/revoke`, c.cookie)).body.code).toBe('step_up_required');
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const one = await post(`/account/sessions/${a.sessionId}/revoke`, cookie);
    expect(one.body).toEqual({ revoked: true });
    expect((await list('/account/sessions', a.cookie)).status).toBe(401);
    expect((await post(`/account/sessions/${a.sessionId}/revoke`, cookie)).body).toEqual({ revoked: false });
    const all = await post('/account/sessions/revoke-others', cookie);
    expect(all.body).toEqual({ revoked: 1 });
    expect((await list('/account/sessions', b.cookie)).status).toBe(401);
    expect((await list('/account/sessions', cookie)).status).toBe(200);
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: c.userId, action: 'auth.customer.otherSessionsRevoked' } });
    expect((log.changes as { _context?: unknown })._context).toEqual({ count: 1 });
  });

  it('F18: the current session cannot be ended through the per-session route', async () => {
    const c = await signInCustomer(t);
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const id = await sessionIdOf(t, cookie);
    const r = await post(`/account/sessions/${id}/revoke`, cookie);
    expect([r.status, r.body.code]).toEqual([422, 'current_session']);
  });

  it('F17: another customer\'s session looks missing; a staff cookie does not reach customer routes', async () => {
    const owner = await signInCustomer(t);
    const target = await anotherSession(t, owner.email);
    const other = await signInCustomer(t);
    const cookie = await emailStepUp(t, other.cookie, other.email);
    expect((await post(`/account/sessions/${target.sessionId}/revoke`, cookie)).status).toBe(404);
    expect((await post('/account/sessions/not-a-uuid/revoke', cookie)).status).toBe(404);
    const staff = await signInStaff(t, await createStaff(t));
    expect((await list('/account/sessions', staff)).status).toBe(401);
    expect((await list('/auth/staff/sessions', owner.cookie)).status).toBe(401);
  });

  it('F19 (change 5): a sign-out of the others in flight from a session the owner has just ended revokes nothing', async () => {
    const c = await signInCustomer(t);
    const attacker = await anotherSession(t, c.email);
    const attackerCookie = await emailStepUp(t, attacker.cookie, c.email);
    const ownerCookie = await emailStepUp(t, c.cookie, c.email);
    const ownerId = await sessionIdOf(t, ownerCookie);
    let inFlight: Promise<{ status: number }> | null = null;
    // Barrier: hold the user's lock, start the attacker's request, and end the attacker's session meanwhile (as the
    // owner's own sign-out of the others would, under the same lock).
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${c.userId}::uuid FOR UPDATE`;
      inFlight = post('/account/sessions/revoke-others', attackerCookie).then((r) => r);
      await new Promise((r) => setTimeout(r, 300));
      await tx.session.update({ where: { id: attacker.sessionId }, data: { revokedAt: new Date(), revokeReason: 'revoked_by_user' } });
    });
    expect((await inFlight!).status).toBe(401);
    expect((await t.prisma.session.findUniqueOrThrow({ where: { id: ownerId } })).revokedAt).toBeNull();
  });
});

describe('staff sessions', () => {
  it('F20: a staff member lists their sessions and signs the others out after a fresh step-up', async () => {
    const s = await createStaff(t);
    const first = await signInStaff(t, s);
    const second = await signInStaff(t, s);
    const res = await list('/auth/staff/sessions', second);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    // The sign-in TOTP counts as a step-up for staff for 5 minutes; an older one does not.
    await t.prisma.session.updateMany({ where: { userId: s.id }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
    expect((await post('/auth/staff/sessions/revoke-others', second)).body.code).toBe('step_up_required');
    const step = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', second).send({ code: await freshCode(t, s) });
    expect(step.status).toBe(200);
    const fresh = `mt_staff_session=${cookieFrom(step, 'mt_staff_session')}`;
    const r = await post('/auth/staff/sessions/revoke-others', fresh);
    expect(r.body).toEqual({ revoked: 1 });
    expect((await list('/auth/staff/sessions', first)).status).toBe(401);
    expect((await list('/auth/staff/sessions', fresh)).status).toBe(200);
  });
});
