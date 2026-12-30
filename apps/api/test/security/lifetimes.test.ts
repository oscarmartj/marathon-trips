import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '../../src/platform/access/permissions';
import { CustomerTwoFactorService } from '../../src/platform/auth/customer-two-factor.service';
import { MailService } from '../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, cookieFrom, createStaff, freshCode, makeApp, requestMagicToken, signInCustomer, signInStaff, uniqueEmail } from '../support/auth';
import { bookingStaff, customerClient } from '../support/bookings';
import { announceEdition, buildWorld, closeCatalogue, staffClient } from '../support/catalogue';
import { crmStaff, linkedCustomer, makeQuote, quoteConfiguration } from '../support/crm';
import { approvedBooking, cleanPayments, ensureTerms, onlyAccount, payingCustomer, paymentsStaff, simulatorAccount } from '../support/payments';
import { walkTo } from '../support/customer-portal';
import { pricedWorld } from '../support/pricing';
import { emailCode, emailStepUp, enableTwoFactor, setTwoFactorFlag } from '../support/two-factor';
import { cancelHolder, joinList, soldOutWorld } from '../support/waitlist';

/**
 * Task 23.6 (A): how long each session, link, code and offer lives. The numbers here are the contract, written as
 * literals with the place that promises them: never import the product's constant. Each one is made through its real
 * route (or the service the console command calls) and its expiry is read back. Where a lifetime decides whether a
 * request is let in, the clock is moved (only `Date`); no row is edited.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How far the expiry may be from the documented value: the time the request itself takes. */
const TOLERANCE = 15 * SECOND;

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
  // The documented defaults are what is promised, so no stored setting may stand in front of them.
  await t.prisma.setting.deleteMany({ where: { key: { in: ['paymentLinkValidDays', 'quoteValidityDays', 'waitlistOfferHours'] } } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => {
  await cleanPayments(t);
  await t.prisma.race.updateMany({ where: { status: 'published', isDemo: false, slug: { startsWith: 'race-' } }, data: { status: 'archived' } });
  await closeCatalogue(t);
});

/** From here on `new Date()` in the application answers `at`; timers and the database clock are untouched. */
function clockAt(at: number): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
}

function lives(expiresAt: Date | string | null | undefined, from: number, documented: number): void {
  expect(expiresAt, 'there is an expiry').toBeTruthy();
  const actual = new Date(expiresAt!).getTime() - from;
  expect(Math.abs(actual - documented), `lives ${actual} ms, documented ${documented} ms`).toBeLessThan(TOLERANCE);
}

