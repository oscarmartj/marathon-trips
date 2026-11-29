import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { SessionAuth } from '../access/auth-context';
import { AuditService } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import { safeEqualHex } from '../crypto/hmac';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { ApiError, unauthorised, unprocessable } from '../http/api-error';
import { MailService } from '../mail/mail.service';
import { claimAccountAttempt, refundAccountAttempt } from './attempt-limiter';
import { CustomerStepUpPolicy, type StepUpState } from './customer-step-up.policy';
import { CUSTOMER_MAIL, STEP_UP_CODE_CAP_WINDOW_MS, STEP_UP_CODE_MS, STEP_UP_CODES_PER_ADDRESS, stepUpCodeHash } from './customer-security-mail';
import { lockUser, queueNotice } from './customer-notices';
import { SecondFactorVerifier } from './second-factor';
import { SessionService } from './session.service';
import { MAX_CODE_ATTEMPTS, MAX_STEP_UP_FAILURES } from './staff-auth.service';

export type CustomerStepUpInput = { emailCode: string } | { code: string } | { recoveryCode: string };
type Method = 'email_code' | 'totp' | 'recovery_code';

const methodOf = (i: CustomerStepUpInput): Method => ('emailCode' in i ? 'email_code' : 'code' in i ? 'totp' : 'recovery_code');

/**
 * A customer re-checks a factor inside their session (task 10.3, plan 5.2): an emailed code bound to this session, or
 * the authenticator or a recovery code when two-step verification is on. Every code is counted on the account before it
 * is checked; five failed step-ups end the session; a success gives the session a new token (ASVS 7.2.4).
 */
