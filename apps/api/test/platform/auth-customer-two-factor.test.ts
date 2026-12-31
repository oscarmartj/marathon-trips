import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client';
import { CustomerTwoFactorService, RESET_WAIT_MS } from '../../src/platform/auth/customer-two-factor.service';
import { AuthMaintenanceService } from '../../src/platform/auth/auth-maintenance.service';
import { totpAad } from '../../src/platform/auth/second-factor';
import { totpCode } from '../../src/platform/auth/totp';
import { STATE_HEADERS, TestApp, cookieFrom, createStaff, makeApp, requestMagicToken, signInCustomer, signInStaff, uniqueEmail } from '../support/auth';
import {
  anotherSession, customerCookie, emailCode, emailStepUp, enableTwoFactor, freshTotp, sessionIdOf, setTwoFactorFlag, signInWithSecondFactor, stepUp, totpStepUp,
} from '../support/two-factor';

// Task 10.3 (plan docs/plans/10.3-sessions-and-customer-2fa.md, section 11). Failure cases are F1..F35.

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
  await setTwoFactorFlag(t, true);
});
afterAll(async () => t.close());

const post = (path: string, cookie: string, body?: object) => t.http().post(path).set(STATE_HEADERS).set('Cookie', cookie).send(body ?? {});
const security = (cookie: string) => t.http().get('/account/security').set('Cookie', cookie);
/** Lets a test ask for more emailed codes than the 15-minute cap allows. */
const resetCodeCap = (email: string) => t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = now() - interval '1 hour' WHERE "to" = ${email}`;
const ctxOf = (log: { changes: unknown }) => (log.changes as { _context?: Record<string, unknown> })._context;
const sessionRow = (cookie: string) => sessionIdOf(t, cookie).then((id) => t.prisma.session.findUniqueOrThrow({ where: { id } }));

/** A signed-in customer with the email step-up done and a secret waiting to be confirmed. */
async function pendingSetup() {
  const c = await signInCustomer(t);
  const cookie = await emailStepUp(t, c.cookie, c.email);
  const setup = await post('/account/security/two-factor/setup', cookie);
  expect(setup.status).toBe(200);
  return { ...c, cookie, secret: setup.body.secret as string };
}

async function factorOf(userId: string) {
  const u = await t.prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return {
    enabled: u.totpEnabledAt !== null,
    secret: u.totpSecretCiphertext && t.box.decrypt(u.totpSecretCiphertext, u.totpKeyVersion!, totpAad(userId)),
    recoveryCodes: await t.prisma.recoveryCode.count({ where: { userId } }),
  };
}

type Reply = { status: number; body: Record<string, unknown>; headers: Record<string, unknown> };

/** Takes a lock, starts `first` and waits until it is stuck behind it, then the same for `second`, then lets both go. */
async function inOrder(lock: (tx: Prisma.TransactionClient) => PromiseLike<unknown>, first: () => PromiseLike<Reply>, second: () => PromiseLike<Reply>): Promise<[Reply, Reply]> {
  const racing: Array<Promise<Reply>> = [];
  await t.prisma.$transaction(async (tx) => {
    const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    await lock(tx);
    for (const start of [first, second]) {
      racing.push(Promise.resolve(start().then((r) => r)));
      await vi.waitFor(async () => {
        const [row] = await t.prisma.$queryRaw<Array<{ n: number }>>`
          WITH RECURSIVE stuck AS (
            SELECT pid FROM pg_stat_activity WHERE ${holder!.pid}::int = ANY(pg_blocking_pids(pid))
            UNION SELECT a.pid FROM pg_stat_activity a JOIN stuck s ON s.pid = ANY(pg_blocking_pids(a.pid))
          ) SELECT count(*)::int AS n FROM stuck`;
        expect(row!.n).toBe(racing.length);
      }, { timeout: 4000, interval: 20 });
    }
  }, { timeout: 15_000 });
  return Promise.all(racing) as Promise<[Reply, Reply]>;
}

async function customerWithTwoFactor() {
  const c = await signInCustomer(t);
  const on = await enableTwoFactor(t, c);
  return { ...c, ...on };
}

describe('turning two-step verification on', () => {
  it('F1: setup needs a full step-up done in this session in the last 10 minutes', async () => {
    const c = await signInCustomer(t);
    expect((await post('/account/security/two-factor/setup', c.cookie)).body.code).toBe('step_up_required');
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const s = await sessionRow(cookie);
    await t.prisma.session.update({ where: { id: s.id }, data: { emailStepUpAt: new Date(Date.now() - 11 * 60_000) } });
    expect((await post('/account/security/two-factor/setup', cookie)).body.code).toBe('step_up_required');
    await t.prisma.session.update({ where: { id: s.id }, data: { emailStepUpAt: new Date(Date.now() - 9 * 60_000) } });
    expect((await post('/account/security/two-factor/setup', cookie)).status).toBe(200);
  });

  it('F2: setup is off with the flag off', async () => {
    const c = await signInCustomer(t);
    const cookie = await emailStepUp(t, c.cookie, c.email);
    await setTwoFactorFlag(t, false);
    try {
      expect((await post('/account/security/two-factor/setup', cookie)).status).toBe(404);
      expect((await security(cookie)).body.twoFactor.available).toBe(false);
    } finally {
      await setTwoFactorFlag(t, true);
    }
  });

  // Task 24.15: a confirm and another setup overlap. Each forced order holds a database lock until both requests wait.
  it('F2: a setup that writes first replaces the pending secret, and the waiting confirm is refused', async () => {
    const c = await pendingSetup();
    const [second, confirm] = await inOrder(
      (tx) => tx.$queryRaw`SELECT id FROM users WHERE id = ${c.userId}::uuid FOR UPDATE`,
      () => post('/account/security/two-factor/setup', c.cookie),
      () => post('/account/security/two-factor/confirm', c.cookie, { code: totpCode(c.secret) }),
    );
    expect(second.status).toBe(200);
    expect([confirm.status, confirm.body.code]).toEqual([422, 'invalid_code']);
    const secret = second.body.secret as string;
    expect(await factorOf(c.userId)).toEqual({ enabled: false, secret, recoveryCodes: 0 });
    const ok = await post('/account/security/two-factor/confirm', c.cookie, { code: totpCode(secret) });
    expect(ok.status).toBe(200);
    expect(await factorOf(c.userId)).toEqual({ enabled: true, secret, recoveryCodes: 10 });
  });

  it('F2: a setup that passed its step-up check before the confirm committed answers 409 and replaces nothing', async () => {
    const c = await pendingSetup();
    // The confirm stops at the recovery codes, holding the user's row with the factor not yet committed.
    const [confirm, second] = await inOrder(
      (tx) => tx.$executeRaw`LOCK TABLE recovery_codes IN EXCLUSIVE MODE`,
      () => post('/account/security/two-factor/confirm', c.cookie, { code: totpCode(c.secret) }),
      () => post('/account/security/two-factor/setup', c.cookie),
    );
    expect(confirm.status).toBe(200);
    expect([second.status, second.body.code]).toEqual([409, 'two_factor_already_enabled']);
    expect(await factorOf(c.userId)).toEqual({ enabled: true, secret: c.secret, recoveryCodes: 10 });
  });

  it('F2: a setup after the confirm needs the second factor in this session, and only then answers 409', async () => {
    const c = await pendingSetup();
    const confirm = await post('/account/security/two-factor/confirm', c.cookie, { code: totpCode(c.secret) });
    expect(confirm.status).toBe(200);
    let cookie = customerCookie(confirm)!;
    const stale = await post('/account/security/two-factor/setup', c.cookie);
    expect([stale.status, stale.body.code]).toEqual([401, 'unauthenticated']);
    // Turning it on is not a step-up with the second factor (only /auth/customer/step-up is).
    expect((await sessionRow(cookie)).mfaVerifiedAt).toBeNull();
    const early = await post('/account/security/two-factor/setup', cookie);
    expect([early.status, early.body.code]).toEqual([403, 'step_up_required']);
    cookie = await totpStepUp(t, cookie, c.userId, c.secret);
    const late = await post('/account/security/two-factor/setup', cookie);
    expect([late.status, late.body.code]).toEqual([409, 'two_factor_already_enabled']);
    expect(await factorOf(c.userId)).toEqual({ enabled: true, secret: c.secret, recoveryCodes: 10 });
  });

  it('F2: whichever of a confirm and a setup wins, one secret is left and an active one is never replaced', async () => {
    const c = await pendingSetup();
    const [confirm, second] = await Promise.all([
      post('/account/security/two-factor/confirm', c.cookie, { code: totpCode(c.secret) }),
      post('/account/security/two-factor/setup', c.cookie),
    ]);
    if (confirm.status === 200) {
      // The setup was refused: by the update itself, by the step-up check, or because the cookie was already replaced.
      expect(['409 two_factor_already_enabled', '403 step_up_required', '401 unauthenticated']).toContain(`${second.status} ${second.body.code}`);
      expect(await factorOf(c.userId)).toEqual({ enabled: true, secret: c.secret, recoveryCodes: 10 });
    } else {
      expect([confirm.status, confirm.body.code]).toEqual([422, 'invalid_code']);
      expect(second.status).toBe(200);
      expect(await factorOf(c.userId)).toEqual({ enabled: false, secret: second.body.secret, recoveryCodes: 0 });
    }
  });

  it('F3, F35: a wrong code changes nothing and costs an attempt; a right one gives the attempt back', async () => {
    const c = await signInCustomer(t);
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const setup = await post('/account/security/two-factor/setup', cookie);
    const wrong = totpCode(setup.body.secret, Date.now() - 10 * 60_000);
    const bad = await post('/account/security/two-factor/confirm', cookie, { code: wrong });
    expect([bad.status, bad.body.code]).toEqual([422, 'invalid_code']);
    const after = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect([after.totpEnabledAt, after.failedLoginCount]).toEqual([null, 1]);
    expect(await t.prisma.recoveryCode.count({ where: { userId: c.userId } })).toBe(0);
    const ok = await post('/account/security/two-factor/confirm', cookie, { code: totpCode(setup.body.secret) });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).failedLoginCount).toBe(1); // F35: the right code costs nothing
    // A secret replaced in another tab: the old one's code no longer confirms.
    const d = await signInCustomer(t);
    const dc = await emailStepUp(t, d.cookie, d.email);
    const first = await post('/account/security/two-factor/setup', dc);
    await post('/account/security/two-factor/setup', dc);
    expect((await post('/account/security/two-factor/confirm', dc, { code: totpCode(first.body.secret) })).status).toBe(422);
  });

  it('turning it on signs the other sessions out, rotates this one, emails a notice and audits without values', async () => {
    const c = await signInCustomer(t);
    const other = await anotherSession(t, c.email);
    const on = await enableTwoFactor(t, c);
    expect((await t.http().get('/account/sessions').set('Cookie', other.cookie)).status).toBe(401);
    expect((await t.http().get('/account/sessions').set('Cookie', c.cookie)).status).toBe(401); // F30: the cookie before the step-up
    expect((await security(on.cookie)).body.twoFactor).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_two_factor_enabled' } })).toBe(1);
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: c.userId, action: 'auth.customer.twoFactorEnabled' } });
    expect(ctxOf(log)).toEqual({ otherSessionsRevoked: 1 });
  });

  it('F26: the secret is only in the setup answer and the codes only in the confirm answer', async () => {
    const c = await customerWithTwoFactor();
    const view = JSON.stringify((await security(c.cookie)).body);
    expect(view).not.toContain(c.secret);
    for (const code of c.recoveryCodes) expect(view).not.toContain(code);
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect(u.totpSecretCiphertext).not.toContain(c.secret);
  });
});

describe('signing in with two-step verification', () => {
  it('F22: without it, the magic link answers exactly as before', async () => {
    const email = uniqueEmail('customer');
    const token = await requestMagicToken(t, email);
    const res = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
    expect(res.body).toEqual({ signedIn: true });
    expect(cookieFrom(res, 'mt_customer_session')).toBeTruthy();
    expect(cookieFrom(res, 'mt_customer_mfa')).toBeUndefined();
  });

  it('F22: asking for a link answers the same for an account with it, an account without it and no account', async () => {
    const withIt = await customerWithTwoFactor();
    const plain = await signInCustomer(t);
    const nobody = uniqueEmail('customer');
    const ask = (email: string) => t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).send({ email });
    await t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = now() - interval '1 hour' WHERE "to" IN (${withIt.email}, ${plain.email})`;
    const answers = [await ask(withIt.email), await ask(plain.email), await ask(nobody)];
    const shape = (r: { status: number; body: unknown; headers: Record<string, unknown> }) =>
      [r.status, JSON.stringify(r.body), Object.keys(r.headers).filter((h) => !['x-request-id', 'date', 'etag'].includes(h)).sort().join(',')];
    expect(shape(answers[0]!)).toEqual(shape(answers[2]!));
    expect(shape(answers[1]!)).toEqual(shape(answers[2]!));
    for (const email of [withIt.email, plain.email, nobody]) expect(await t.prisma.outboundEmail.count({ where: { to: email, templateKey: 'auth.magic_link', status: 'queued' } })).toBe(1);
  });

  it('F8: with it, the link gives only the second-step cookie, which opens nothing', async () => {
    const c = await customerWithTwoFactor();
    const token = await requestMagicToken(t, c.email);
    const res = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
    expect(res.body).toEqual({ next: 'second_factor' });
    expect(cookieFrom(res, 'mt_customer_session')).toBeUndefined();
    const mfa = cookieFrom(res, 'mt_customer_mfa')!;
    expect(String(res.headers['set-cookie'])).toMatch(/mt_customer_mfa=[^;]+;.*SameSite=Strict/i);
    for (const path of ['/account/sessions', '/account/security', '/auth/customer/session']) {
      expect((await t.http().get(path).set('Cookie', `mt_customer_mfa=${mfa}; mt_customer_session=${mfa}`)).status).toBe(401);
    }
  });

  it('signs in with a TOTP code; the session has no step-up (D5) and no recovery-code notice is sent', async () => {
    const c = await customerWithTwoFactor();
    const r = await signInWithSecondFactor(t, c.email, { code: await freshTotp(t, c.userId, c.secret) });
    expect(r.second.status).toBe(200);
    const s = await sessionRow(r.cookie!);
    expect([s.mfaVerifiedAt, s.emailStepUpAt]).toEqual([null, null]);
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_recovery_code_used' } })).toBe(0);
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: c.userId, action: 'auth.customer.signedIn' }, orderBy: { occurredAt: 'desc' } });
    expect(ctxOf(log)).toEqual({ method: 'magic_link_totp' });
  });

  it('F9: five wrong codes end the step; the account delay applies', async () => {
    const c = await customerWithTwoFactor();
    const token = await requestMagicToken(t, c.email);
    const first = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
    const mfa = `mt_customer_mfa=${cookieFrom(first, 'mt_customer_mfa')}`;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
      codes.push((await post('/auth/customer/sign-in/second-factor', mfa, { code: '000000' })).status);
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 401]);
    await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
    expect((await post('/auth/customer/sign-in/second-factor', mfa, { code: await freshTotp(t, c.userId, c.secret) })).body.code).toBe('mfa_expired');
    await t.prisma.user.update({ where: { id: c.userId }, data: { failedLoginCount: 5, lastFailedLoginAt: new Date(), nextLoginAllowedAt: new Date(Date.now() + 60_000) } });
    const again = await signInWithSecondFactor(t, c.email, { code: '000000' });
    expect(again.second.status).toBe(429);
  });

  it('F10: one TOTP code is accepted once, across sign-in and step-up', async () => {
    const c = await customerWithTwoFactor();
    const code = await freshTotp(t, c.userId, c.secret);
    const r = await signInWithSecondFactor(t, c.email, { code });
    expect(r.second.status).toBe(200);
    const { res } = await stepUp(t, r.cookie!, { code });
    expect(res.status).toBe(401);
  });

  it('F11, F12: a recovery code works once even in parallel, emails a notice and is audited as such', async () => {
    const c = await customerWithTwoFactor();
    const a = await requestMagicToken(t, c.email);
    const b = await requestMagicToken(t, c.email);
    const steps = await Promise.all([a, b].map(async (token) => {
      const first = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
      return `mt_customer_mfa=${cookieFrom(first, 'mt_customer_mfa')}`;
    }));
    const results = await Promise.all(steps.map((m) => post('/auth/customer/sign-in/second-factor', m, { recoveryCode: c.recoveryCodes[0]!.toLowerCase() })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await t.prisma.recoveryCode.count({ where: { userId: c.userId, usedAt: null } })).toBe(9);
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_recovery_code_used' } })).toBe(1);
    const log = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: c.userId, action: 'auth.customer.signedIn' }, orderBy: { occurredAt: 'desc' } });
    expect(ctxOf(log)).toEqual({ method: 'magic_link_recovery_code' });
    expect((await security(customerCookie(results.find((r) => r.status === 200)!)!)).body.twoFactor.recoveryCodesLeft).toBe(9);
  });

  it('F15, F16: a disabled account or a removed factor between the link and the code ends the step', async () => {
    const c = await customerWithTwoFactor();
    const token = await requestMagicToken(t, c.email);
    const first = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
    const mfa = `mt_customer_mfa=${cookieFrom(first, 'mt_customer_mfa')}`;
    await t.prisma.user.update({ where: { id: c.userId }, data: { status: 'disabled' } });
    expect((await post('/auth/customer/sign-in/second-factor', mfa, { code: await freshTotp(t, c.userId, c.secret) })).body.code).toBe('mfa_expired');
    await t.prisma.user.update({ where: { id: c.userId }, data: { status: 'active' } });
    const token2 = await requestMagicToken(t, c.email);
    const first2 = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token: token2 });
    const mfa2 = `mt_customer_mfa=${cookieFrom(first2, 'mt_customer_mfa')}`;
    await t.prisma.recoveryCode.deleteMany({ where: { userId: c.userId } });
    await t.prisma.user.update({ where: { id: c.userId }, data: { totpEnabledAt: null, totpSecretCiphertext: null, totpKeyVersion: null, totpLastUsedStep: null, totpSetUpAt: null } });
    const res = await post('/auth/customer/sign-in/second-factor', mfa2, { code: totpCode(c.secret) });
    expect(res.status).toBe(401);
    expect(customerCookie(res)).toBeUndefined();
  });

  it('F14: a sign-in racing an activation never leaves a single-factor session alive', async () => {
    const c = await signInCustomer(t);
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const setup = await post('/account/security/two-factor/setup', cookie);
    const token = await requestMagicToken(t, c.email);
    type R = { status: number; body: Record<string, unknown>; headers: Record<string, unknown> };
    let racing: Promise<[R, R]> | null = null;
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${c.userId}::uuid FOR UPDATE`;
      racing = Promise.all([
        t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token }).then((r) => r as R),
        post('/account/security/two-factor/confirm', cookie, { code: totpCode(setup.body.secret) }).then((r) => r as R),
      ]);
      await new Promise((r) => setTimeout(r, 300));
    });
    const [signIn, confirm] = await racing!;
    expect(confirm.status).toBe(200);
    const raced = customerCookie(signIn);
    if (raced) expect((await t.http().get('/account/sessions').set('Cookie', raced)).status).toBe(401);
    else expect(signIn.body).toEqual({ next: 'second_factor' });
    const live = await t.prisma.session.count({ where: { userId: c.userId, revokedAt: null } });
    expect(live).toBe(1);
  });

  it('F34: a staff step cookie on the customer route, and a customer one on the staff route, are refused', async () => {
    const s = await createStaff(t);
    const staffStep = await t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).send({ email: s.email, password: s.password });
    const staffMfa = cookieFrom(staffStep, 'mt_staff_mfa')!;
    expect((await post('/auth/customer/sign-in/second-factor', `mt_customer_mfa=${staffMfa}`, { code: totpCode(s.secret) })).body.code).toBe('mfa_expired');
    const c = await customerWithTwoFactor();
    const token = await requestMagicToken(t, c.email);
    const first = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
    const customerMfa = cookieFrom(first, 'mt_customer_mfa')!;
    expect((await post('/auth/staff/sign-in/second-factor', `mt_staff_mfa=${customerMfa}`, { code: await freshTotp(t, c.userId, c.secret) })).body.code).toBe('mfa_expired');
  });

  it('F29: with the flag off, those who have it are still asked for the code and can turn it off', async () => {
    const c = await customerWithTwoFactor();
    await setTwoFactorFlag(t, false);
    try {
      const r = await signInWithSecondFactor(t, c.email, { code: await freshTotp(t, c.userId, c.secret) });
      expect(r.first.body).toEqual({ next: 'second_factor' });
      expect((await security(r.cookie!)).body.twoFactor).toMatchObject({ available: true, enabled: true });
      let cookie = await emailStepUp(t, r.cookie!, c.email);
      cookie = await totpStepUp(t, cookie, c.userId, c.secret);
      expect((await post('/account/security/two-factor/disable', cookie)).body).toEqual({ disabled: true });
    } finally {
      await setTwoFactorFlag(t, true);
    }
  });

  it('F32: two wrong second-factor codes in a day send no notice', async () => {
    const c = await customerWithTwoFactor();
    for (let i = 0; i < 2; i++) {
      await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
      await resetMagicCap(c.email);
      await signInWithSecondFactor(t, c.email, { code: '000000' });
    }
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_second_factor_failures' } })).toBe(0);
  });

  it('F32: three wrong second-factor codes in a day email the account once', async () => {
    const c = await customerWithTwoFactor();
    for (let i = 0; i < 5; i++) {
      await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
      if (i % 2 === 0) await resetMagicCap(c.email);
      await signInWithSecondFactor(t, c.email, { code: '000000' });
    }
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_second_factor_failures' } })).toBe(1);
  });

  // Task 23.6: the five wrong codes above share one hour, where the deduplication key alone already keeps it to one email.
  it('F32: a wrong code later the same day sends no second notice', async () => {
    const c = await customerWithTwoFactor();
    const fail = async () => {
      await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
      await resetMagicCap(c.email);
      await signInWithSecondFactor(t, c.email, { code: '000000' });
    };
    const notices = () => t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_second_factor_failures' } });
    for (let i = 0; i < 3; i++) await fail();
    expect(await notices()).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.now() + 2 * 3_600_000));
      await fail();
      expect(await notices()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

const resetMagicCap = (email: string) => t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = now() - interval '1 hour' WHERE "to" = ${email} AND "templateKey" = 'auth.magic_link'`;

describe('customer step-up', () => {
  it('F4: five wrong emailed codes kill the code; the fifth failed step-up ends the session', async () => {
    const c = await signInCustomer(t);
    await emailCode(t, c.cookie, c.email);
    const statuses: Array<[number, string]> = [];
    for (let i = 0; i < 5; i++) {
      await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
      const r = await post('/auth/customer/step-up', c.cookie, { emailCode: '999999' });
      statuses.push([r.status, r.body.code]);
    }
    expect(statuses.slice(0, 4).every(([s, code]) => s === 401 && code === 'invalid_code')).toBe(true);
    expect(statuses[4]).toEqual([401, 'session_revoked']);
    expect((await t.http().get('/account/sessions').set('Cookie', c.cookie)).status).toBe(401);
  });

  it('a success resets the failure count and rotates the cookie (F30)', async () => {
    const c = await signInCustomer(t);
    await emailCode(t, c.cookie, c.email);
    await post('/auth/customer/step-up', c.cookie, { emailCode: '999999' });
    const code = await emailCode(t, c.cookie, c.email);
    const { res, cookie } = await stepUp(t, c.cookie, { emailCode: code });
    expect(res.status).toBe(200);
    expect(res.body.emailValidUntil).toBeTruthy();
    expect((await t.http().get('/account/sessions').set('Cookie', c.cookie)).status).toBe(401);
    expect((await sessionRow(cookie)).stepUpFailures).toBe(0);
  });

  it('F5, F6: a code works only in the session that asked, only once, and a new code replaces the old', async () => {
    const c = await signInCustomer(t);
    const other = await anotherSession(t, c.email);
    const code = await emailCode(t, c.cookie, c.email);
    expect((await post('/auth/customer/step-up', other.cookie, { emailCode: code })).status).toBe(401);
    const old = await emailCode(t, c.cookie, c.email);
    const fresh = await emailCode(t, c.cookie, c.email);
    if (old !== fresh) expect((await post('/auth/customer/step-up', c.cookie, { emailCode: old })).status).toBe(401);
    const { res, cookie } = await stepUp(t, c.cookie, { emailCode: fresh });
    expect(res.status).toBe(200);
    expect((await post('/auth/customer/step-up', cookie, { emailCode: fresh })).status).toBe(401);
    // Expired.
    await resetCodeCap(c.email);
    const late = await emailCode(t, cookie, c.email);
    await t.prisma.loginToken.updateMany({ where: { purpose: 'customer_step_up', consumedAt: null, userId: c.userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await t.prisma.user.update({ where: { id: c.userId }, data: { nextLoginAllowedAt: null } });
    expect((await post('/auth/customer/step-up', cookie, { emailCode: late })).status).toBe(401);
  });

  it('F7: a fourth code within 15 minutes is refused (counted in the database)', async () => {
    const c = await signInCustomer(t);
    for (let i = 0; i < 3; i++) expect((await post('/auth/customer/step-up/email-code', c.cookie)).status).toBe(202);
    const fourth = await post('/auth/customer/step-up/email-code', c.cookie);
    expect([fourth.status, fourth.body.code]).toEqual([429, 'step_up_code_limit']);
  });

  it('F19 (A3): with two-step verification on, an emailed code alone is not a one-factor step-up', async () => {
    const c = await customerWithTwoFactor();
    const other = await anotherSession(t, c.email).catch(() => null);
    expect(other).toBeNull(); // with the factor on, the link alone gives no session
    const r = await signInWithSecondFactor(t, c.email, { code: await freshTotp(t, c.userId, c.secret) });
    const cookie = await emailStepUp(t, r.cookie!, c.email);
    expect((await post('/account/sessions/revoke-others', cookie)).body.code).toBe('step_up_required');
    const full = await totpStepUp(t, cookie, c.userId, c.secret);
    expect((await post('/account/sessions/revoke-others', full)).status).toBe(200);
  });

  it('F19 (A3): an authenticator or recovery code on an account without the factor is refused and sets nothing', async () => {
    const c = await signInCustomer(t);
    for (const body of [{ code: '123456' }, { recoveryCode: 'AAAA-BBBB-CCCC-DDDD' }]) {
      const r = await post('/auth/customer/step-up', c.cookie, body);
      expect([r.status, r.body.code]).toEqual([422, 'no_second_factor']);
    }
    const s = await sessionRow(c.cookie);
    expect([s.mfaVerifiedAt, s.stepUpFailures]).toEqual([null, 0]);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).failedLoginCount).toBe(0);
  });

  it('step-up input must be exactly one code', async () => {
    const c = await signInCustomer(t);
    expect((await post('/auth/customer/step-up', c.cookie, { emailCode: '123456', code: '123456' })).status).toBe(422);
    expect((await post('/auth/customer/step-up', c.cookie, {})).status).toBe(422);
  });
});

describe('turning it off', () => {
  it('F13: needs the emailed code and the second factor; then clears everything and signs others out', async () => {
    const c = await customerWithTwoFactor();
    const second = await signInWithSecondFactor(t, c.email, { code: await freshTotp(t, c.userId, c.secret) });
    let cookie = await emailStepUp(t, c.cookie, c.email);
    expect((await post('/account/security/two-factor/disable', cookie)).body.code).toBe('step_up_required');
    const s = await sessionRow(cookie);
    await t.prisma.session.update({ where: { id: s.id }, data: { emailStepUpAt: null } });
    cookie = await totpStepUp(t, cookie, c.userId, c.secret);
    expect((await post('/account/security/two-factor/disable', cookie)).body.code).toBe('step_up_required');
    await resetCodeCap(c.email);
    cookie = await emailStepUp(t, cookie, c.email);
    const off = await post('/account/security/two-factor/disable', cookie);
    expect(off.body).toEqual({ disabled: true });
    expect((await t.http().get('/account/sessions').set('Cookie', cookie)).status).toBe(401); // F30: the cookie before the change
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect([u.totpEnabledAt, u.totpSecretCiphertext, u.totpLastUsedStep]).toEqual([null, null, null]);
    expect(await t.prisma.recoveryCode.count({ where: { userId: c.userId } })).toBe(0);
    expect((await t.http().get('/account/sessions').set('Cookie', second.cookie!)).status).toBe(401);
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_two_factor_disabled' } })).toBe(1);
    // Idempotent.
    expect((await post('/account/security/two-factor/disable', customerCookie(off)!)).body).toEqual({ disabled: false });
  });

  it('a lost phone: recovery codes sign in and, with the emailed code, turn it off', async () => {
    const c = await customerWithTwoFactor();
    const r = await signInWithSecondFactor(t, c.email, { recoveryCode: c.recoveryCodes[3]! });
    let cookie = await emailStepUp(t, r.cookie!, c.email);
    const { res, cookie: next } = await stepUp(t, cookie, { recoveryCode: c.recoveryCodes[4]! });
    expect(res.status).toBe(200);
    cookie = next;
    expect((await post('/account/security/two-factor/disable', cookie)).body).toEqual({ disabled: true });
  });
});

describe('privacy routes with two-step verification (D13)', () => {
  it('F33: export and erasure need a one-factor step-up only when the factor is on', async () => {
    const plain = await signInCustomer(t);
    expect((await t.http().get('/account/privacy/export').set('Cookie', plain.cookie)).status).toBe(200);
    const c = await customerWithTwoFactor();
    expect((await t.http().get('/account/privacy/export').set('Cookie', c.cookie)).body.code).toBe('step_up_required');
    expect((await post('/account/privacy/erasure-request', c.cookie, { confirm: true })).body.code).toBe('step_up_required');
    const cookie = await totpStepUp(t, c.cookie, c.userId, c.secret);
    expect((await t.http().get('/account/privacy/export').set('Cookie', cookie)).status).toBe(200);
  });

  it('F33: an export refused for want of a step-up uses none of the hourly allowance', async () => {
    const c = await customerWithTwoFactor();
    for (let i = 0; i < 7; i++) expect((await t.http().get('/account/privacy/export').set('Cookie', c.cookie)).status).toBe(403);
    const cookie = await totpStepUp(t, c.cookie, c.userId, c.secret);
    expect((await t.http().get('/account/privacy/export').set('Cookie', cookie)).status).toBe(200);
  });

  it('F24: erasing the account removes the secret and the recovery codes', async () => {
    const c = await customerWithTwoFactor();
    const cookie = await totpStepUp(t, c.cookie, c.userId, c.secret);
    const r = await post('/account/privacy/erasure-request', cookie, { confirm: true });
    expect(r.status).toBe(200);
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect([u.totpSecretCiphertext, u.totpEnabledAt, u.totpKeyVersion]).toEqual([null, null, null]);
    expect(await t.prisma.recoveryCode.count({ where: { userId: c.userId } })).toBe(0);
  });
});

describe('console reset and maintenance', () => {
  it('F27: the console schedules the removal; it waits 7 days, is cancelled by the second factor, then applies', async () => {
    const { runCli } = await import('../../src/cli');
    const lines: string[] = [];
    const s = await createStaff(t);
    expect(await runCli(['customer:2fa-reset', '--email', s.email], (l) => lines.push(l))).toBe(1);
    const plain = await signInCustomer(t);
    expect(await runCli(['customer:2fa-reset', '--email', plain.email], (l) => lines.push(l))).toBe(1);
    expect(await runCli(['customer:2fa-reset', '--email', uniqueEmail('nobody')], (l) => lines.push(l))).toBe(1);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: plain.userId } })).totpResetDueAt).toBeNull();

    const c = await customerWithTwoFactor();
    expect(await runCli(['customer:2fa-reset', '--email', c.email], (l) => lines.push(l))).toBe(0);
    const due = (await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpResetDueAt!;
    expect(Math.abs(due.getTime() - Date.now() - RESET_WAIT_MS)).toBeLessThan(60_000);
    expect((await security(c.cookie)).body.twoFactor.resetScheduledFor).toBe(due.toISOString());
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_two_factor_reset_scheduled' } })).toBe(1);
    expect(lines.join('\n')).not.toMatch(/secret|otpauth/i);

    // A sign-in with the second factor cancels it.
    await signInWithSecondFactor(t, c.email, { code: await freshTotp(t, c.userId, c.secret) });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpResetDueAt).toBeNull();
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_two_factor_reset_cancelled' } })).toBe(1);

    // Scheduled again: not applied at 6 days, applied at 7.
    await t.app.get(CustomerTwoFactorService).scheduleReset(c.email);
    const maintenance = t.app.get(AuthMaintenanceService);
    expect((await maintenance.run(new Date(Date.now() + 6 * 24 * 3600_000))).twoFactorResets).toBe(0);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpEnabledAt).not.toBeNull();
    const applied = await t.app.get(CustomerTwoFactorService).applyDueResets(new Date(Date.now() + RESET_WAIT_MS + 60_000));
    expect(applied).toBeGreaterThanOrEqual(1); // other files' scheduled resets may be due too
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect([u.totpEnabledAt, u.totpSecretCiphertext, u.totpResetDueAt]).toEqual([null, null, null]);
    expect(await t.prisma.session.count({ where: { userId: c.userId, revokedAt: null } })).toBe(0);
    expect(await t.prisma.outboundEmail.count({ where: { to: c.email, templateKey: 'auth.customer_two_factor_reset' } })).toBe(1);

    // --cancel.
    const d = await customerWithTwoFactor();
    await t.app.get(CustomerTwoFactorService).scheduleReset(d.email);
    expect(await runCli(['customer:2fa-reset', '--email', d.email, '--cancel'], (l) => lines.push(l))).toBe(0);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: d.userId } })).totpResetDueAt).toBeNull();
  }, 60_000);

  it('F27: a recovery-code sign-in or a step-up with the second factor cancels a scheduled reset; the console withdrawal says so', async () => {
    const svc = t.app.get(CustomerTwoFactorService);
    const a = await customerWithTwoFactor();
    await svc.scheduleReset(a.email);
    await signInWithSecondFactor(t, a.email, { recoveryCode: a.recoveryCodes[1]! });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).totpResetDueAt).toBeNull();

    const b = await customerWithTwoFactor();
    await svc.scheduleReset(b.email);
    const emailOnly = await emailStepUp(t, b.cookie, b.email);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: b.userId } })).totpResetDueAt).not.toBeNull(); // the email alone does not cancel it
    await totpStepUp(t, emailOnly, b.userId, b.secret);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: b.userId } })).totpResetDueAt).toBeNull();
    expect(await t.prisma.outboundEmail.count({ where: { to: b.email, templateKey: 'auth.customer_two_factor_reset_cancelled' } })).toBe(1);

    const { runCli } = await import('../../src/cli');
    const lines: string[] = [];
    const d = await customerWithTwoFactor();
    expect(await runCli(['customer:2fa-reset', '--email', d.email], (l) => lines.push(l))).toBe(0);
    expect(await runCli(['customer:2fa-reset', '--email', d.email], (l) => lines.push(l))).toBe(0);
    expect(lines[0]).toContain('The account has been emailed.');
    expect(lines[1]).toContain('Nothing new was sent.');
    expect(await t.prisma.outboundEmail.count({ where: { to: d.email, templateKey: 'auth.customer_two_factor_reset_scheduled' } })).toBe(1);
    expect(await runCli(['customer:2fa-reset', '--email', d.email, '--cancel'], (l) => lines.push(l))).toBe(0);
    expect(await t.prisma.outboundEmail.count({ where: { to: d.email, templateKey: 'auth.customer_two_factor_reset_withdrawn' } })).toBe(1);
    expect(await t.prisma.outboundEmail.count({ where: { to: d.email, templateKey: 'auth.customer_two_factor_reset_cancelled' } })).toBe(0);
  }, 60_000);

  it('F25: abandoned customer set-ups are cleared after a day; active factors and staff pending secrets stay', async () => {
    const c = await signInCustomer(t);
    const cookie = await emailStepUp(t, c.cookie, c.email);
    await post('/account/security/two-factor/setup', cookie);
    const svc = t.app.get(CustomerTwoFactorService);
    await svc.clearAbandonedSecrets(new Date(Date.now() + 23 * 3600_000));
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpSecretCiphertext).not.toBeNull();
    const on = await customerWithTwoFactor();
    const staff = await createStaff(t, { enrolled: false });
    const enc = t.box.encrypt('JBSWY3DPEHPK3PXP', totpAad(staff.id));
    await t.prisma.user.update({ where: { id: staff.id }, data: { totpSecretCiphertext: enc.ciphertext, totpKeyVersion: enc.keyVersion, totpEnabledAt: null } });
    await svc.clearAbandonedSecrets(new Date(Date.now() + 25 * 3600_000));
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpSecretCiphertext).toBeNull();
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: on.userId } })).totpSecretCiphertext).not.toBeNull();
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).totpSecretCiphertext).not.toBeNull();
  });
});

