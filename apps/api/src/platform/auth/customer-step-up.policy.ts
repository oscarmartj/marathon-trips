import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { SessionAuth } from '../access/auth-context';
import { PrismaService } from '../database/prisma.service';
import { forbidden, unauthorised } from '../http/api-error';

/** Task 10.3: how long a customer's step-up lasts (plan D4: they wait for an email, then may scan a code). */
export const CUSTOMER_STEP_UP_WINDOW_MS = 10 * 60_000;

/**
 * `one_factor` (ASVS 7.5.2): the account's strongest factor, re-checked in this session: the authenticator (or a
 * recovery code) when two-step verification is on, otherwise an emailed code. `full` (ASVS 7.5.1): every factor the
 * account has: the emailed code and, when it is on, the authenticator or a recovery code.
 */
export type StepUpLevel = 'one_factor' | 'full';

export interface StepUpState {
  twoFactor: boolean;
  emailValidUntil: Date | null;
  secondFactorValidUntil: Date | null;
}

type Db = Prisma.TransactionClient | PrismaService;

const until = (at: Date | null, now: Date): Date | null => {
  if (!at) return null;
  const end = new Date(at.getTime() + CUSTOMER_STEP_UP_WINDOW_MS);
  return end > now ? end : null;
};

export function stepUpSatisfied(s: StepUpState, level: StepUpLevel): boolean {
  if (level === 'one_factor') return s.twoFactor ? s.secondFactorValidUntil !== null : s.emailValidUntil !== null;
  return s.emailValidUntil !== null && (!s.twoFactor || s.secondFactorValidUntil !== null);
}

/**
 * Reads the step-up state from the database every time (never from the request's copy of the session), so a check made
 * inside a transaction that holds the user's lock sees what other requests committed. No secrets: the privacy module
 * uses it too, so it lives in the global platform module.
 */
@Injectable()
export class CustomerStepUpPolicy {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async state(db: Db, auth: Pick<SessionAuth, 'userId' | 'sessionId'>, now: Date = new Date()): Promise<StepUpState> {
    const s = await db.session.findUnique({
      where: { id: auth.sessionId },
      select: { userId: true, kind: true, revokedAt: true, expiresAt: true, idleExpiresAt: true, mfaVerifiedAt: true, emailStepUpAt: true, user: { select: { totpEnabledAt: true } } },
    });
    if (!s || s.userId !== auth.userId || s.kind !== 'customer' || s.revokedAt || s.expiresAt <= now || s.idleExpiresAt <= now) throw unauthorised('session_revoked', 'Sign in again to continue');
    const twoFactor = s.user.totpEnabledAt !== null;
    return { twoFactor, emailValidUntil: until(s.emailStepUpAt, now), secondFactorValidUntil: twoFactor ? until(s.mfaVerifiedAt, now) : null };
  }

  async require(db: Db, auth: Pick<SessionAuth, 'userId' | 'sessionId'>, level: StepUpLevel, now: Date = new Date()): Promise<StepUpState> {
    const s = await this.state(db, auth, now);
    if (!stepUpSatisfied(s, level)) throw forbidden('step_up_required', 'Confirm it is you to continue');
    return s;
  }

  /** Plan D13: only accounts with two-step verification need a fresh check to download or erase their data. */
  async requireIfTwoFactor(auth: Pick<SessionAuth, 'userId' | 'sessionId'>, level: StepUpLevel): Promise<void> {
    const s = await this.state(this.prisma, auth);
    if (s.twoFactor && !stepUpSatisfied(s, level)) throw forbidden('step_up_required', 'Confirm it is you to continue');
  }
}