@Injectable()
export class CustomerStepUpService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CustomerStepUpPolicy) private readonly policy: CustomerStepUpPolicy,
    @Inject(SecondFactorVerifier) private readonly factors: SecondFactorVerifier,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailService) private readonly mail: MailService,
  ) {}

  /** Emails a code for this session; earlier pending codes of the session stop working. */
  async sendEmailCode(auth: SessionAuth, requestId?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { id: true, email: true } });
      await this.policy.state(tx, auth); // the session must still be live
      if (!(await this.mail.withinAddressCap(tx, { to: user.email, templateKey: CUSTOMER_MAIL.stepUpCode.key, max: STEP_UP_CODES_PER_ADDRESS, windowMs: STEP_UP_CODE_CAP_WINDOW_MS }))) {
        throw new ApiError(429, 'step_up_code_limit', 'We have sent several codes already. Wait a few minutes and try again.', { 'Retry-After': '300' });
      }
      const now = new Date();
      await tx.loginToken.updateMany({ where: { sessionId: auth.sessionId, purpose: 'customer_step_up', consumedAt: null }, data: { consumedAt: now } });
      const token = await tx.loginToken.create({
        data: { purpose: 'customer_step_up', email: user.email, userId: user.id, sessionId: auth.sessionId, tokenHash: null, expiresAt: new Date(now.getTime() + STEP_UP_CODE_MS) },
        select: { id: true },
      });
      const t = CUSTOMER_MAIL.stepUpCode;
      await this.mail.enqueue({ to: user.email, templateKey: t.key, templateVersion: t.version, locale: 'en-AU', dedupeKey: `auth:step_up_code:${token.id}`, relatedEntityType: 'LoginToken', relatedEntityId: token.id }, tx);
      await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.stepUpCodeSent', entityType: 'Session', entityId: auth.sessionId });
    });
  }

  async verify(auth: SessionAuth, input: CustomerStepUpInput, requestId?: string): Promise<{ ok: true; session: { token: string; maxAgeSeconds: number }; state: StepUpState } | { ok: false; revoked: boolean }> {
    const now = new Date();
    const method = methodOf(input);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { id: true, email: true, totpEnabledAt: true } });
    // Plan change 3: an authenticator or recovery code means nothing on an account without two-step verification.
    if (method !== 'email_code' && !user.totpEnabledAt) throw unprocessable('no_second_factor', 'Two-step verification is not on for this account');
    await this.policy.state(this.prisma, auth, now);
    await claimAccountAttempt(this.prisma, auth.userId, now);
    const ok = 'emailCode' in input ? await this.acceptEmailCode(auth.sessionId, input.emailCode, now)
      : 'code' in input ? await this.factors.acceptTotp(auth.userId, input.code, now)
        : await this.factors.acceptRecoveryCode(auth.userId, input.recoveryCode, now);
    if (ok) {
      await refundAccountAttempt(this.prisma, auth.userId);
      return this.prisma.$transaction(async (tx) => {
        const locked = await lockUser(tx, auth.userId);
        const updated = await tx.session.updateMany({
          where: { id: auth.sessionId, revokedAt: null },
          data: method === 'email_code' ? { emailStepUpAt: now, stepUpFailures: 0 } : { mfaVerifiedAt: now, stepUpFailures: 0 },
        });
        if (updated.count !== 1) throw unauthorised('session_revoked', 'Sign in again to continue');
        if (method !== 'email_code' && locked?.totpResetDueAt) await this.cancelReset(tx, locked, auth, requestId);
        if (method === 'recovery_code' && locked) await queueNotice(this.mail, tx, locked, 'recoveryCodeUsed', `${auth.sessionId}:${now.getTime()}`);
        await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.steppedUp', entityType: 'Session', entityId: auth.sessionId, context: { method } });
        const session = await this.sessions.rotate(tx, auth.sessionId, now);
        return { ok: true as const, session, state: await this.policy.state(tx, auth, now) };
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ failures: number }>>`
        UPDATE sessions SET "stepUpFailures" = "stepUpFailures" + 1 WHERE id = ${auth.sessionId}::uuid AND "revokedAt" IS NULL RETURNING "stepUpFailures" AS failures`;
      const revoked = (row?.failures ?? MAX_STEP_UP_FAILURES) >= MAX_STEP_UP_FAILURES;
      if (revoked) await this.sessions.revoke(tx, auth.sessionId, 'step_up_failures');
      await this.audit.record(tx, { actor: this.actor(auth, requestId), action: 'auth.customer.stepUpFailed', entityType: 'Session', entityId: auth.sessionId, context: { method, revoked } });
      return { ok: false as const, revoked };
    });
  }

  /** The latest live code of this session; the attempt is counted before the code is compared. */
  private async acceptEmailCode(sessionId: string, code: string, now: Date): Promise<boolean> {
    const row = await this.prisma.loginToken.findFirst({
      where: { sessionId, purpose: 'customer_step_up', consumedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' }, select: { id: true, tokenHash: true },
    });
    if (!row?.tokenHash) return false;
    const counted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE login_tokens SET attempts = attempts + 1
      WHERE id = ${row.id}::uuid AND attempts < ${MAX_CODE_ATTEMPTS} AND "consumedAt" IS NULL AND "expiresAt" > ${now}::timestamptz
      RETURNING id`;
    if (counted.length === 0) return false;
    if (!/^\d{6}$/.test(code) || !safeEqualHex(stepUpCodeHash(this.config.AUTH_HMAC_KEY, row.id, code), row.tokenHash)) return false;
    const consumed = await this.prisma.loginToken.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: now } });
    return consumed.count === 1;
  }

  /** Plan 5.5: a correct second factor cancels a console reset that is waiting. */
  async cancelReset(tx: Prisma.TransactionClient, user: { id: string; email: string }, auth: Pick<SessionAuth, 'userId' | 'sessionId'> | null, requestId?: string): Promise<void> {
    const cleared = await tx.user.updateMany({ where: { id: user.id, totpResetDueAt: { not: null } }, data: { totpResetDueAt: null } });
    if (cleared.count !== 1) return;
    await this.audit.record(tx, {
      actor: auth ? { type: 'customer', id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null } : { type: 'system', id: null, requestId: requestId ?? null },
      action: 'auth.customer.twoFactorResetCancelled', entityType: 'User', entityId: user.id, context: { by: auth ? 'second_factor' : 'console' },
    });
    // Review: the console's withdrawal is not a sign-in, so it gets its own wording.
    await queueNotice(this.mail, tx, user, auth ? 'resetCancelled' : 'resetWithdrawn', String(Date.now()));
  }

  private actor(auth: Pick<SessionAuth, 'userId' | 'sessionId'>, requestId?: string) {
    return { type: 'customer' as const, id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null };
  }
}
