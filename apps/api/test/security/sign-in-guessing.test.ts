import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthMaintenanceService } from '../../src/platform/auth/auth-maintenance.service';
import {
  ANSWERS_PER_ACCOUNT_PER_DAY, ANSWERS_PER_SOURCE_PER_DAY, attemptKeys, claimPasswordAttempt, refundPasswordAttempt,
} from '../../src/platform/auth/sign-in-attempts';
import { MAX_CODE_ATTEMPTS, WITHHELD_FAILURE_MS } from '../../src/platform/auth/staff-auth.service';
import { tokenHash } from '../../src/platform/auth/tokens';
import { totpCode, verifyTotp } from '../../src/platform/auth/totp';
import { STATE_HEADERS, StaffFixture, TestApp, accountKeyOf, cookieFrom, createStaff, freshCode, makeApp, uniqueEmail } from '../support/auth';

// Task 22.4: not locking the owner out must not make guessing easier. These are the sums of docs/done/22.4.md, run.
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Attempts the delay admits from one source in 24 hours, at the best rhythm: runs of twelve and an hour of silence. */
const MOST_ATTEMPTS = 265;
const WRONG = 'definitely-wrong-password';
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback' });
});
afterAll(async () => t.close());

const keysFor = (email: string, client: string) => attemptKeys(t.config.AUTH_HMAC_KEY, email, client);
/** One attempt at a simulated time: answered, unanswered, or refused with the seconds to wait. */
async function claim(email: string, client: string, at: number): Promise<{ kind: 'answered' | 'withheld' | 'refused'; waitMs: number }> {
  try {
    return { kind: (await claimPasswordAttempt(t.prisma, keysFor(email, client), new Date(at))).answered ? 'answered' : 'withheld', waitMs: 0 };
  } catch (e) {
    const wait = (e as { headers?: Record<string, string> }).headers?.['Retry-After'];
    if (!wait) throw e;
    return { kind: 'refused', waitMs: Number(wait) * 1000 };
  }
}

/** `streak` attempts as fast as allowed, then an hour of silence so the delay starts again, for 24 hours. */
async function hammer(email: string, client: string, streak: number): Promise<{ answered: number; withheld: number }> {
  const out = { answered: 0, withheld: 0 };
  let at = Date.now() - DAY;
  const end = at + DAY;
  for (let run = 0; at < end; run++) {
    const r = await claim(email, client, at);
    if (r.kind === 'refused') {
      at += r.waitMs;
      run--;
      continue;
    }
    out[r.kind]++;
    at += (run + 1) % streak === 0 ? HOUR + 1 : 1;
  }
  return out;
}

const passwordStep = (ip: string, email: string, password: string) =>
  t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', ip).send({ email, password });
const codeStep = (ip: string, mfa: string, body: object) =>
  t.http().post('/auth/staff/sign-in/second-factor').set(STATE_HEADERS).set('X-Forwarded-For', ip).set('Cookie', `mt_staff_mfa=${mfa}`).send(body);
let src = 0;
const freshIp = () => `203.0.113.${(src = (src % 250) + 1)}`;

/** Uses up the answers of the account for today, from as many sources as it takes, a moment ago. */
async function useUpAnswers(email: string): Promise<void> {
  for (let i = 0; i < ANSWERS_PER_ACCOUNT_PER_DAY; i++) expect((await claim(email, `198.18.${i >> 8}.${i}`, Date.now() - HOUR)).kind).toBe('answered');
}

