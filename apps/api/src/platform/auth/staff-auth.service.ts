import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable } from '@nestjs/common';
import { brand } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditActor, AuditService, NIL_UUID } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import { SecretBox } from '../crypto/secret-box';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { OutboxService } from '../events/outbox.service';
import { ApiError, unauthorised, unprocessable } from '../http/api-error';
import { UnknownAccountDelay, WindowLimiter, claimAccountAttempt, claimWithheldStep, refundAccountAttempt } from './attempt-limiter';
import { Gate } from './gate';
import { guessablePassword, hashPassword, verifyPassword } from './passwords';
import type { RequestMeta } from './request-meta';
import { SessionService } from './session.service';
import type { AttemptKeys } from './sign-in-attempts';
import { attemptKeys, claimPasswordAttempt, clearSourceDelay, forgetAttempts, refundPasswordAttempt, sourceKeyOf } from './sign-in-attempts';
import { SECRET_BOX, SecondFactorVerifier, totpAad } from './second-factor';
import { looksLikeToken, newRecoveryCode, newToken, recoveryCodeHash, tokenHash } from './tokens';
import { newTotpSecret, totpUri, verifyTotp } from './totp';
import { countUnwritten } from './unwritten-attempts';
import { revokeOwnerApiKeys } from '../integrations/revoke-owner-keys';

export { SECRET_BOX } from './second-factor';
export const MFA_STEP_MS = 5 * 60_000;
export const ENROLMENT_MS = 24 * 3600_000;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_STEP_UP_FAILURES = 5;
export const RECOVERY_CODE_COUNT = 10;
/**
 * Task 22.4: a refused step that withholds the password's verdict takes at least this long. A real one and a decoy already
 * do the same work; this hides what little is left when the server is idle.
 */
export const WITHHELD_FAILURE_MS = 250;
/** Audit rows an hour about one account for attempts without a verdict: enough to see an attack, too few to fill the disk. */
export const WITHHELD_AUDITS_PER_HOUR = 20;
/**
 * Task 22.8: of those, "the password was right and the code was not" is the only trace of a leaked password, so it has
 * rows of its own, this many an hour about one account, which a flood of wrong passwords cannot use up.
 */
export const RIGHT_PASSWORD_AUDITS_PER_HOUR = 10;
/** Of the pool's ten connections, how many each part of the sign-in, which anyone can ask for, may use at once. */
const SIGN_IN_CONCURRENCY = 2;
/** A sign-in that has succeeded waits for a connection rather than fail (the default is 2 s). */
const PATIENT = { maxWait: 15_000 } as const;

const invalidCredentials = () => unauthorised('invalid_credentials', 'The email or password is not right');
const invalidCode = () => unauthorised('invalid_code', 'That code is not right');
const mfaExpired = () => unauthorised('mfa_expired', 'Sign in again to continue');
const enrolmentInvalid = () => new ApiError(400, 'enrolment_link_invalid', 'This set-up link is not valid any more. Ask an owner for a new one.');

/**
 * Staff sign-in (plan 4.2 and section 10 of the 0.3 plan): password, then TOTP or a recovery code, then a session.
 * No session exists before the second factor. Enrolment and reset go through a one-time link.
 */
