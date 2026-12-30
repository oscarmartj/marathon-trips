import { randomInt } from 'node:crypto';
import { brand } from '@mt/shared';
import type { AppConfig } from '../config/config';
import { hmacHex } from '../crypto/hmac';
import { AppError } from '../errors/safe-error';
import type { DeliveryContext, MailDelivery, MailTemplateRegistry, RenderContext } from '../mail/templates';
import { newRecoveryCode } from './tokens';

/** Task 10.3: the emails of customers' step-up and two-step verification. All `auth.*`, so kept 30 days (0.3). */
export const CUSTOMER_MAIL = {
  stepUpCode: { key: 'auth.customer_step_up_code', version: 1 },
  enabled: { key: 'auth.customer_two_factor_enabled', version: 1 },
  disabled: { key: 'auth.customer_two_factor_disabled', version: 1 },
  resetScheduled: { key: 'auth.customer_two_factor_reset_scheduled', version: 1 },
  resetCancelled: { key: 'auth.customer_two_factor_reset_cancelled', version: 1 },
  resetWithdrawn: { key: 'auth.customer_two_factor_reset_withdrawn', version: 1 },
  reset: { key: 'auth.customer_two_factor_reset', version: 1 },
  recoveryCodeUsed: { key: 'auth.customer_recovery_code_used', version: 1 },
  secondFactorFailures: { key: 'auth.customer_second_factor_failures', version: 1 },
} as const;
export type CustomerNotice = Exclude<keyof typeof CUSTOMER_MAIL, 'stepUpCode'>;

export const STEP_UP_CODE_MS = 10 * 60_000;
export const STEP_UP_CODES_PER_ADDRESS = 3;
export const STEP_UP_CODE_CAP_WINDOW_MS = 15 * 60_000;

/** The emailed code is kept only as an HMAC that includes the token id (no UNIQUE clash, no offline guessing). */
export const stepUpCodeHash = (key: string, tokenId: string, code: string): string => hmacHex(key, `step-up:${tokenId}:${code}`);

/** Task 24.2: a sign-in link or a code is never sent once its token is gone, used or past its validity. */
export const singleUseDelivery: MailDelivery = {
  isStale: async ({ tx, email, now }: DeliveryContext) => {
    const token = email.relatedEntityId ? await tx.loginToken.findUnique({ where: { id: email.relatedEntityId }, select: { consumedAt: true, expiresAt: true } }) : null;
    return !token || token.consumedAt !== null || token.expiresAt <= now;
  },
  // The link or code works only once its hash is stored, which is after the message has gone.
  minted: async ({ tx, email }) => {
    const id = email.relatedEntityId!;
    const { tokenHash, expiresAt } = await tx.loginToken.findUniqueOrThrow({ where: { id }, select: { tokenHash: true, expiresAt: true } });
    return (later) => later.loginToken.updateMany({ where: { id, consumedAt: null }, data: { tokenHash, expiresAt } });
  },
};
/** Task 24.2: a notice about the account is a fact and goes out however late. */
const noticeDelivery: MailDelivery = { isStale: async () => false };
/** The notice of a scheduled removal says what will happen; late, only while it still will. */
const resetScheduledDelivery: MailDelivery = {
  isStale: async ({ tx, email, now, late }) => {
    if (!late) return false;
    const user = email.relatedEntityId ? await tx.user.findUnique({ where: { id: email.relatedEntityId }, select: { totpResetDueAt: true } }) : null;
    return !user?.totpResetDueAt || user.totpResetDueAt <= now;
  },
};

const sixDigits = (): string => randomInt(0, 1_000_000).toString().padStart(6, '0');

const signature = (name: string) => `\n\n${name}`;
const notYou = 'If this wasn\'t you, reply to this email straight away.';
const date = (d: Date) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Brisbane' });

