import { Inject, Injectable } from '@nestjs/common';
import type { AccountSecurityView } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { SessionAuth } from '../access/auth-context';
import { AuditActor, AuditService } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import type { SecretBox } from '../crypto/secret-box';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { OutboxService } from '../events/outbox.service';
import { FeatureFlagService } from '../flags/flags.service';
import { FLAGS } from '../flags/flag-registry';
import { conflict, unauthorised, unprocessable } from '../http/api-error';
import { MailService } from '../mail/mail.service';
import { claimAccountAttempt, refundAccountAttempt } from './attempt-limiter';
import { CUSTOMER_MAIL } from './customer-security-mail';
import { lockUser, queueNotice } from './customer-notices';
import { CustomerStepUpPolicy } from './customer-step-up.policy';
import { CustomerStepUpService } from './customer-step-up.service';
import type { RequestMeta } from './request-meta';
import { SECRET_BOX, SecondFactorVerifier, totpAad } from './second-factor';
import { SessionService } from './session.service';
import { MAX_CODE_ATTEMPTS, MFA_STEP_MS, RECOVERY_CODE_COUNT } from './staff-auth.service';
import { looksLikeToken, newRecoveryCode, newToken, recoveryCodeHash, tokenHash } from './tokens';
import { newTotpSecret, totpUri, verifyTotp } from './totp';

const DAY = 24 * 3600_000;
/** Plan 7: a console reset waits this long, with notice, and a sign-in with the second factor cancels it. */
export const RESET_WAIT_MS = 7 * DAY;
/** Plan change 9: wrong second-factor codes in 24 hours that trigger a notice (at most one a day). */
export const FAILURE_NOTICE_THRESHOLD = 3;

const mfaExpired = () => unauthorised('mfa_expired', 'Sign in again to continue');
const invalidCode = () => unauthorised('invalid_code', 'That code is not right');

/**
 * Customers' optional two-step verification (task 10.3, plan 5.1, 5.3, 5.5): TOTP and ten recovery codes on the same
 * columns and checks as staff. Turning it on or off needs a full step-up and signs the other sessions out.
 */
