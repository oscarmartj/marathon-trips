import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { SessionAuth, UserKind } from '../access/auth-context';
import type { AppConfig } from '../config/config';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import type { RequestMeta } from './request-meta';
import { AppError } from '../errors/safe-error';
import { looksLikeToken, newToken, tokenHash } from './tokens';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Plan 4.2: staff 12 h absolute and 2 h idle; customers 30 days absolute and 7 days idle. */
export const SESSION_LIFETIME: Record<UserKind, { absoluteMs: number; idleMs: number }> = {
  staff: { absoluteMs: 12 * HOUR, idleMs: 2 * HOUR },
  customer: { absoluteMs: 30 * DAY, idleMs: 7 * DAY },
};
const TOUCH_EVERY_MS = 60_000;

export type RevokeReason =
  | 'sign_out' | 'user_disabled' | 'enrolment_reset' | 'step_up_failures'
  // Task 10.3: the person signed a session out from their list; their second factor was turned on or off; it was reset.
  | 'revoked_by_user' | 'second_factor_changed' | 'second_factor_reset';

@Injectable()
export class SessionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get secureCookies(): boolean {
    return this.config.COOKIE_SECURE;
  }

  /** A new random token on every sign-in (no fixation); only its hash is stored. */
  async create(tx: Prisma.TransactionClient, input: { userId: string; kind: UserKind; mfaVerifiedAt: Date | null; signInTotpAt?: Date | null; meta: RequestMeta; now?: Date }) {
    const now = input.now ?? new Date();
    const life = SESSION_LIFETIME[input.kind];
    const token = newToken();
    const expiresAt = new Date(now.getTime() + life.absoluteMs);
    const session = await tx.session.create({
      data: {
        userId: input.userId, kind: input.kind, tokenHash: tokenHash(token), createdAt: now, lastSeenAt: now, expiresAt,
        idleExpiresAt: new Date(Math.min(now.getTime() + life.idleMs, expiresAt.getTime())), mfaVerifiedAt: input.mfaVerifiedAt,
        signInTotpAt: input.kind === 'staff' ? (input.signInTotpAt ?? null) : null,
        userAgent: input.meta.userAgent, ipPrefix: input.meta.ipPrefix,
      },
      select: { id: true },
    });
    return { token, sessionId: session.id, maxAgeSeconds: Math.floor(life.absoluteMs / 1000) };
  }

  /** The session for this cookie, if it is live, of this kind, and its user is active. Pushes the idle expiry forward. */
  async authenticate(kind: UserKind, token: string | undefined, now: Date = new Date()): Promise<SessionAuth | null> {
    if (!looksLikeToken(token)) return null;
    const s = await this.prisma.session.findUnique({
      where: { tokenHash: tokenHash(token) },
      select: { id: true, userId: true, kind: true, expiresAt: true, idleExpiresAt: true, lastSeenAt: true, revokedAt: true, mfaVerifiedAt: true, signInTotpAt: true, user: { select: { kind: true, status: true } } },
    });
    if (!s || s.kind !== kind || s.user.kind !== kind || s.revokedAt || s.user.status !== 'active') return null;
    if (s.expiresAt <= now || s.idleExpiresAt <= now) return null;
    if (now.getTime() - s.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
      const idle = new Date(Math.min(now.getTime() + SESSION_LIFETIME[kind].idleMs, s.expiresAt.getTime()));
      await this.prisma.session.updateMany({ where: { id: s.id, revokedAt: null }, data: { lastSeenAt: now, idleExpiresAt: idle } });
    }
    return { via: 'session', kind, userId: s.userId, sessionId: s.id, mfaVerifiedAt: s.mfaVerifiedAt, signInTotpAt: s.signInTotpAt };
  }

  /**
   * Task 8.5 (ASVS 5.0 7.2.4): a new token for the same session after a re-authentication (step-up), so a token copied
   * before the check is worth nothing after it. The row, its id (audit, step-up state) and its absolute expiry stay.
   */
  async rotate(tx: Prisma.TransactionClient, sessionId: string, now: Date = new Date()): Promise<{ token: string; maxAgeSeconds: number }> {
    const token = newToken();
    const [row] = await tx.$queryRaw<Array<{ expiresAt: Date }>>`
      UPDATE sessions SET "tokenHash" = ${tokenHash(token)} WHERE id = ${sessionId}::uuid AND "revokedAt" IS NULL AND "expiresAt" > ${now}::timestamptz
      RETURNING "expiresAt"`;
    if (!row) throw new AppError('session_not_live', 'The session ended while it was being renewed');
    return { token, maxAgeSeconds: Math.max(1, Math.floor((row.expiresAt.getTime() - now.getTime()) / 1000)) };
  }

  async revoke(db: Prisma.TransactionClient | PrismaService, sessionId: string, reason: RevokeReason): Promise<void> {
    await db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
  }

  /** Every live session of the user except `keepSessionId` (task 10.3). */
  async revokeOthers(db: Prisma.TransactionClient | PrismaService, userId: string, keepSessionId: string, reason: RevokeReason): Promise<number> {
    const r = await db.session.updateMany({ where: { userId, id: { not: keepSessionId }, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
    return r.count;
  }

  async revokeAllForUser(db: Prisma.TransactionClient | PrismaService, userId: string, reason: RevokeReason): Promise<number> {
    const r = await db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
    return r.count;
  }
}
