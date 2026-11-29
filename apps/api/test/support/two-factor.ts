import { currentStep, totpCode } from '../../src/platform/auth/totp';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { FLAGS } from '../../src/platform/flags/flag-registry';
import { STATE_HEADERS, TestApp, cookieFrom, requestMagicToken } from './auth';

/** The parts of a supertest response these helpers hand back. */
export interface Res {
  status: number;
  body: Record<string, unknown> & { code?: string };
  headers: Record<string, unknown>;
}

/** Task 10.3 test helpers: customer step-up, two-step verification and extra sessions. */

export const customerCookie = (res: { headers: Record<string, unknown> }): string | undefined => {
  const v = cookieFrom(res, 'mt_customer_session');
  return v ? `mt_customer_session=${v}` : undefined;
};

export async function setTwoFactorFlag(t: TestApp, on: boolean): Promise<void> {
  await t.app.get(FeatureFlagService).ensure(FLAGS.customerTwoFactor, on);
  await t.prisma.featureFlag.update({ where: { key: FLAGS.customerTwoFactor }, data: { enabled: on } });
}

/** Another session for the same customer, through the magic link (no second factor). */
export async function anotherSession(t: TestApp, email: string): Promise<{ cookie: string; sessionId: string }> {
  // Tests sign the same person in many times: lift the 3-links-per-15-minutes cap for this address first.
  await t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = now() - interval '1 hour' WHERE "to" = ${email} AND "templateKey" = 'auth.magic_link'`;
  const token = await requestMagicToken(t, email);
  const res = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
  if (res.status !== 200 || !res.body.signedIn) throw new Error(`verify failed: ${res.status} ${JSON.stringify(res.body)}`);
  const cookie = customerCookie(res)!;
  return { cookie, sessionId: await sessionIdOf(t, cookie) };
}

export async function sessionIdOf(t: TestApp, cookie: string): Promise<string> {
  const list = await t.http().get('/account/sessions').set('Cookie', cookie);
  if (list.status !== 200) throw new Error(`sessions: ${list.status}`);
  return (list.body.items as Array<{ id: string; current: boolean }>).find((i) => i.current)!.id;
}

/** Asks for an emailed code, runs the send step and returns the code from the captured email. */
export async function emailCode(t: TestApp, cookie: string, email: string): Promise<string> {
  const res = await t.http().post('/auth/customer/step-up/email-code').set(STATE_HEADERS).set('Cookie', cookie);
  if (res.status !== 202) throw new Error(`email code: ${res.status} ${JSON.stringify(res.body)}`);
  const { MailService } = await import('../../src/platform/mail/mail.service');
  const queued = await t.prisma.outboundEmail.findFirstOrThrow({ where: { to: email, templateKey: 'auth.customer_step_up_code', status: 'queued' }, orderBy: { createdAt: 'desc' } });
  await t.app.get(MailService).processSend(queued.id);
  const msg = [...t.mail.sent].reverse().find((m) => m.to === email && /security code/.test(m.subject));
  const code = /security code is:\n\n(\d{6})/.exec(msg?.text ?? '')?.[1];
  if (!code) throw new Error('no code in the email');
  return code;
}

/** Sends a step-up; returns the response and the rotated cookie (or the old one when none was set). */
export async function stepUp(t: TestApp, cookie: string, body: Record<string, string>): Promise<{ res: Res; cookie: string }> {
  const res = await t.http().post('/auth/customer/step-up').set(STATE_HEADERS).set('Cookie', cookie).send(body);
  return { res, cookie: customerCookie(res) ?? cookie };
}

export async function emailStepUp(t: TestApp, cookie: string, email: string): Promise<string> {
  const { res, cookie: next } = await stepUp(t, cookie, { emailCode: await emailCode(t, cookie, email) });
  if (res.status !== 200) throw new Error(`email step-up: ${res.status} ${JSON.stringify(res.body)}`);
  return next;
}

/** A TOTP code for this user that has not been used yet. */
export async function freshTotp(t: TestApp, userId: string, secret: string): Promise<string> {
  await t.prisma.user.update({ where: { id: userId }, data: { totpLastUsedStep: BigInt(currentStep() - 2) } });
  return totpCode(secret);
}

export async function totpStepUp(t: TestApp, cookie: string, userId: string, secret: string): Promise<string> {
  const { res, cookie: next } = await stepUp(t, cookie, { code: await freshTotp(t, userId, secret) });
  if (res.status !== 200) throw new Error(`totp step-up: ${res.status} ${JSON.stringify(res.body)}`);
  return next;
}

/** Turns two-step verification on for a signed-in customer; returns the new cookie, the secret and the codes. */
export async function enableTwoFactor(t: TestApp, c: { cookie: string; email: string; userId: string }) {
  await setTwoFactorFlag(t, true);
  let cookie = await emailStepUp(t, c.cookie, c.email);
  const setup = await t.http().post('/account/security/two-factor/setup').set(STATE_HEADERS).set('Cookie', cookie);
  if (setup.status !== 200) throw new Error(`setup: ${setup.status} ${JSON.stringify(setup.body)}`);
  const secret = setup.body.secret as string;
  const confirm = await t.http().post('/account/security/two-factor/confirm').set(STATE_HEADERS).set('Cookie', cookie).send({ code: totpCode(secret) });
  if (confirm.status !== 200) throw new Error(`confirm: ${confirm.status} ${JSON.stringify(confirm.body)}`);
  cookie = customerCookie(confirm) ?? cookie;
  return { cookie, secret, recoveryCodes: confirm.body.recoveryCodes as string[] };
}

/** Magic link, then the second step; returns the step response (and its session cookie on success). */
export async function signInWithSecondFactor(t: TestApp, email: string, body: Record<string, string>): Promise<{ first: Res; mfa: string | undefined; second: Res; cookie: string | undefined }> {
  const token = await requestMagicToken(t, email);
  const first = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
  const mfa = cookieFrom(first, 'mt_customer_mfa');
  const second = await t.http().post('/auth/customer/sign-in/second-factor').set(STATE_HEADERS).set('Cookie', `mt_customer_mfa=${mfa}`).send(body);
  return { first, mfa, second, cookie: customerCookie(second) };
}