describe('guesses per day', () => {
  it('one source gets 20 answers a day, whatever rhythm it keeps, and cannot make more than some 260 attempts', async () => {
    const attempts: number[] = [];
    for (const streak of [1000, 13, 12, 11, 10, 3]) {
      const r = await hammer(uniqueEmail('guessed'), '198.51.100.1', streak);
      expect(r.answered).toBe(ANSWERS_PER_SOURCE_PER_DAY);
      attempts.push(r.answered + r.withheld);
    }
    expect(Math.max(...attempts)).toBeLessThanOrEqual(MOST_ATTEMPTS);
  }, 120_000);

  it('all sources together get 60 answers a day about one account, and another account has its own', async () => {
    const email = uniqueEmail('guessed');
    const start = Date.now() - DAY;
    let answered = 0;
    for (let i = 0; i < 600; i++) if ((await claim(email, `198.18.${i % 200}.${i % 7}`, start + i * 2 * 60_000)).kind === 'answered') answered++;
    expect(answered).toBe(ANSWERS_PER_ACCOUNT_PER_DAY);
    expect((await claim(uniqueEmail('other'), '198.18.0.1', Date.now())).kind).toBe('answered');
    // A rolling window: a day after the last answer they are available again.
    expect((await claim(email, '198.18.9.9', start + 2 * DAY + HOUR)).kind).toBe('answered');
  }, 60_000);

  it('parallel guesses from many sources cannot get one answer more than the limit', async () => {
    const email = uniqueEmail('guessed');
    const now = Date.now();
    const kinds: string[] = [];
    for (let batch = 0; batch < 8; batch++) kinds.push(...(await Promise.all(Array.from({ length: 10 }, (_, i) => claim(email, `198.18.${batch}.${i}`, now)))).map((r) => r.kind));
    expect(kinds.filter((k) => k === 'answered')).toHaveLength(ANSWERS_PER_ACCOUNT_PER_DAY);
    // And from one source, the third one sets a delay that the rest meet.
    const one = await Promise.all(Array.from({ length: 10 }, () => claim(uniqueEmail('x').replace(/^x-.*@/, `same-${now}@`), '198.18.77.1', now)));
    expect(one.filter((r) => r.kind !== 'refused')).toHaveLength(3);
  }, 30_000);

  it('beyond the limit a guess is confirmed only together with a code: 0.0015% of the time, 4 passwords a day for a thousand sources', () => {
    // How many of the million codes a real check accepts at one moment.
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const now = 1_800_000_015_000;
    const valid = new Set([-60, -30, 0, 30, 60].map((s) => totpCode(secret, now + s * 1000)).filter((c) => verifyTotp(secret, c, now) !== null));
    expect(valid.size).toBe(3);
    const perAttempt = (MAX_CODE_ATTEMPTS * valid.size) / 1_000_000;
    expect(perAttempt).toBeCloseTo(0.000015, 9);
    expect(1000 * MOST_ATTEMPTS * perAttempt).toBeLessThan(4);
  });

  it('a right password gives its answer back, so signing in all day uses none', async () => {
    const email = uniqueEmail('busy');
    for (let i = 0; i < ANSWERS_PER_SOURCE_PER_DAY + 5; i++) {
      const at = new Date();
      expect((await claimPasswordAttempt(t.prisma, keysFor(email, '203.0.113.200'), at)).answered).toBe(true);
      await refundPasswordAttempt(t.prisma, keysFor(email, '203.0.113.200'), at);
    }
  });

  it('the person signing in does not refill the guesses of someone who shares their address', async () => {
    const s = await createStaff(t);
    const ip = freshIp();
    for (let i = 0; i < ANSWERS_PER_SOURCE_PER_DAY; i++) await claim(s.email, ip, Date.now() - 20 * HOUR + i * 61 * 60_000 * 0.9);
    const answers = async () => (await t.prisma.staffSignInSource.findUniqueOrThrow({ where: { accountKey_sourceKey: keysFor(s.email, ip) } })).answeredAt.length;
    const before = await answers();
    expect(before).toBeGreaterThan(15);
    const one = await passwordStep(ip, s.email, s.password);
    expect((await codeStep(ip, cookieFrom(one, 'mt_staff_mfa')!, { code: await freshCode(t, s) })).status).toBe(200);
    expect(await answers()).toBe(before);
  });
});

