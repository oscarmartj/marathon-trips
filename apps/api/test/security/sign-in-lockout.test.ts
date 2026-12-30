import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StaffAuthService } from '../../src/platform/auth/staff-auth.service';
import { totpCode } from '../../src/platform/auth/totp';
import { runCli } from '../../src/cli';
import { STATE_HEADERS, StaffFixture, TestApp, cookieFrom, createStaff, freshCode, makeApp, uniqueEmail } from '../support/auth';

// Task 22.4: someone who only knows a staff address cannot keep its owner out. The attacker here plays by the rules of
// the limiter: a wrong password each time it is allowed one. TRUST_PROXY=loopback: the test connects from loopback, so
// X-Forwarded-For is the client address, as behind the web app.
const HOUR = 3600_000;
const WRONG = 'definitely-wrong-password';
let t: TestApp;
let svc: StaffAuthService;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback', AUTH_SIGN_IN_ATTEMPTS_PER_HOUR_PER_CLIENT: '30' });
  svc = t.app.get(StaffAuthService);
});
afterAll(async () => t.close());

const passwordStep = (ip: string, email: string, password: string) =>
  t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', ip).send({ email, password });
const codeStep = (ip: string, mfa: string | undefined, body: object) =>
  t.http().post('/auth/staff/sign-in/second-factor').set(STATE_HEADERS).set('X-Forwarded-For', ip).set('Cookie', `mt_staff_mfa=${mfa ?? ''}`).send(body);

/** The real person, through the real routes, from `ip`. Returns both statuses and the session cookie. */
async function signIn(ip: string, s: StaffFixture) {
  const one = await passwordStep(ip, s.email, s.password);
  const two = one.status === 200 ? await codeStep(ip, cookieFrom(one, 'mt_staff_mfa'), { code: await freshCode(t, s) }) : null;
  return { statuses: [one.status, two?.status ?? null], cookie: two ? `mt_staff_session=${cookieFrom(two, 'mt_staff_session')}` : '' };
}

/** One attempt of the attacker at a simulated time: answered (whatever the answer), or how long it was told to wait. */
async function attack(client: string, email: string, at: number): Promise<{ waitMs: number }> {
  try {
    await svc.signIn(email, WRONG, undefined, client, new Date(at));
  } catch (e) {
    const err = e as { getStatus?: () => number; status?: number; headers?: Record<string, string> };
    if (err.headers?.['Retry-After']) return { waitMs: Number(err.headers['Retry-After']) * 1000 };
  }
  return { waitMs: 0 };
}

describe('a third party who knows only the address cannot keep the person out', () => {
  it('three wrong passwords from one address do not delay the person at another address', async () => {
    const s = await createStaff(t, { owner: true });
    for (let i = 0; i < 3; i++) expect((await passwordStep('198.51.100.1', s.email, WRONG)).status).toBe(401);
    expect((await passwordStep('198.51.100.1', s.email, WRONG)).status).toBe(429); // the attacker is delayed
    expect((await signIn('203.0.113.1', s)).statuses).toEqual([200, 200]);
  });

  it('24 hours of wrong passwords from one address, each as soon as it is allowed: the person signs in', async () => {
    const s = await createStaff(t, { owner: true });
    const end = Date.now();
    let requests = 0;
    for (let at = end - 24 * HOUR; at <= end; requests++) {
      const { waitMs } = await attack('198.51.100.2', s.email, at);
      at += Math.max(waitMs, 1000);
    }
    expect(requests).toBeGreaterThan(90);
    expect((await signIn('203.0.113.2', s)).statuses).toEqual([200, 200]);
    // The person's session also steps up: the attacker spent nothing of the second factor.
    const again = await signIn('203.0.113.2', s);
    const step = await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', again.cookie).send({ code: await freshCode(t, s) });
    expect(step.status).toBe(200);
  }, 60_000);

  it('24 hours of wrong passwords from hundreds of addresses, up to this very second: the person signs in from an address never seen before', async () => {
    const s = await createStaff(t, { owner: true });
    const end = Date.now();
    for (let i = 0; i < 240; i++) await attack(`198.18.${i % 8}.${i}`, s.email, end - 24 * HOUR + i * 6 * 60_000);
    for (let i = 0; i < 20; i++) for (let n = 0; n < 3; n++) await attack(`198.19.0.${i}`, s.email, end - 1000 + i * 10 + n);
    expect((await signIn('203.0.113.3', s)).statuses).toEqual([200, 200]);
    // Also with a recovery code instead of the authenticator.
    const one = await passwordStep('203.0.113.4', s.email, s.password);
    expect((await codeStep('203.0.113.4', cookieFrom(one, 'mt_staff_mfa'), { recoveryCode: s.recoveryCodes[0] })).status).toBe(200);
  }, 90_000);

  it('wrong passwords spend nothing of the second factor: a step already open and a step-up keep working', async () => {
    const s = await createStaff(t, { owner: true });
    const { cookie } = await signIn('203.0.113.5', s);
    const open = await passwordStep('203.0.113.5', s.email, s.password);
    for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) await passwordStep(`198.51.100.${10 + c}`, s.email, WRONG);
    expect((await codeStep('203.0.113.5', cookieFrom(open, 'mt_staff_mfa'), { code: await freshCode(t, s) })).status).toBe(200);
    expect((await t.http().post('/auth/staff/step-up').set(STATE_HEADERS).set('Cookie', cookie).send({ code: await freshCode(t, s) })).status).toBe(200);
  });

  it('staff:reset is a way out in the middle of the attack: set up again and sign in, with the attacker still at it', async () => {
    const s = await createStaff(t, { owner: true });
    const end = Date.now();
    for (let i = 0; i < 80; i++) await attack(`198.18.20.${i}`, s.email, end - 1000 + i);
    const out: string[] = [];
    expect(await runCli(['staff:reset', '--email', s.email], (l) => out.push(l))).toBe(0);
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(out.join('\n'))![1]!;
    for (let i = 0; i < 80; i++) await attack(`198.18.21.${i}`, s.email, Date.now());
    const start = await t.http().post('/auth/staff/enrolment/start').set(STATE_HEADERS).send({ token });
    const renewed: StaffFixture = { ...s, secret: start.body.secret as string, password: 'a-brand-new-long-secret' };
    const done = await t.http().post('/auth/staff/enrolment/complete').set(STATE_HEADERS).send({ token, password: renewed.password, code: totpCode(renewed.secret) });
    expect(done.status).toBe(200);
    for (let i = 0; i < 80; i++) await attack(`198.18.22.${i}`, s.email, Date.now());
    expect((await signIn('203.0.113.6', renewed)).statuses).toEqual([200, 200]);
  }, 60_000);
});