describe('records', () => {
  it('F23: audit rows of these actions hold no address, code, secret or user agent', async () => {
    const c = await customerWithTwoFactor();
    const r = await signInWithSecondFactor(t, c.email, { recoveryCode: c.recoveryCodes[0]! });
    await t.app.get(CustomerTwoFactorService).scheduleReset(c.email);
    await signInWithSecondFactor(t, c.email, { code: '000000' });
    const sessions = (await t.prisma.session.findMany({ where: { userId: c.userId }, select: { id: true } })).map((s) => s.id);
    const logs = await t.prisma.auditLog.findMany({ where: { OR: [{ entityId: c.userId }, { entityId: { in: sessions } }] } });
    expect(logs.length).toBeGreaterThan(5);
    const text = JSON.stringify(logs);
    for (const v of [c.email, c.secret, ...c.recoveryCodes, 'Mozilla', 'node-superagent']) expect(text).not.toContain(v);
    const pii = await t.prisma.auditPiiValue.findMany({ where: { auditLogId: { in: logs.map((l) => l.id) } } });
    for (const v of [c.secret, ...c.recoveryCodes]) expect(JSON.stringify(pii)).not.toContain(v);
    const allowed = new Set(['method', 'revoked', 'otherSessionsRevoked', 'sessionsRevoked', 'count', 'by', 'purpose', 'knownAccount']);
    for (const l of logs) for (const k of Object.keys(ctxOf(l) ?? {})) expect(allowed).toContain(k);
    expect(r.second.status).toBe(200);
  });

  it('F31: two emails with the same code have different body hashes', async () => {
    const c = await signInCustomer(t);
    await emailCode(t, c.cookie, c.email);
    await emailCode(t, c.cookie, c.email);
    const rows = await t.prisma.outboundEmail.findMany({ where: { to: c.email, templateKey: 'auth.customer_step_up_code' }, select: { bodySha256: true } });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.bodySha256)).size).toBe(2);
    const msgs = t.mail.sent.filter((m) => m.to === c.email && /security code/.test(m.subject));
    expect(msgs.every((m) => /Reference: [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.test(m.text))).toBe(true);
  });

  it('F28: the database refuses a customer password, a staff email step-up and a step-up code without a session', async () => {
    const c = await signInCustomer(t);
    await expect(t.prisma.user.update({ where: { id: c.userId }, data: { passwordHash: 'x' } })).rejects.toThrow();
    const s = await createStaff(t);
    const cookie = await signInStaff(t, s);
    expect(cookie).toBeTruthy();
    const staffSession = await t.prisma.session.findFirstOrThrow({ where: { userId: s.id } });
    await expect(t.prisma.session.update({ where: { id: staffSession.id }, data: { emailStepUpAt: new Date() } })).rejects.toThrow();
    await expect(t.prisma.loginToken.create({ data: { purpose: 'customer_step_up', email: c.email, userId: c.userId, expiresAt: new Date() } })).rejects.toThrow();
    const own = await t.prisma.session.findFirstOrThrow({ where: { userId: c.userId } });
    await expect(t.prisma.loginToken.create({ data: { purpose: 'magic_link', email: c.email, sessionId: own.id, expiresAt: new Date() } })).rejects.toThrow();
    await expect(t.prisma.loginToken.create({ data: { purpose: 'customer_mfa', email: c.email, expiresAt: new Date() } })).rejects.toThrow();
    await expect(t.prisma.user.update({ where: { id: c.userId }, data: { totpLastUsedStep: 1n } })).rejects.toThrow();
  });
});