describe('past the limit the answers say nothing', () => {
  const headersOf = (r: { headers: Record<string, unknown> }) => Object.keys(r.headers).filter((h) => !['x-request-id', 'date', 'etag'].includes(h)).sort();
  const step = (mfa: string) => t.prisma.loginToken.findUniqueOrThrow({ where: { tokenHash: tokenHash(mfa) } });
  async function exhausted(): Promise<StaffFixture> {
    const s = await createStaff(t);
    await useUpAnswers(s.email);
    return s;
  }

  it('right password, wrong password and an address with no account: the same answer, and as many audit rows', async () => {
    const s = await exhausted();
    const ghost = uniqueEmail('nobody');
    await useUpAnswers(ghost);
    const audits = () => t.prisma.auditLog.count({ where: { action: { startsWith: 'auth.staff.signIn' } } });
    const seen: unknown[] = [];
    for (const [email, password] of [[s.email, s.password], [s.email, WRONG], [ghost, WRONG]] as const) {
      const n = await audits();
      const r = await passwordStep(freshIp(), email, password);
      expect(String(r.headers['set-cookie'])).toMatch(/^mt_staff_mfa=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; HttpOnly; SameSite=Strict$/);
      seen.push([r.status, r.body, headersOf(r), (await audits()) - n]);
    }
    expect(seen[0]).toEqual([200, { next: 'second_factor' }, expect.any(Array), 1]);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    // The audit does not record which it was, only that nobody was told.
    const rows = await t.prisma.auditLog.findMany({ where: { action: 'auth.staff.signInUnconfirmed', entityId: s.id } });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows[0]!.changes)).toBe(JSON.stringify(rows[1]!.changes));
  });

  it('a decoy opens with nothing, not even the right code or a recovery code, and leaves them unused', async () => {
    const s = await exhausted();
    const ip = freshIp();
    const decoy = cookieFrom(await passwordStep(ip, s.email, WRONG), 'mt_staff_mfa')!;
    expect(await step(decoy)).toMatchObject({ userId: null, verdictWithheld: true });
    const code = await freshCode(t, s);
    expect((await codeStep(ip, decoy, { code })).body.code).toBe('invalid_code');
    expect((await codeStep(ip, decoy, { recoveryCode: s.recoveryCodes[0] })).body.code).toBe('invalid_code');
    expect(await t.prisma.session.count({ where: { userId: s.id } })).toBe(0);
    expect(await t.prisma.recoveryCode.count({ where: { userId: s.id, usedAt: null } })).toBe(3);
    // The person's own step, with the very same code, still works.
    const real = cookieFrom(await passwordStep(freshIp(), s.email, s.password), 'mt_staff_mfa')!;
    expect((await codeStep(ip, real, { code })).status).toBe(200);
  });

  it('wrong codes answer the same on a real step and on a decoy, step after step: no 429 gives the password away', async () => {
    const s = await exhausted();
    const answers = async (password: string) => {
      const out: unknown[] = [];
      for (let round = 0; round < 2; round++) {
        const ip = freshIp();
        const mfa = cookieFrom(await passwordStep(ip, s.email, password), 'mt_staff_mfa')!;
        for (let i = 0; i < MAX_CODE_ATTEMPTS + 1; i++) {
          const r = await codeStep(ip, mfa, { code: `00000${i}` });
          out.push([r.status, r.body, headersOf(r)]);
        }
      }
      return out;
    };
    const real = await answers(s.password);
    expect(real).toEqual(await answers(WRONG));
    expect(real.map((r) => (r as [number, { code: string }])[1].code).slice(0, 6)).toEqual([...Array(5).fill('invalid_code'), 'mfa_expired']);
    // The second factor's own delay still counts them, out of sight.
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: s.id } })).failedLoginCount).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('a refused step takes the same time whether it is real or a decoy', async () => {
    const s = await exhausted();
    const timed = async (password: string) => {
      const out: number[] = [];
      for (let i = 0; i < 4; i++) {
        const ip = freshIp();
        const mfa = cookieFrom(await passwordStep(ip, s.email, password), 'mt_staff_mfa')!;
        const t0 = performance.now();
        await codeStep(ip, mfa, { code: '000000' });
        out.push(performance.now() - t0);
      }
      return out.sort((a, b) => a - b);
    };
    const [real, decoy] = [await timed(s.password), await timed(WRONG)];
    for (const ms of [...real, ...decoy]) expect(ms).toBeGreaterThanOrEqual(WITHHELD_FAILURE_MS - 5);
    expect(Math.abs(real[1]! - decoy[1]!)).toBeLessThan(100);
  }, 30_000);

  it('before the limit, a known and an unknown address take the same path: one row each, comparable times', async () => {
    const s = await createStaff(t);
    const ghost = uniqueEmail('nobody');
    const timed = async (email: string) => {
      const out: number[] = [];
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now();
        expect((await passwordStep(freshIp(), email, WRONG)).status).toBe(401);
        out.push(performance.now() - t0);
      }
      return out.sort((a, b) => a - b)[3]!;
    };
    await timed(ghost); // warm-up
    const [known, unknown] = [await timed(s.email), await timed(ghost)];
    expect(Math.abs(known - unknown)).toBeLessThan(Math.max(60, 0.75 * Math.max(known, unknown)));
    expect(await t.prisma.staffSignInSource.count({ where: { accountKey: accountKeyOf(t, s.email) } })).toBe(7);
  });
});

describe('what is kept', () => {
  it('neither the address nor the client IP is stored, and maintenance removes rows after a day', async () => {
    const s = await createStaff(t);
    await passwordStep('203.0.113.99', s.email, WRONG);
    const where = { accountKey: accountKeyOf(t, s.email) };
    const rows = [...(await t.prisma.staffSignInSource.findMany({ where })), ...(await t.prisma.staffSignInAccount.findMany({ where }))];
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/203\.0\.113|example\.test/);
    const maintenance = t.app.get(AuthMaintenanceService);
    await maintenance.run();
    expect([await t.prisma.staffSignInSource.count({ where }), await t.prisma.staffSignInAccount.count({ where })]).toEqual([1, 1]);
    await maintenance.run(new Date(Date.now() + DAY + 1000));
    expect([await t.prisma.staffSignInSource.count({ where }), await t.prisma.staffSignInAccount.count({ where })]).toEqual([0, 0]);
  });
});