@Injectable()
export class CustomerTwoFactorService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CustomerStepUpPolicy) private readonly policy: CustomerStepUpPolicy,
    @Inject(CustomerStepUpService) private readonly stepUp: CustomerStepUpService,
    @Inject(SecondFactorVerifier) private readonly factors: SecondFactorVerifier,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
  ) {}

  private actor(auth: Pick<SessionAuth, 'userId' | 'sessionId'>, requestId?: string): AuditActor {
    return { type: 'customer', id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null };
  }

  async view(auth: SessionAuth): Promise<AccountSecurityView> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { totpEnabledAt: true, totpResetDueAt: true } });
    const left = user.totpEnabledAt ? await this.prisma.recoveryCode.count({ where: { userId: auth.userId, usedAt: null } }) : 0;
    const s = await this.policy.state(this.prisma, auth);
    const flagOn = await this.flags.isEnabled(FLAGS.customerTwoFactor);
    return {
      twoFactor: {
        available: flagOn || !!user.totpEnabledAt, enabled: !!user.totpEnabledAt, enabledAt: user.totpEnabledAt?.toISOString() ?? null,
        recoveryCodesLeft: left, resetScheduledFor: user.totpResetDueAt?.toISOString() ?? null,
      },
      stepUp: { needs: s.twoFactor ? 'second_factor' : 'email_code', emailValidUntil: s.emailValidUntil?.toISOString() ?? null, secondFactorValidUntil: s.secondFactorValidUntil?.toISOString() ?? null },
    };
  }

  /** A new pending secret, shown once. One UPDATE guarded by "not on yet" (plan change 2), so it never replaces an active one. */
  async setup(auth: SessionAuth): Promise<{ secret: string; uri: string }> {
    await this.policy.require(this.prisma, auth, 'full');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { email: true } });
    const secret = newTotpSecret();
    const enc = this.box.encrypt(secret, totpAad(auth.userId));
    const set = await this.prisma.user.updateMany({
      where: { id: auth.userId, kind: 'customer', totpEnabledAt: null },
      data: { totpSecretCiphertext: enc.ciphertext, totpKeyVersion: enc.keyVersion, totpSecretSetAt: new Date(), totpLastUsedStep: null },
    });
    if (set.count !== 1) throw conflict('two_factor_already_enabled', 'Two-step verification is already on');
    return { secret, uri: totpUri(secret, user.email) };
  }

  /** Confirms the pending secret with a code; returns the recovery codes once. */
  async confirm(auth: SessionAuth, code: string, requestId?: string): Promise<{ recoveryCodes: string[]; session: { token: string; maxAgeSeconds: number } }> {
    const now = new Date();
    await this.policy.require(this.prisma, auth, 'full', now);
    await claimAccountAttempt(this.prisma, auth.userId, now);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());
    const result = await this.prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, auth.userId);
      if (!user || user.kind !== 'customer' || user.status !== 'active') throw unauthorised();
      await this.policy.require(tx, auth, 'full', now);
      if (user.totpEnabledAt) throw conflict('two_factor_already_enabled', 'Two-step verification is already on');
      const pending = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpSecretCiphertext: true, totpKeyVersion: true } });
      if (!pending.totpSecretCiphertext || !pending.totpKeyVersion) throw unprocessable('two_factor_not_started', 'Start again to get a new code to scan');
      const step = verifyTotp(this.box.decrypt(pending.totpSecretCiphertext, pending.totpKeyVersion, totpAad(user.id)), code, now.getTime());
      if (step === null) return null;
      const on = await tx.user.updateMany({
        where: { id: user.id, totpEnabledAt: null, totpSecretCiphertext: pending.totpSecretCiphertext },
        data: { totpEnabledAt: now, totpLastUsedStep: BigInt(step), totpResetDueAt: null, version: { increment: 1 } },
      });
      if (on.count !== 1) throw conflict('two_factor_changed', 'Two-step verification changed in another window. Start again.');
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.recoveryCode.createMany({ data: codes.map((c) => ({ userId: user.id, codeHash: recoveryCodeHash(this.config.AUTH_HMAC_KEY, c) })) });
      const others = await this.sessions.revokeOthers(tx, user.id, auth.sessionId, 'second_factor_changed');
      await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.twoFactorEnabled', entityType: 'User', entityId: user.id, context: { otherSessionsRevoked: others } });
      await queueNotice(this.mail, tx, user, 'enabled', String(now.getTime()));
      await refundAccountAttempt(tx, user.id);
      return this.sessions.rotate(tx, auth.sessionId, now);
    });
    if (!result) throw unprocessable('invalid_code', 'That code is not right. Check the time on your phone and try again.');
    return { recoveryCodes: codes, session: result };
  }

  /** Turns it off (full step-up). Idempotent when it is already off. */
  async disable(auth: SessionAuth, requestId?: string): Promise<{ disabled: boolean; session: { token: string; maxAgeSeconds: number } | null }> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, auth.userId);
      if (!user || user.kind !== 'customer') throw unauthorised();
      if (!user.totpEnabledAt) {
        await this.policy.state(tx, auth, now);
        return { disabled: false, session: null };
      }
      await this.policy.require(tx, auth, 'full', now);
      await this.clearFactor(tx, user.id, now);
      const others = await this.sessions.revokeOthers(tx, user.id, auth.sessionId, 'second_factor_changed');
      await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.twoFactorDisabled', entityType: 'User', entityId: user.id, context: { otherSessionsRevoked: others } });
      await queueNotice(this.mail, tx, user, 'disabled', String(now.getTime()));
      return { disabled: true, session: await this.sessions.rotate(tx, auth.sessionId, now) };
    });
  }

  private async clearFactor(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.user.update({
      where: { id: userId },
      data: { totpSecretCiphertext: null, totpKeyVersion: null, totpEnabledAt: null, totpLastUsedStep: null, totpSecretSetAt: null, totpResetDueAt: null, version: { increment: 1 } },
    });
    await tx.loginToken.updateMany({ where: { userId, purpose: 'customer_mfa', consumedAt: null }, data: { consumedAt: now } });
  }

  // ---- Sign-in (plan 5.1) ----

  /** Called by the magic-link verify, with the user's row already locked by its upsert: the second step, no session. */
  async startSignInStep(tx: Prisma.TransactionClient, user: { id: string; email: string }): Promise<{ mfaToken: string; maxAgeSeconds: number }> {
    const token = newToken();
    await tx.loginToken.create({ data: { purpose: 'customer_mfa', email: user.email, userId: user.id, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + MFA_STEP_MS) } });
    return { mfaToken: token, maxAgeSeconds: MFA_STEP_MS / 1000 };
  }

  async verifySignInStep(mfaToken: string | undefined, input: { code?: string; recoveryCode?: string }, meta: RequestMeta, requestId?: string) {
    if (!looksLikeToken(mfaToken)) throw mfaExpired();
    const now = new Date();
    const step = await this.prisma.loginToken.findUnique({ where: { tokenHash: tokenHash(mfaToken) }, select: { id: true, purpose: true, userId: true, consumedAt: true, expiresAt: true } });
    if (!step || step.purpose !== 'customer_mfa' || !step.userId || step.consumedAt || step.expiresAt <= now) throw mfaExpired();
    const userId = step.userId;
    await claimAccountAttempt(this.prisma, userId, now);
    const counted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE login_tokens SET attempts = attempts + 1
      WHERE id = ${step.id}::uuid AND attempts < ${MAX_CODE_ATTEMPTS} AND "consumedAt" IS NULL AND "expiresAt" > ${now}::timestamptz
      RETURNING id`;
    if (counted.length === 0) throw mfaExpired();
    const method = input.code ? 'totp' : 'recovery_code';
    if (!(await this.factors.accept(userId, input, now))) {
      await this.onFailure(userId, method, requestId);
      throw invalidCode();
    }
    return this.prisma.$transaction(async (tx) => {
      const consumed = await tx.loginToken.updateMany({ where: { id: step.id, consumedAt: null }, data: { consumedAt: now } });
      if (consumed.count !== 1) throw mfaExpired();
      const user = await lockUser(tx, userId);
      if (!user || user.kind !== 'customer' || user.status !== 'active' || !user.totpEnabledAt) throw mfaExpired();
      await tx.user.update({ where: { id: userId }, data: { failedLoginCount: 0, nextLoginAllowedAt: null, lastLoginAt: now } });
      // Plan D5: signing in never counts as a step-up for customers.
      const session = await this.sessions.create(tx, { userId, kind: 'customer', mfaVerifiedAt: null, meta, now });
      const auth = { userId, sessionId: session.sessionId };
      if (user.totpResetDueAt) await this.stepUp.cancelReset(tx, user, auth, requestId);
      if (method === 'recovery_code') await queueNotice(this.mail, tx, user, 'recoveryCodeUsed', `${session.sessionId}`);
      await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.signedIn', entityType: 'User', entityId: userId, context: { method: method === 'totp' ? 'magic_link_totp' : 'magic_link_recovery_code' } });
      await this.outbox.publish(tx, { type: 'auth.user.logged_in', aggregateType: 'User', aggregateId: userId, actorType: 'customer', actorId: userId, payload: { userId, sessionId: session.sessionId } });
      return session;
    });
  }

  /** Audits the failure and, past the threshold in 24 hours, emails the account once a day (plan change 9). */
  private async onFailure(userId: string, method: string, requestId?: string): Promise<void> {
    const since = new Date(Date.now() - DAY);
    await this.prisma.$transaction(async (tx) => {
      await this.audit.record(tx, { actor: { type: 'system', id: null, requestId: requestId ?? null }, action: 'auth.customer.secondFactorFailed', entityType: 'User', entityId: userId, context: { method } });
      const [row] = await tx.$queryRaw<Array<{ failures: number }>>`
        SELECT (COALESCE(SUM(attempts), 0) - COUNT(*) FILTER (WHERE "consumedAt" IS NOT NULL AND attempts > 0))::int AS failures
          FROM login_tokens WHERE "userId" = ${userId}::uuid AND purpose::text = 'customer_mfa' AND "createdAt" > ${since}::timestamptz`;
      if ((row?.failures ?? 0) < FAILURE_NOTICE_THRESHOLD) return;
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
      if (!user) return;
      const t = CUSTOMER_MAIL.secondFactorFailures;
      if (!(await this.mail.withinAddressCap(tx, { to: user.email, templateKey: t.key, max: 1, windowMs: DAY }))) return;
      await queueNotice(this.mail, tx, user, 'secondFactorFailures', since.toISOString().slice(0, 13));
    });
  }

  // ---- Console reset (plan 5.5, 7) ----

  async scheduleReset(email: string, now: Date = new Date()): Promise<{ userId: string; dueAt: Date }> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.user.findUnique({ where: { kind_email: { kind: 'customer', email } }, select: { id: true } });
      if (!found) throw new AppError('customer_not_found', 'No customer account has that address');
      const user = await lockUser(tx, found.id);
      if (!user?.totpEnabledAt) throw new AppError('two_factor_not_enabled', 'That account does not have two-step verification');
      if (user.totpResetDueAt) return { userId: user.id, dueAt: user.totpResetDueAt };
      const dueAt = new Date(now.getTime() + RESET_WAIT_MS);
      await tx.user.update({ where: { id: user.id }, data: { totpResetDueAt: dueAt } });
      await this.audit.record(tx, { actor: { type: 'system', id: null, requestId: null }, action: 'auth.customer.twoFactorResetScheduled', entityType: 'User', entityId: user.id, context: { by: 'console' } });
      await queueNotice(this.mail, tx, user, 'resetScheduled', String(now.getTime()));
      return { userId: user.id, dueAt };
    });
  }

  async cancelResetByConsole(email: string): Promise<{ userId: string; cancelled: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.user.findUnique({ where: { kind_email: { kind: 'customer', email } }, select: { id: true } });
      if (!found) throw new AppError('customer_not_found', 'No customer account has that address');
      const user = await lockUser(tx, found.id);
      if (!user?.totpResetDueAt) return { userId: found.id, cancelled: false };
      await this.stepUp.cancelReset(tx, user, null);
      return { userId: user.id, cancelled: true };
    });
  }

  /** Daily maintenance: applies resets that are due, each under its user's lock. */
  async applyDueResets(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.user.findMany({ where: { kind: 'customer', totpResetDueAt: { lte: now } }, select: { id: true } });
    let applied = 0;
    for (const { id } of due) {
      const done = await this.prisma.$transaction(async (tx) => {
        const user = await lockUser(tx, id);
        if (!user?.totpResetDueAt || user.totpResetDueAt > now || !user.totpEnabledAt) return false;
        await this.clearFactor(tx, id, now);
        const revoked = await this.sessions.revokeAllForUser(tx, id, 'second_factor_reset');
        await this.audit.record(tx, { actor: { type: 'system', id: null, requestId: null }, action: 'auth.customer.twoFactorReset', entityType: 'User', entityId: id, context: { sessionsRevoked: revoked } });
        await queueNotice(this.mail, tx, user, 'reset', String(now.getTime()));
        return true;
      });
      if (done) applied++;
    }
    return applied;
  }

  /** Daily maintenance: a customer's pending secret older than a day is removed (staff ones have no set-at and stay). */
  async clearAbandonedSecrets(now: Date = new Date()): Promise<number> {
    const r = await this.prisma.user.updateMany({
      where: { kind: 'customer', totpEnabledAt: null, totpSecretSetAt: { lt: new Date(now.getTime() - DAY) } },
      data: { totpSecretCiphertext: null, totpKeyVersion: null, totpSecretSetAt: null, totpLastUsedStep: null },
    });
    return r.count;
  }
}