describe('the source is the address the trusted proxy reports', () => {
  it('two people behind the web proxy are two sources, and one IPv6 /64 is one', async () => {
    const s = await createStaff(t);
    const from = async (ips: string[]) => {
      const out: number[] = [];
      for (const ip of ips) out.push((await passwordStep(ip, s.email, WRONG)).status);
      return out;
    };
    expect(await from(['203.0.113.20', '203.0.113.20', '203.0.113.20', '203.0.113.20'])).toEqual([401, 401, 401, 429]);
    expect(await from(['203.0.113.21'])).toEqual([401]);
    expect(await from(['2001:db8:9:1::1', '2001:db8:9:1::2', '2001:db8:9:1:aaaa::3', '2001:db8:9:1:ffff::4'])).toEqual([401, 401, 401, 429]);
    expect(await from(['2001:db8:9:2::1'])).toEqual([401]);
  });

  it('an address added in front of the chain by the client changes nothing', async () => {
    const s = await createStaff(t);
    const out: number[] = [];
    for (let i = 0; i < 4; i++) out.push((await passwordStep(`192.0.2.${i}, 203.0.113.30`, s.email, WRONG)).status);
    expect(out).toEqual([401, 401, 401, 429]);
  });

  it('without a trusted proxy X-Forwarded-For is ignored: a new one each time neither dodges nor resets the delay', async () => {
    const direct = await makeApp({ TRUST_PROXY: 'false' });
    try {
      const s = await createStaff(direct);
      const out: number[] = [];
      for (let i = 0; i < 5; i++) {
        out.push((await direct.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', `192.0.2.${i}`).send({ email: s.email, password: WRONG })).status);
      }
      expect(out).toEqual([401, 401, 401, 429, 429]);
    } finally {
      await direct.close();
    }
  });
});

describe('a sign-in clears the delay of its own source only', () => {
  it('the attacker stays delayed after the person signs in; the person starts again from zero', async () => {
    const s = await createStaff(t);
    for (let i = 0; i < 3; i++) await passwordStep('198.51.100.40', s.email, WRONG);
    for (let i = 0; i < 2; i++) await passwordStep('203.0.113.40', s.email, WRONG);
    expect((await signIn('203.0.113.40', s)).statuses).toEqual([200, 200]);
    // Two mistakes, a sign-in, and two free mistakes again.
    const own: number[] = [];
    for (let i = 0; i < 4; i++) own.push((await passwordStep('203.0.113.40', s.email, WRONG)).status);
    expect(own).toEqual([401, 401, 401, 429]);
    await attack('198.51.100.40', s.email, Date.now() + 1500); // its delay (1 s) is over: the fourth failure asks for 2 s
    const { waitMs } = await attack('198.51.100.40', s.email, Date.now() + 1500);
    expect(waitMs).toBeGreaterThan(1000);
  });

  it('an address with no account is delayed per source in the same way', async () => {
    const ghost = uniqueEmail('nobody');
    const out: number[] = [];
    for (let i = 0; i < 4; i++) out.push((await passwordStep('198.51.100.50', ghost, WRONG)).status);
    out.push((await passwordStep('203.0.113.50', ghost, WRONG)).status);
    expect(out).toEqual([401, 401, 401, 429, 401]);
  });
});