@Injectable()
export class StaffAuthService {
  private readonly unknown: UnknownAccountDelay;
  private readonly counting = new Gate(SIGN_IN_CONCURRENCY);
  private readonly checking = new Gate(SIGN_IN_CONCURRENCY);
  private readonly codes = new Gate(SIGN_IN_CONCURRENCY);
  private readonly withheldAudits = new WindowLimiter(WITHHELD_AUDITS_PER_HOUR, 3600_000);
  private readonly rightPasswordAudits = new WindowLimiter(RIGHT_PASSWORD_AUDITS_PER_HOUR, 3600_000);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(SecondFactorVerifier) private readonly factors: SecondFactorVerifier,
  ) {
    this.unknown = new UnknownAccountDelay(100_000, config.AUTH_SIGN_IN_ATTEMPTS_PER_HOUR_PER_CLIENT);
  }

  private actor(userId: string | null, meta?: { requestId?: string }): AuditActor {
    return { type: userId ? 'staff' : 'system', id: userId, requestId: meta?.requestId ?? null };
  }

  private async auditFailure(userId: string | null, action: string, reason: string, requestId?: string): Promise<void> {
    // One insert (no values, no reason text), so no transaction: under a flood that would wait for a connection and give up.
    await this.audit.record(this.prisma, { actor: { type: 'system', id: null, requestId: requestId ?? null }, action, entityType: 'User', entityId: userId ?? NIL_UUID, context: { reason } });
  }

  /**
   * Step 1. Always one argon2 verification; unknown and incomplete accounts answer exactly like a wrong password.
   *
   * Task 22.4: attempts are counted per account and source, so nobody else's failures delay the person. Past the daily
   * limit of answers the password is still checked, but the answer is the same whether it was right or not: a second-factor
   * step. If it was wrong the step is a decoy without a user, which no code opens.
   */
  async signIn(email: string, password: string, requestId?: string, client = 'unknown', now: Date = new Date()): Promise<{ mfaToken: string; maxAgeSeconds: number }> {
    // S-06: every address takes its place in the in-memory table first, known or not, before any await (review round 2).
    const keys = attemptKeys(this.config.AUTH_HMAC_KEY, email, client);
    this.unknown.reserve(keys.accountKey, client, now.getTime());
    // Each part behind its own gate: refusals stay quick while passwords are being hashed.
    const { answered, user } = await this.counting.run(async () => ({
      ...(await claimPasswordAttempt(this.prisma, keys, now)),
      user: await this.prisma.user.findUnique({
        where: { kind_email: { kind: 'staff', email } },
        select: { id: true, status: true, passwordHash: true, totpEnabledAt: true },
      }),
    }));
    return this.checking.run(async () => {
      const passwordOk = await verifyPassword(user?.passwordHash ?? null, password);
      const accepted = !!user && passwordOk && user.status === 'active' && !!user.totpEnabledAt;
      if (!answered) {
        // The same statements on every side, and nothing kept that says which it was but the user of the step.
        await this.auditWithheld(keys, user?.id ?? null, 'auth.staff.signInUnconfirmed', false, requestId);
        return this.openStep(keys.accountKey, accepted ? user.id : null, true);
      }
      if (!accepted) {
        await this.auditFailure(user?.id ?? null, 'auth.staff.signInFailed', user ? 'bad_password_or_inactive' : 'unknown_account', requestId);
        throw invalidCredentials();
      }
      await refundPasswordAttempt(this.prisma, keys, now);
      return this.openStep(email, user.id, false);
    });
  }

  /** `address` is what was typed or, when the verdict is withheld, only its HMAC: it may belong to nobody. */
  private async openStep(address: string, userId: string | null, verdictWithheld: boolean): Promise<{ mfaToken: string; maxAgeSeconds: number }> {
    const token = newToken();
    await this.prisma.loginToken.create({
      data: { purpose: 'staff_mfa', email: address, userId, verdictWithheld, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + MFA_STEP_MS) },
    });
    return { mfaToken: token, maxAgeSeconds: MFA_STEP_MS / 1000 };
  }

  /**
   * Written while there is room, and counted for the hourly summary once there is none (task 22.8). In the first step room
   * depends on the account key alone, so it is the same for a right and a wrong password. In the second, a real step has
   * room of its own; either way the database gets one statement with the same text.
   */
  private async auditWithheld(keys: AttemptKeys, userId: string | null, action: string, rightPassword: boolean, requestId?: string): Promise<void> {
    const write = (rightPassword && this.rightPasswordAudits.allow(keys.accountKey)) || this.withheldAudits.allow(keys.accountKey);
    await this.audit.recordOr(this.prisma, {
      actor: { type: 'system', id: null, requestId: requestId ?? null }, action, entityType: 'User', entityId: userId ?? NIL_UUID, context: { reason: 'verdict_withheld' },
    }, write, countUnwritten(keys, write));
  }

  private async countStepAttempt(stepId: string, now: Date): Promise<void> {
    const counted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE login_tokens SET attempts = attempts + 1
      WHERE id = ${stepId}::uuid AND attempts < ${MAX_CODE_ATTEMPTS} AND "consumedAt" IS NULL AND "expiresAt" > ${now}::timestamptz
      RETURNING id`;
    if (counted.length === 0) throw mfaExpired();
  }

  /** Step 2 (G2). Counts the attempt on the account and on the step token before checking the code. */
  async verifySecondFactor(mfaToken: string | undefined, input: { code?: string; recoveryCode?: string }, meta: RequestMeta, requestId?: string, client = 'unknown') {
    if (!looksLikeToken(mfaToken)) throw mfaExpired();
    const now = new Date();
    const step = await this.prisma.loginToken.findUnique({
      where: { tokenHash: tokenHash(mfaToken) }, select: { id: true, purpose: true, email: true, userId: true, verdictWithheld: true, consumedAt: true, expiresAt: true },
    });
    if (!step || step.purpose !== 'staff_mfa' || step.consumedAt || step.expiresAt <= now) throw mfaExpired();
    const method = input.code ? 'totp' : 'recovery_code';
    if (step.verdictWithheld) {
      await this.checkWithheldStep(step, input, now, client, requestId);
    } else {
      if (!step.userId) throw mfaExpired();
      await claimAccountAttempt(this.prisma, step.userId, now);
      await this.countStepAttempt(step.id, now);
      if (!(await this.factors.accept(step.userId, input, now))) {
        await this.auditFailure(step.userId, 'auth.staff.secondFactorFailed', method, requestId);
        throw invalidCode();
      }
    }
    const userId = step.userId;
    if (!userId) throw mfaExpired(); // a decoy never gets here: checkWithheldStep refuses it

    return this.prisma.$transaction(async (tx) => {
      const consumed = await tx.loginToken.updateMany({ where: { id: step.id, consumedAt: null }, data: { consumedAt: now } });
      if (consumed.count !== 1) throw mfaExpired();
      // G2: the account may have been disabled or reset while the code was being typed.
      const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true, totpEnabledAt: true, email: true } });
      if (!user || user.status !== 'active' || !user.totpEnabledAt) throw mfaExpired();
      await tx.user.update({ where: { id: userId }, data: { failedLoginCount: 0, nextLoginAllowedAt: null, lastLoginAt: now } });
      await clearSourceDelay(tx, attemptKeys(this.config.AUTH_HMAC_KEY, user.email, client));
      // A recovery code signs in but never counts as a fresh TOTP check: step-up stays closed until a real code. Nor does
      // it ever give an owner the session-long exemption: only a TOTP sign-in sets signInTotpAt, and nothing changes it later.
      const totp = method === 'totp' ? now : null;
      const session = await this.sessions.create(tx, { userId, kind: 'staff', mfaVerifiedAt: totp, signInTotpAt: totp, meta, now });
      const actor: AuditActor = { type: 'staff', id: userId, sessionId: session.sessionId, requestId: requestId ?? null };
      await this.audit.record(tx, { actor, action: 'auth.staff.signedIn', entityType: 'User', entityId: userId, context: { method } });
      await this.outbox.publish(tx, { type: 'auth.user.logged_in', aggregateType: 'User', aggregateId: userId, actorType: 'staff', actorId: userId, payload: { userId, sessionId: session.sessionId } });
      return session;
    }, PATIENT);
  }

  /**
   * Task 22.4: the code of a step that withheld the password's verdict. A real step and a decoy take the same path with
   * different data: the same statements, the same decryption and code check, against the nil user for a decoy and for an
   * account whose second factor is being delayed. That delay is not shown as a 429, which a decoy would never have.
   * Every refusal is the same `invalid_code`, no sooner than WITHHELD_FAILURE_MS.
   */
  private async checkWithheldStep(step: { id: string; email: string; userId: string | null }, input: { code?: string; recoveryCode?: string }, now: Date, client: string, requestId?: string): Promise<void> {
    const started = performance.now();
    const ok = await this.codes.run(async () => {
      const { counted, allowed } = await claimWithheldStep(this.prisma, { id: step.id, userId: step.userId ?? NIL_UUID, maxAttempts: MAX_CODE_ATTEMPTS }, now);
      if (!counted) throw mfaExpired();
      if (await this.factors.accept(allowed && step.userId ? step.userId : NIL_UUID, input, now)) return true;
      // The step of a withheld verdict keeps the account key in place of the address.
      await this.auditWithheld({ accountKey: step.email, sourceKey: sourceKeyOf(this.config.AUTH_HMAC_KEY, client) }, step.userId, 'auth.staff.secondFactorFailed', step.userId !== null, requestId);
      return false;
    });
    if (ok) return;
    await sleep(Math.max(0, WITHHELD_FAILURE_MS - (performance.now() - started)));
    throw invalidCode();
  }

  /** Step-up (G3): account delay first, same anti-reuse, no recovery codes, five failures revoke the session. */
  async stepUp(userId: string, sessionId: string, code: string, requestId?: string): Promise<{ revoked: boolean; ok: boolean; session?: { token: string; maxAgeSeconds: number } }> {
    const now = new Date();
    await claimAccountAttempt(this.prisma, userId, now);
    if (await this.factors.acceptTotp(userId, code, now)) {
      await refundAccountAttempt(this.prisma, userId);
      const session = await this.prisma.$transaction(async (tx) => {
        await tx.session.update({ where: { id: sessionId }, data: { mfaVerifiedAt: now, stepUpFailures: 0 } });
        await this.audit.record(tx, { actor: { type: 'staff', id: userId, sessionId, requestId: requestId ?? null }, action: 'auth.staff.steppedUp', entityType: 'Session', entityId: sessionId });
        // Task 8.5 (7.2.4): re-authenticated, so the cookie the check was made with stops working.
        return this.sessions.rotate(tx, sessionId, now);
      });
      return { revoked: false, ok: true, session };
    }
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ failures: number }>>`
        UPDATE sessions SET "stepUpFailures" = "stepUpFailures" + 1 WHERE id = ${sessionId}::uuid RETURNING "stepUpFailures" AS failures`;
      const revoked = (row?.failures ?? MAX_STEP_UP_FAILURES) >= MAX_STEP_UP_FAILURES;
      if (revoked) await this.sessions.revoke(tx, sessionId, 'step_up_failures');
      await this.audit.record(tx, {
        actor: { type: 'staff', id: userId, sessionId, requestId: requestId ?? null }, action: 'auth.staff.stepUpFailed', entityType: 'Session', entityId: sessionId,
        context: { revoked },
      });
      return { revoked, ok: false };
    });
  }

  async signOut(auth: { userId: string; sessionId: string }, requestId?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revoke(tx, auth.sessionId, 'sign_out');
      await this.audit.record(tx, { actor: { type: 'staff', id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null }, action: 'auth.staff.signedOut', entityType: 'Session', entityId: auth.sessionId });
    });
  }

  // ---- Enrolment (M3) ----

  /**
   * Issues a one-time set-up link (24 h) for a staff account and invalidates earlier set-up links and pending sign-in
   * steps. The link is returned once and never stored; only its hash is.
   */
  async issueEnrolment(tx: Prisma.TransactionClient, userId: string, email: string): Promise<{ url: string; expiresAt: Date }> {
    const now = new Date();
    await tx.loginToken.updateMany({ where: { userId, purpose: { in: ['staff_enrolment', 'staff_mfa'] }, consumedAt: null }, data: { consumedAt: now } });
    const token = newToken();
    const expiresAt = new Date(now.getTime() + ENROLMENT_MS);
    await tx.loginToken.create({ data: { purpose: 'staff_enrolment', email, userId, tokenHash: tokenHash(token), expiresAt } });
    return { url: `${new URL(this.config.WEB_ORIGIN).origin}/admin/enrol#token=${token}`, expiresAt };
  }

  /**
   * Reset: revoke every session, clear password, TOTP and recovery codes, clear the delay, and issue a new set-up
   * link. Used by the CLI (actor system) and by the panel (after AccessService.assertCanActOn).
   */
  async resetCredentials(tx: Prisma.TransactionClient, userId: string, actor: AuditActor, reason?: string | null): Promise<{ url: string; expiresAt: Date }> {
    const before = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, kind: true, passwordHash: true, totpSecretCiphertext: true } });
    if (before.kind !== 'staff') throw unprocessable('not_staff', 'Only staff accounts have credentials to reset');
    await this.sessions.revokeAllForUser(tx, userId, 'enrolment_reset');
    await revokeOwnerApiKeys(tx, this.audit, actor, userId, 'owner_reset');
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash: null, totpSecretCiphertext: null, totpKeyVersion: null, totpEnabledAt: null, totpLastUsedStep: null, failedLoginCount: 0, nextLoginAllowedAt: null, version: { increment: 1 } },
    });
    await forgetAttempts(tx, this.config.AUTH_HMAC_KEY, before.email);
    await this.audit.record(tx, {
      actor, action: 'access.user.credentialsReset', entityType: 'User', entityId: userId, reason,
      before: { passwordHash: before.passwordHash, totpSecretCiphertext: before.totpSecretCiphertext },
      after: { passwordHash: null, totpSecretCiphertext: null },
    });
    return this.issueEnrolment(tx, userId, before.email);
  }

  private async liveEnrolment(token: string, now: Date) {
    const row = await this.prisma.loginToken.findUnique({ where: { tokenHash: tokenHash(token) }, select: { id: true, purpose: true, userId: true, consumedAt: true, expiresAt: true, attempts: true } });
    if (!row || row.purpose !== 'staff_enrolment' || !row.userId || row.consumedAt || row.expiresAt <= now || row.attempts >= MAX_CODE_ATTEMPTS) throw enrolmentInvalid();
    const user = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, email: true, kind: true, status: true, totpEnabledAt: true } });
    if (!user || user.kind !== 'staff' || user.status !== 'active' || user.totpEnabledAt) throw enrolmentInvalid();
    return { row, user };
  }

  /** Does not consume the link: generates a fresh pending TOTP secret (encrypted) and shows it to the link holder. */
  async startEnrolment(token: string): Promise<{ email: string; secret: string; uri: string }> {
    const { user } = await this.liveEnrolment(token, new Date());
    const secret = newTotpSecret();
    const enc = this.box.encrypt(secret, totpAad(user.id));
    await this.prisma.user.updateMany({
      where: { id: user.id, totpEnabledAt: null },
      data: { totpSecretCiphertext: enc.ciphertext, totpKeyVersion: enc.keyVersion },
    });
    return { email: user.email, secret, uri: totpUri(secret, user.email) };
  }

  /** Consumes the link: sets the password, confirms TOTP with a code and returns the recovery codes once. No session. */
  async completeEnrolment(token: string, password: string, code: string, requestId?: string): Promise<{ recoveryCodes: string[] }> {
    const now = new Date();
    const { row, user } = await this.liveEnrolment(token, now);
    // Task 8.5 (6.2.4): refused before the code is counted, so choosing a better password costs no attempt.
    if (guessablePassword(password, { email: user.email, brandName: brand.name })) {
      throw unprocessable('password_too_common', 'This password is too easy to guess. Choose a longer or less common one.');
    }
    const counted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE login_tokens SET attempts = attempts + 1
      WHERE id = ${row.id}::uuid AND attempts < ${MAX_CODE_ATTEMPTS} AND "consumedAt" IS NULL AND "expiresAt" > ${now}::timestamptz
      RETURNING id`;
    if (counted.length === 0) throw enrolmentInvalid();
    const pending = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpSecretCiphertext: true, totpKeyVersion: true } });
    if (!pending.totpSecretCiphertext || !pending.totpKeyVersion) throw unprocessable('enrolment_not_started', 'Scan the code first');
    const step = verifyTotp(this.box.decrypt(pending.totpSecretCiphertext, pending.totpKeyVersion, totpAad(user.id)), code, now.getTime());
    if (step === null) throw unprocessable('invalid_code', 'That code is not right. Check the time on your phone and try again.');
    const passwordHash = await hashPassword(password);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());

    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.loginToken.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: now } });
      if (consumed.count !== 1) throw enrolmentInvalid();
      const updated = await tx.user.updateMany({
        where: { id: user.id, status: 'active', totpEnabledAt: null, totpSecretCiphertext: pending.totpSecretCiphertext },
        data: { passwordHash, totpEnabledAt: now, totpLastUsedStep: BigInt(step), emailVerifiedAt: now, failedLoginCount: 0, nextLoginAllowedAt: null, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw enrolmentInvalid();
      await forgetAttempts(tx, this.config.AUTH_HMAC_KEY, user.email);
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.recoveryCode.createMany({ data: codes.map((c) => ({ userId: user.id, codeHash: recoveryCodeHash(this.config.AUTH_HMAC_KEY, c) })) });
      await this.audit.record(tx, {
        actor: { type: 'staff', id: user.id, requestId: requestId ?? null }, action: 'auth.staff.enrolled', entityType: 'User', entityId: user.id,
        before: { passwordHash: null, totpEnabledAt: null }, after: { passwordHash, totpEnabledAt: now },
      });
    });
    return { recoveryCodes: codes };
  }
}