const maxAge = (res: { headers: Record<string, unknown> }, name: string): number => {
  const all = res.headers['set-cookie'] as string[];
  const cookie = all.find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`));
  return Number(/Max-Age=(\d+)/i.exec(cookie ?? '')?.[1]);
};
const post = (path: string, cookie?: string) => {
  const r = t.http().post(path).set(STATE_HEADERS);
  return cookie ? r.set('Cookie', cookie) : r;
};
const get = (path: string, cookie: string) => t.http().get(path).set('Cookie', cookie);
const newestToken = (purpose: 'staff_mfa' | 'customer_mfa' | 'magic_link' | 'staff_enrolment' | 'customer_step_up', email: string) =>
  t.prisma.loginToken.findFirstOrThrow({ where: { purpose, email }, orderBy: { createdAt: 'desc' } });
const sessionsOf = (userId: string) => t.prisma.session.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });

describe('staff sign-in and sessions', () => {
  // docs/deploy/guide.md, "Entrar al panel": "12 h como máximo, 2 h sin actividad"; docs/plans/phase-0-architecture.md 4.2.
  it('the second-factor step lasts 5 minutes and the session 12 hours, 2 of them without activity', async () => {
    const s = await createStaff(t);
    const before = Date.now();
    const first = await post('/auth/staff/sign-in').send({ email: s.email, password: s.password });
    expect(first.status).toBe(200);
    // Second step: docs/plans/0.3-auth-roles-audit.md, decision 3 ("staff_mfa", 5 min).
    lives((await newestToken('staff_mfa', s.email)).expiresAt, before, 5 * MINUTE);
    expect(maxAge(first, 'mt_staff_mfa')).toBe(5 * 60);

    const signedIn = Date.now();
    const second = await post('/auth/staff/sign-in/second-factor', `mt_staff_mfa=${cookieFrom(first, 'mt_staff_mfa')}`).send({ code: await freshCode(t, s) });
    expect(second.status).toBe(200);
    const [row] = await sessionsOf(s.id);
    lives(row!.expiresAt, signedIn, 12 * HOUR);
    lives(row!.idleExpiresAt, signedIn, 2 * HOUR);
    expect(maxAge(second, 'mt_staff_session')).toBe(12 * 3600);
  });

  it('the second-factor step is refused after its 5 minutes', async () => {
    const s = await createStaff(t);
    const t0 = Date.now();
    clockAt(t0);
    const early = await post('/auth/staff/sign-in').send({ email: s.email, password: s.password });
    const late = await post('/auth/staff/sign-in').send({ email: s.email, password: s.password });
    clockAt(t0 + 5 * MINUTE + 5 * SECOND);
    const res = await post('/auth/staff/sign-in/second-factor', `mt_staff_mfa=${cookieFrom(late, 'mt_staff_mfa')}`).send({ code: await freshCode(t, s) });
    expect(res.body.code).toBe('mfa_expired');
    clockAt(t0 + 5 * MINUTE - 5 * SECOND);
    const ok = await post('/auth/staff/sign-in/second-factor', `mt_staff_mfa=${cookieFrom(early, 'mt_staff_mfa')}`).send({ code: await freshCode(t, s) });
    expect(ok.status).toBe(200);
  });

  it('a session left alone for 2 hours is over, and one kept in use still ends at 12 hours', async () => {
    const s = await createStaff(t);
    const idle = await signInStaff(t, s);
    const busy = await signInStaff(t, s);
    const t0 = Date.now();

    clockAt(t0 + 2 * HOUR - MINUTE);
    expect((await get('/auth/staff/session', busy)).status).toBe(200);
    clockAt(t0 + 2 * HOUR + MINUTE);
    expect((await get('/auth/staff/session', idle)).status).toBe(401);

    for (let at = t0 + 3.5 * HOUR; at < t0 + 12 * HOUR; at += 1.5 * HOUR) {
      clockAt(at);
      expect((await get('/auth/staff/session', busy)).status, `in use, ${(at - t0) / HOUR} h after sign-in`).toBe(200);
    }
    clockAt(t0 + 12 * HOUR - MINUTE);
    expect((await get('/auth/staff/session', busy)).status).toBe(200);
    clockAt(t0 + 12 * HOUR + MINUTE);
    expect((await get('/auth/staff/session', busy)).status).toBe(401);
  });

  // docs/plans/0.3-auth-roles-audit.md T11 and docs/deploy/guide.md "Entrar al panel": a code from the last 5 minutes.
  it('a code counts for step-up for 5 minutes', async () => {
    const s = await createStaff(t, { permissions: [PERMISSIONS.userManage] });
    const cookie = await signInStaff(t, s);
    const t0 = Date.now();
    // The body is refused only after the access check, so 422 means "let in" and nothing is written.
    const act = () => post('/admin/staff', cookie).send({});
    clockAt(t0 + 5 * MINUTE - TOLERANCE);
    expect((await act()).status).toBe(422);
    clockAt(t0 + 5 * MINUTE + 5 * SECOND);
    expect((await act()).body.code).toBe('step_up_required');
  });

  // docs/deploy/guide.md ("enlace de alta de un solo uso (24 horas)"); docs/plans/0.3-auth-roles-audit.md, decision 4.
  it('a set-up link, for a new account and after a reset, lasts 24 hours', async () => {
    const owner = await staffClient(t, [PERMISSIONS.userManage]);
    const email = uniqueEmail('hire');
    const createdAt = Date.now();
    const created = await owner.post('/admin/staff', { email, roleKeys: [] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    lives(created.body.enrolmentExpiresAt, createdAt, 24 * HOUR);
    lives((await newestToken('staff_enrolment', email)).expiresAt, createdAt, 24 * HOUR);

    const resetAt = Date.now();
    const reset = await owner.post(`/admin/staff/${created.body.id}/reset-enrolment`, { reason: 'Lost phone' });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    lives(reset.body.enrolmentExpiresAt, resetAt, 24 * HOUR);
    lives((await newestToken('staff_enrolment', email)).expiresAt, resetAt, 24 * HOUR);
  });
});

describe('customer sign-in and sessions', () => {
  // apps/web/messages/en-AU.json ("It works once and expires in 15 minutes") and the email itself; plan 4.2.
  it('a sign-in link lasts 15 minutes', async () => {
    const email = uniqueEmail('customer');
    const before = Date.now();
    await requestMagicToken(t, email);
    lives((await newestToken('magic_link', email)).expiresAt, before, 15 * MINUTE);
    expect(t.mail.sent.at(-1)!.text).toContain('expires in 15 minutes');
  });

  // docs/plans/22.4-sign-in-lockout.md: past the cap the newest link gets another 15 minutes, never more than 30 in all.
  it('asking past the cap gives the newest link another 15 minutes', async () => {
    const email = uniqueEmail('customer');
    const t0 = Date.now();
    // A second apart, so that "the newest" is one link.
    for (let i = 0; i < 3; i++) {
      clockAt(t0 + i * SECOND);
      await requestMagicToken(t, email);
    }
    const expiry = async () => (await newestToken('magic_link', email)).expiresAt;
    clockAt(t0 + 10 * MINUTE);
    await post('/auth/customer/magic-link').send({ email });
    lives(await expiry(), t0 + 10 * MINUTE, 15 * MINUTE);
  });

  // docs/plans/phase-0-architecture.md 4.2: 30 days absolute, 7 days idle.
  it('a session lasts 30 days, 7 of them without activity', async () => {
    const email = uniqueEmail('customer');
    const token = await requestMagicToken(t, email);
    const before = Date.now();
    const res = await post('/auth/customer/magic-link/verify').send({ token });
    expect(res.status).toBe(200);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'customer', email } } });
    const [row] = await sessionsOf(user.id);
    lives(row!.expiresAt, before, 30 * DAY);
    lives(row!.idleExpiresAt, before, 7 * DAY);
    expect(maxAge(res, 'mt_customer_session')).toBe(30 * 24 * 3600);
  });

  it('a session left alone for 7 days is over, and one kept in use still ends at 30 days', async () => {
    const idle = (await signInCustomer(t)).cookie;
    const busy = (await signInCustomer(t)).cookie;
    const t0 = Date.now();
    clockAt(t0 + 7 * DAY - MINUTE);
    expect((await get('/auth/customer/session', busy)).status).toBe(200);
    clockAt(t0 + 7 * DAY + MINUTE);
    expect((await get('/auth/customer/session', idle)).status).toBe(401);
    for (const day of [12, 18, 24, 29]) {
      clockAt(t0 + day * DAY);
      expect((await get('/auth/customer/session', busy)).status, `in use, day ${day}`).toBe(200);
    }
    clockAt(t0 + 30 * DAY - MINUTE);
    expect((await get('/auth/customer/session', busy)).status).toBe(200);
    clockAt(t0 + 30 * DAY + MINUTE);
    expect((await get('/auth/customer/session', busy)).status).toBe(401);
  });

  // docs/plans/10.3-sessions-and-customer-2fa.md: "Token del segundo paso al entrar: 5 min".
  it('the second sign-in step lasts 5 minutes', async () => {
    const c = await signInCustomer(t);
    await enableTwoFactor(t, c);
    const token = await requestMagicToken(t, c.email);
    const before = Date.now();
    const res = await post('/auth/customer/magic-link/verify').send({ token });
    expect(res.body.next).toBe('second_factor');
    lives((await newestToken('customer_mfa', c.email)).expiresAt, before, 5 * MINUTE);
    expect(maxAge(res, 'mt_customer_mfa')).toBe(5 * 60);
  });

  // en-AU.json ("We've sent a code to your email. It expires in 10 minutes." and "Confirming lasts 10 minutes").
  it('a step-up code lasts 10 minutes, and so does what it confirms', async () => {
    await setTwoFactorFlag(t, true);
    const c = await signInCustomer(t);
    const before = Date.now();
    await emailCode(t, c.cookie, c.email);
    lives((await newestToken('customer_step_up', c.email)).expiresAt, before, 10 * MINUTE);

    const confirmedAt = Date.now();
    const cookie = await emailStepUp(t, c.cookie, c.email);
    const view = async () => (await get('/account/security', cookie)).body.stepUp as { emailValidUntil: string | null };
    lives((await view()).emailValidUntil, confirmedAt, 10 * MINUTE);
    clockAt(confirmedAt + 10 * MINUTE - TOLERANCE);
    expect((await view()).emailValidUntil).not.toBeNull();
    clockAt(confirmedAt + 10 * MINUTE + TOLERANCE);
    expect((await view()).emailValidUntil).toBeNull();
  });

  // docs/plans/10.3-sessions-and-customer-2fa.md D10 and docs/deploy/guide.md: a console reset waits 7 days.
  it('a console reset of two-step verification waits 7 days', async () => {
    const c = await signInCustomer(t);
    await enableTwoFactor(t, c);
    const service = t.app.get(CustomerTwoFactorService); // what `customer:2fa-reset` calls
    const before = Date.now();
    const scheduled = await service.scheduleReset(c.email);
    lives(scheduled.dueAt, before, 7 * DAY);
    lives((await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpResetDueAt, before, 7 * DAY);
    const enabled = async () => (await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).totpEnabledAt !== null;
    await service.applyDueResets(new Date(before + 7 * DAY - MINUTE));
    expect(await enabled()).toBe(true);
    await service.applyDueResets(new Date(before + 7 * DAY + MINUTE));
    expect(await enabled()).toBe(false);
  });
});

describe('integration secrets and keys', () => {
  /** An owner who signed in with a code: may manage keys and webhooks without being asked again. */
  async function ownerCalls() {
    const cookie = await signInStaff(t, await createStaff(t, { owner: true }));
    return { post: (path: string, body: object = {}) => post(path, cookie).send(body), del: (path: string) => t.http().delete(path).set(STATE_HEADERS).set('Cookie', cookie) };
  }

  // docs/deploy/guide.md "Webhooks": "tras rotar, el anterior sigue firmando 24 horas"; plan 8.4.
  it('a rotated webhook secret keeps the old one for 24 hours', async () => {
    const admin = await ownerCalls();
    const hook = await admin.post('/admin/integrations/webhooks', { url: `https://lifetimes-${randomBytes(4).toString('hex')}.example.test/in`, eventTypes: ['catalogue.package.sale_status_changed'] });
    expect(hook.status, JSON.stringify(hook.body)).toBe(201);
    const before = Date.now();
    const rotated = await admin.post(`/admin/integrations/webhooks/${hook.body.webhook.id}/rotate-secret`);
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    lives((await t.prisma.webhookSubscription.findUniqueOrThrow({ where: { id: hook.body.webhook.id } })).previousExpiresAt, before, 24 * HOUR);
    await admin.del(`/admin/integrations/webhooks/${hook.body.webhook.id}`);
  });

  // docs/deploy/guide.md "Claves de API": "caduca en 365 días como mucho"; the panel's form offers 90 by default.
  it('an API key lasts what was asked, 90 days by default and 365 at most', async () => {
    const admin = await ownerCalls();
    const create = (body: object) => admin.post('/admin/integrations/api-keys', { name: 'lifetime', scopes: ['catalogue.race.read'], ...body });
    for (const [body, days] of [[{}, 90], [{ expiresInDays: 365 }, 365]] as const) {
      const before = Date.now();
      const res = await create(body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      lives(res.body.expiresAt, before, days * DAY);
    }
    expect((await create({ expiresInDays: 366 })).status).toBe(422);
  });
});

