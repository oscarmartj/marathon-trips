// Task 22.8, part D (plan docs/plans/22.8-deadlines-moves-digest-audit.md): what the audit still says while somebody
// floods an account with wrong passwords. Through HTTP, with real accounts and codes.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NIL_UUID } from '../../src/platform/audit/audit.service';
import { SignInSummaryService } from '../../src/platform/auth/sign-in-summary.service';
import { RIGHT_PASSWORD_AUDITS_PER_HOUR, WITHHELD_AUDITS_PER_HOUR } from '../../src/platform/auth/staff-auth.service';
import { STATE_HEADERS, StaffFixture, TestApp, accountKeyOf, cookieFrom, createStaff, makeApp, uniqueEmail } from '../support/auth';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
const HOUR = 3600_000;
const WRONG = 'definitely-wrong-password';
const SUMMARY = 'auth.staff.signInAttemptsSummarised';
let t: TestApp;
let summaries: SignInSummaryService;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback' });
  summaries = t.app.get(SignInSummaryService);
});
afterAll(async () => t.close());

let n = 0;
/** A different IPv6 /64 each time. */
const anyone = () => `2001:db8:${(++n >> 8).toString(16)}:${(n & 255).toString(16)}::1`;
const passwordStep = (ip: string, email: string, password: string) => t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', ip).send({ email, password });
const codeStep = (ip: string, mfa: string, code: string) => t.http().post('/auth/staff/sign-in/second-factor').set(STATE_HEADERS).set('X-Forwarded-For', ip).set('Cookie', `mt_staff_mfa=${mfa}`).send({ code });
const mfaOf = async (ip: string, email: string, password: string) => cookieFrom(await passwordStep(ip, email, password), 'mt_staff_mfa')!;

/** Summaries are by hour of the clock: a test that counts does not straddle two. */
async function clearOfTheHour(): Promise<void> {
  const left = HOUR - (Date.now() % HOUR);
  if (left < 60_000) await sleep(left + 100);
}

/** The attack: the 60 answers of the day, and then as many attempts without one as the audit writes one by one. */
async function flood(email: string): Promise<void> {
  await clearOfTheHour();
  for (let i = 0; i < 60 + WITHHELD_AUDITS_PER_HOUR; i++) await passwordStep(anyone(), email, WRONG);
}
const rowsOf = (entityId: string, action: string) => t.prisma.auditLog.findMany({ where: { entityId, action }, orderBy: { occurredAt: 'asc' } });
const contextOf = (row: { changes: unknown }) => (row.changes as { _context: Record<string, unknown> })._context;
/** Codes the person's authenticator never shows, since they are not six digits of it: the check fails, whatever the time. */
const badCode = '000000';

describe('a leaked password during a flood of wrong ones', () => {
  it('"right password, wrong code" is always written: the flood does not use up its room', async () => {
    const s = await createStaff(t);
    await flood(s.email);
    expect(await rowsOf(s.id, 'auth.staff.signInUnconfirmed')).toHaveLength(WITHHELD_AUDITS_PER_HOUR);
    // Decoys go on failing their codes too: they are not rows about this person.
    const decoy = anyone();
    expect((await codeStep(decoy, await mfaOf(decoy, s.email, WRONG), badCode)).status).toBe(401);
    expect(await rowsOf(s.id, 'auth.staff.secondFactorFailed')).toHaveLength(0);

    const thief = anyone();
    expect((await codeStep(thief, await mfaOf(thief, s.email, s.password), badCode)).status).toBe(401);
    const rows = await rowsOf(s.id, 'auth.staff.secondFactorFailed');
    expect(rows.map((r) => contextOf(r))).toEqual([{ reason: 'verdict_withheld' }]);
  });

  it('and cannot be used to flood the audit: ten an hour, the rest are counted', async () => {
    const s = await createStaff(t);
    await flood(s.email);
    let tries = 0;
    for (let step = 0; step < 3; step++) {
      const ip = anyone();
      const mfa = await mfaOf(ip, s.email, s.password);
      for (let i = 0; i < 5; i++, tries++) expect((await codeStep(ip, mfa, badCode)).status).toBe(401);
    }
    expect(RIGHT_PASSWORD_AUDITS_PER_HOUR).toBe(10);
    expect(await rowsOf(s.id, 'auth.staff.secondFactorFailed')).toHaveLength(RIGHT_PASSWORD_AUDITS_PER_HOUR);
    await summaries.run(new Date(Date.now() + 2 * HOUR));
    // Three passwords and the codes that found no room, from three places.
    expect((await rowsOf(s.id, SUMMARY)).map(contextOf)).toEqual([expect.objectContaining({ attempts: 3 + tries - RIGHT_PASSWORD_AUDITS_PER_HOUR, sources: 3 })]);
  });
});

describe('the summary of what was not written one by one', () => {
  it('one row per account and hour, once the hour is over, with how many attempts and from how many places', async () => {
    const s = await createStaff(t);
    const ghost = uniqueEmail('nobody');
    await flood(s.email);
    await flood(ghost);
    const [a, b, c] = [anyone(), anyone(), anyone()];
    for (const ip of [a, a, b, c]) await passwordStep(ip, s.email, WRONG);
    await passwordStep(a, ghost, WRONG);
    const key = accountKeyOf(t, s.email);
    const kept = await t.prisma.staffSignInUnwritten.findMany({ where: { accountKey: key } });
    expect(kept.map((r) => r.attempts).sort()).toEqual([1, 1, 2]);
    expect(JSON.stringify(kept)).not.toMatch(/2001:db8|example\.test/);

    // The hour is not over: nothing yet, and nothing lost.
    await summaries.run();
    expect(await rowsOf(s.id, SUMMARY)).toEqual([]);
    const hour = new Date(Math.floor(Date.now() / HOUR) * HOUR);
    const later = new Date(hour.getTime() + HOUR + 10 * 60_000);
    // Two workers at once write it once.
    await Promise.all([summaries.run(later), summaries.run(later)]);
    const rows = await rowsOf(s.id, SUMMARY);
    expect(rows.map(contextOf)).toEqual([{ reason: 'verdict_withheld', attempts: 4, sources: 3, hour: hour.toISOString() }]);
    expect(JSON.stringify(rows)).not.toMatch(/2001:db8|example\.test/);
    expect(JSON.stringify(rows)).not.toContain(key);
    expect(await t.prisma.staffSignInUnwritten.count({ where: { accountKey: { in: [key, accountKeyOf(t, ghost)] } } })).toBe(0);
    // An address with no account has its own row, about nobody.
    expect((await rowsOf(NIL_UUID, SUMMARY)).map(contextOf)).toContainEqual({ reason: 'verdict_withheld', attempts: 1, sources: 1, hour: hour.toISOString() });
    await summaries.run(later);
    expect(await rowsOf(s.id, SUMMARY)).toHaveLength(1);
  });

  it('an account nobody floods has none', async () => {
    const s: StaffFixture = await createStaff(t);
    await passwordStep(anyone(), s.email, WRONG);
    await summaries.run(new Date(Date.now() + 2 * HOUR));
    expect(await rowsOf(s.id, SUMMARY)).toEqual([]);
    expect(await rowsOf(s.id, 'auth.staff.signInFailed')).toHaveLength(1);
  });
});