export function registerCustomerSecurityTemplates(registry: MailTemplateRegistry, config: AppConfig): void {
  const name = brand.name;
  const security = () => `${new URL(config.WEB_ORIGIN).origin}/account/security`;
  const add = (t: { key: string; version: number }, render: (ctx: RenderContext) => Promise<{ subject: string; text: string }>, delivery: MailDelivery = noticeDelivery) => {
    if (!registry.get(t.key, t.version)) registry.register({ ...t, render, delivery });
  };

  // The code is minted in the send step, so a retry mints a new one. The random reference keeps the stored body hash
  // from revealing the code (plan change 8: a million possible bodies would otherwise be easy to try).
  add(CUSTOMER_MAIL.stepUpCode, async (ctx) => {
    const id = ctx.email.relatedEntityId;
    if (!id) throw new AppError('step_up_missing_token', 'The email is not linked to a step-up token');
    const code = sixDigits();
    const minted = await ctx.tx.loginToken.updateMany({
      where: { id, purpose: 'customer_step_up', consumedAt: null },
      data: { tokenHash: stepUpCodeHash(config.AUTH_HMAC_KEY, id, code), expiresAt: new Date(Date.now() + STEP_UP_CODE_MS) },
    });
    if (minted.count !== 1) throw new AppError('step_up_superseded', 'The step-up code was already used or replaced');
    return {
      subject: `Your ${name} security code`,
      text: `Hi,\n\nYour security code is:\n\n${code}\n\nType it on the page where you asked for it. It works once, only in that browser, and expires in 10 minutes. We will never ask you for it by phone or email.\n\nIf you didn't ask for it, someone may be signed in to your account: sign in and sign out of your other devices.\n\nReference: ${newRecoveryCode()}${signature(name)}`,
    };
  }, singleUseDelivery);
  add(CUSTOMER_MAIL.enabled, async () => ({
    subject: `Two-step verification is on for your ${name} account`,
    text: `Hi,\n\nTwo-step verification is now on: signing in will ask for a code from your authenticator app as well as the emailed link. We signed you out of your other devices.\n\n${notYou}${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.disabled, async () => ({
    subject: `Two-step verification is off for your ${name} account`,
    text: `Hi,\n\nTwo-step verification has been turned off: signing in now needs only the emailed link. We signed you out of your other devices.\n\n${notYou} You can turn it back on at ${security()}.${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.resetScheduled, async (ctx) => {
    const u = ctx.email.relatedEntityId ? await ctx.tx.user.findUnique({ where: { id: ctx.email.relatedEntityId }, select: { totpResetDueAt: true } }) : null;
    const when = u?.totpResetDueAt ? `on ${date(u.totpResetDueAt)}` : 'in seven days';
    return {
      subject: `Request to remove two-step verification from your ${name} account`,
      text: `Hi,\n\nWe were asked to remove two-step verification from your account. Unless it is cancelled, it will be removed ${when}, and from then on the emailed link alone will be enough to sign in.\n\nIf you didn't ask for this, sign in with your authenticator app or a recovery code before then: that cancels it straight away. Then reply to this email.${signature(name)}`,
    };
  }, resetScheduledDelivery);
  add(CUSTOMER_MAIL.resetCancelled, async () => ({
    subject: `Two-step verification stays on for your ${name} account`,
    text: `Hi,\n\nSomeone signed in to your account with your second factor, so the request to remove two-step verification has been cancelled. It stays on.${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.resetWithdrawn, async () => ({
    subject: `Two-step verification stays on for your ${name} account`,
    text: `Hi,\n\nWe have withdrawn the request to remove two-step verification from your account. It stays on, and nothing else has changed.${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.reset, async () => ({
    subject: `Two-step verification was removed from your ${name} account`,
    text: `Hi,\n\nAs requested, two-step verification has been removed from your account and every device has been signed out. You can sign in with the emailed link and turn it on again at ${security()}.\n\n${notYou}${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.recoveryCodeUsed, async () => ({
    subject: `A recovery code was used on your ${name} account`,
    text: `Hi,\n\nA recovery code was just used for your account. Each code works once. If you have lost your phone, set up two-step verification again at ${security()}.\n\n${notYou}${signature(name)}`,
  }));
  add(CUSTOMER_MAIL.secondFactorFailures, async () => ({
    subject: `Several wrong codes on your ${name} account`,
    text: `Hi,\n\nSomeone opened a sign-in link for your account and then typed several wrong two-step verification codes. If it wasn't you, someone can read your email: change your email password, then sign in and sign out of your other devices.${signature(name)}`,
  }));
}