describe('links and offers sent to people', () => {
  // The email's own words: "The link works once and expires in 7 days." (apps/api/src/modules/alerts/alerts.service.ts).
  it('an alert confirmation link lasts 7 days', async () => {
    const admin = await staffClient(t);
    const w = await buildWorld(admin);
    await admin.post(`/admin/catalogue/races/${w.race.id}/status`, { status: 'published', version: w.race.version });
    expect((await announceEdition(admin, w.edition.id)).status).toBe(200);
    const email = uniqueEmail('fan');
    expect((await post('/alerts/subscriptions').send({ email, raceSlug: w.race.slug })).status).toBe(202);
    const queued = await t.prisma.outboundEmail.findFirstOrThrow({ where: { to: email } });
    const before = Date.now();
    await t.app.get(MailService).processSend(queued.id);
    lives((await t.prisma.alertSubscription.findFirstOrThrow({ where: { email } })).confirmTokenExpiresAt, before, 7 * DAY);
    expect(t.mail.sent.at(-1)!.text).toContain('expires in 7 days');
  });

  // apps/api/src/modules/payments/core/settings.ts ("paymentLinkValidDays", 7, "capped at the deposit deadline"); plan 5.1.
  it('a payment link lasts 7 days', async () => {
    const admin = await paymentsStaff(t);
    const account = await simulatorAccount(t);
    await onlyAccount(t, account.id);
    const customer = await payingCustomer(t);
    await ensureTerms(t);
    const { bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), customer);
    // Past the deposit, so that the deadline of the approval does not cap the link.
    await walkTo(t, bookingId, 'deposit_paid', 'approved');
    const before = Date.now();
    const res = await admin.post(`/admin/payments/bookings/${bookingId}/payment-links`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    lives(res.body.expiresAt, before, 7 * DAY);
  });

  // docs/decisions.md 2026-11-13: a quote is valid 14 days by default, 60 at most.
  it('a quote can be accepted for 14 days, or for what was chosen up to 60', async () => {
    const admin = await crmStaff(t);
    const w = await pricedWorld(admin);
    const { customerId } = await linkedCustomer(t);
    for (const [over, days] of [[{}, 14], [{ validForDays: 60 }, 60]] as const) {
      const q = await makeQuote(admin, customerId, w, over);
      const before = Date.now();
      const sent = await admin.post(`/admin/quotes/${q.id}/send`, { version: q.version });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      lives(sent.body.expiresAt, before, days * DAY);
    }
    expect((await admin.post('/admin/quotes', { customerId, configuration: quoteConfiguration(w), validForDays: 61 })).status).toBe(422);
  });

  // docs/decisions.md 2026-11-13: waiting list offers last 48 h (`waitlistOfferHours`).
  it('a waiting list offer lasts 48 hours', async () => {
    const admin = await bookingStaff(t);
    const s = await soldOutWorld(t, admin);
    const customer = await customerClient(t);
    const id = await joinList(t, customer, s.w);
    const before = Date.now();
    await cancelHolder(t, s);
    lives((await t.prisma.waitlistEntry.findUniqueOrThrow({ where: { id } })).offerExpiresAt, before, 48 * HOUR);
  });
});
