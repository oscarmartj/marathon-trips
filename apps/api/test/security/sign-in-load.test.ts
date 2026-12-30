import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WITHHELD_AUDITS_PER_HOUR } from '../../src/platform/auth/staff-auth.service';
import { STATE_HEADERS, StaffFixture, TestApp, accountKeyOf, cookieFrom, createStaff, freshCode, makeApp, uniqueEmail } from '../support/auth';

// Task 22.4, review round 1: a flood of attempts on one address must not take the API down, keep the person out or make
// the time of an answer say what its text does not. Real HTTP server, real pool (10 connections), real password hashes.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
const WRONG = 'definitely-wrong-password';
let t: TestApp;
let base: string;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback', AUTH_SIGN_IN_ATTEMPTS_PER_HOUR_PER_CLIENT: '30' });
  await t.app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(async () => t.close());
afterEach(() => vi.restoreAllMocks());

const post = (ip: string, path: string, body: object, cookie = '') =>
  fetch(`${base}${path}`, { method: 'POST', headers: { ...STATE_HEADERS, 'Content-Type': 'application/json', 'X-Forwarded-For': ip, Cookie: cookie }, body: JSON.stringify(body) });
const passwordStep = (ip: string, email: string, password: string) => post(ip, '/auth/staff/sign-in', { email, password });
const mfaOf = (r: Response) => cookieFrom({ headers: { 'set-cookie': r.headers.getSetCookie() } }, 'mt_staff_mfa') ?? '';
const codeStep = (ip: string, mfa: string, body: object) => post(ip, '/auth/staff/sign-in/second-factor', body, `mt_staff_mfa=${mfa}`);
/** A different IPv6 site and /64 each time. */
let n = 0;
const anyone = () => `2001:db8:${(++n >> 8).toString(16)}:${(n & 255).toString(16)}::1`;
const elapsed = async (fn: () => Promise<unknown>) => {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
};

/** The attack in progress: enough wrong passwords from enough places that no verdict is given any more. */
async function pastTheLimit(s: { email: string }): Promise<void> {
  for (let i = 0; i < 61; i++) await (await passwordStep(anyone(), s.email, WRONG)).text();
}

async function burst(s: StaffFixture): Promise<void> {
  let running = true;
  const statuses: number[] = [];
  const flood = Promise.all(Array.from({ length: 400 }, async () => {
    const r = await passwordStep(anyone(), s.email, WRONG);
    await r.text();
    statuses.push(r.status);
  })).finally(() => { running = false; });
  // Someone else, all the while: a request that needs the database.
  const others: number[] = [];
  const bystander = (async () => {
    while (running) {
      others.push(await elapsed(async () => expect((await fetch(`${base}/health`)).status).toBe(200)));
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  // And the person, from an address never seen before, in the middle of it.
  const t0 = performance.now();
  const one = await passwordStep('203.0.113.7', s.email, s.password);
  expect(one.status).toBe(200);
  const two = await codeStep('203.0.113.7', mfaOf(one), { code: await freshCode(t, s) });
  expect(two.status).toBe(200);
  const waited = performance.now() - t0; // the hashes in front of theirs, two at a time
  await flood;
  await bystander;
  others.sort((a, b) => a - b);
  console.log(`bystander: n=${others.length} p50=${others[others.length >> 1]!.toFixed(0)} ms, worst ${others.at(-1)!.toFixed(0)} ms; the person signed in after ${waited.toFixed(0)} ms`);
  expect(waited).toBeLessThan(30_000);
  expect(statuses.filter((c) => c >= 500)).toHaveLength(0);
  expect(others[others.length >> 1]!).toBeLessThan(250);
  expect(others.at(-1)!).toBeLessThan(1500);
}

describe('a burst of 400 attempts on one address from 400 places', () => {
  it('no 500, everyone else is served, and the person signs in', async () => burst(await createStaff(t, { owner: true })));

  it('the same after a day of attack: 300,000 places have already tried this address', async () => {
    const s = await createStaff(t, { owner: true });
    await pastTheLimit(s);
    const accountKey = accountKeyOf(t, s.email);
    await t.prisma.$executeRaw`
      INSERT INTO staff_sign_in_sources ("accountKey", "sourceKey", failures, "lastAttemptAt")
      SELECT ${accountKey}, encode(sha256(i::text::bytea), 'hex'), 1, now() - interval '5 hours' FROM generate_series(1, 300000) i`;
    try {
      await burst(s);
    } finally {
      await t.prisma.$executeRaw`DELETE FROM staff_sign_in_sources WHERE "accountKey" = ${accountKey}`;
    }
  });

  it('attempts without a verdict leave a bounded trail in the audit', async () => {
    const s = await createStaff(t);
    await pastTheLimit(s);
    for (let i = 0; i < WITHHELD_AUDITS_PER_HOUR + 10; i++) await (await passwordStep(anyone(), s.email, WRONG)).text();
    expect(await t.prisma.auditLog.count({ where: { entityId: s.id, action: 'auth.staff.signInUnconfirmed' } })).toBe(WITHHELD_AUDITS_PER_HOUR);
  });
});

describe('the second step under load', () => {
  it('takes as long on a real step as on a decoy: the two distributions overlap', async () => {
    const s = await createStaff(t);
    await pastTheLimit(s);
    const probe = async (password: string) => {
      const ip = anyone();
      return { ip, mfa: mfaOf(await passwordStep(ip, s.email, password)) };
    };
    const real: Array<{ ip: string; mfa: string }> = [];
    const decoy: Array<{ ip: string; mfa: string }> = [];
    for (let i = 0; i < 40; i++) {
      real.push(await probe(s.password));
      decoy.push(await probe(WRONG));
    }
    let running = true;
    expect((await fetch(`${base}/catalogue/races`)).status).toBe(200);
    const load = Array.from({ length: 200 }, async () => {
      while (running) await (await fetch(`${base}/catalogue/races`)).text();
    });
    await new Promise((r) => setTimeout(r, 500));
    const times = { real: [] as number[], decoy: [] as number[] };
    for (let i = 0; i < 40; i += 4) {
      await Promise.all([...real.slice(i, i + 4).map((p) => ['real', p] as const), ...decoy.slice(i, i + 4).map((p) => ['decoy', p] as const)]
        .sort(() => Math.random() - 0.5)
        .map(async ([kind, p]) => times[kind].push(await elapsed(async () => expect((await codeStep(p.ip, p.mfa, { code: '000000' })).status).toBe(401)))));
    }
    running = false;
    await Promise.all(load);
    // How often a real step is slower than a decoy: 0.5 is a coin toss, 1 gives the password away (it was close to 1).
    let slower = 0;
    for (const a of times.real) for (const b of times.decoy) slower += a > b ? 1 : a === b ? 0.5 : 0;
    const auc = slower / (times.real.length * times.decoy.length);
    const median = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1]!;
    console.log(`real p50=${median(times.real).toFixed(0)} ms, decoy p50=${median(times.decoy).toFixed(0)} ms, P(real slower)=${auc.toFixed(2)}`);
    expect(auc).toBeGreaterThan(0.25);
    expect(auc).toBeLessThan(0.75);
  });
});

describe('real and decoy are one path with different data', () => {
  /** The statements the API sends while `fn` runs, values left out (they travel apart from the text). */
  async function statements(fn: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    const original = pg.Client.prototype.query as (...a: unknown[]) => unknown;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const q = args[0] as string | { text?: string };
      const text = typeof q === 'string' ? q : (q?.text ?? '');
      if (!/pgboss|outbox_events|event_deliveries/.test(text)) seen.push(text.replace(/\s+/g, ' ').trim());
      return original.apply(this, args);
    } as never);
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return seen;
  }

  it('a source over its hourly limit is refused without touching the database', async () => {
    const ip = '203.0.113.77';
    for (let i = 0; i < 30; i++) await (await passwordStep(ip, uniqueEmail('spray'), WRONG)).text();
    const sent = await statements(async () => expect((await passwordStep(ip, uniqueEmail('spray'), WRONG)).status).toBe(429));
    expect(sent.filter((q) => /staff_sign_in|"?users"?|audit|login_tokens|BEGIN/i.test(q))).toEqual([]);
  });

  it('both steps send the same statements in the same order for a right password, a wrong one and no account', async () => {
    const s = await createStaff(t);
    const ghost = uniqueEmail('nobody');
    await pastTheLimit(s);
    await pastTheLimit({ email: ghost });
    const cases = [[s.email, s.password], [s.email, WRONG], [ghost, WRONG]] as const;
    for (const body of [{ code: '000000' }, { recoveryCode: 'AAAA-BBBB-CCCC-DDDD' }]) {
      const seen: Array<{ first: string[]; second: string[] }> = [];
      for (const [email, password] of cases) {
        const ip = anyone();
        let mfa = '';
        const first = await statements(async () => { mfa = mfaOf(await passwordStep(ip, email, password)); });
        const second = await statements(async () => expect((await codeStep(ip, mfa, body)).status).toBe(401));
        seen.push({ first, second });
      }
      expect(seen[0]!.first.length).toBeGreaterThan(3);
      expect(seen[0]!.second.length).toBeGreaterThan(3);
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[2]).toEqual(seen[0]);
    }
  });

  it('also once the second factor of the account is being delayed', async () => {
    const s = await createStaff(t);
    await pastTheLimit(s);
    await t.prisma.user.update({ where: { id: s.id }, data: { failedLoginCount: 9, lastFailedLoginAt: new Date(), nextLoginAllowedAt: new Date(Date.now() + 600_000) } });
    const seen: string[][] = [];
    for (const password of [s.password, WRONG]) {
      const ip = anyone();
      const mfa = mfaOf(await passwordStep(ip, s.email, password));
      seen.push(await statements(async () => expect((await codeStep(ip, mfa, { code: '000000' })).status).toBe(401)));
    }
    expect(seen[0]).toEqual(seen[1]);
  });

  it('the address typed is not kept in the step, whether or not it has an account', async () => {
    const s = await createStaff(t);
    const ghost = uniqueEmail('nobody');
    for (const email of [s.email, ghost]) {
      await pastTheLimit({ email });
      await passwordStep(anyone(), email, WRONG);
      expect(await t.prisma.loginToken.count({ where: { email } })).toBe(0);
    }
  });
});
