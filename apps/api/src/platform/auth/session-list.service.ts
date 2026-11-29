import { Inject, Injectable } from '@nestjs/common';
import type { SessionList } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { SessionAuth } from '../access/auth-context';
import { STEP_UP_WINDOW_MS } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { forbidden, unauthorised, unprocessable } from '../http/api-error';
import { lockUser } from './customer-notices';
import { CustomerStepUpPolicy } from './customer-step-up.policy';
import { deviceOf } from './device';
import { SessionService } from './session.service';

export const SESSION_LIST_LIMIT = 50;

let ownershipDb: PrismaService | null = null;

/** Set once by AuthModule; the @OwnedBy check runs outside Nest's injection (as in the bookings module). */
export function setSessionOwnershipDb(db: PrismaService): void {
  ownershipDb = db;
}

/** The owner check of POST /account/sessions/:sessionId/revoke: a customer session of this user, any state. */
export async function ownsSession(ctx: { userId: string; params: Record<string, string> }): Promise<boolean> {
  const id = ctx.params.sessionId ?? '';
  if (!ownershipDb || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
  return !!(await ownershipDb.session.findFirst({ where: { id, userId: ctx.userId, kind: 'customer' }, select: { id: true } }));
}

/**
 * Task 10.3 (S-13, ASVS 7.5.2): people see their own live sessions and, after re-checking a factor, sign the others out.
 * Every revocation runs under the user's row lock and first re-reads that the caller's own session is still live
 * (plan change 5): a request in flight from a session the owner has just signed out revokes nothing.
 */
@Injectable()
export class SessionListService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CustomerStepUpPolicy) private readonly policy: CustomerStepUpPolicy,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(auth: SessionAuth, now: Date = new Date()): Promise<SessionList> {
    const where: Prisma.SessionWhereInput = { userId: auth.userId, kind: auth.kind, revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now } };
    const [rows, total] = await Promise.all([
      this.prisma.session.findMany({ where, orderBy: { lastSeenAt: 'desc' }, take: SESSION_LIST_LIMIT, select: { id: true, createdAt: true, lastSeenAt: true, userAgent: true } }),
      this.prisma.session.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({ id: r.id, current: r.id === auth.sessionId, createdAt: r.createdAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), ...deviceOf(r.userAgent) })),
      total,
    };
  }

  /** The caller's session, re-read under the user's lock: live, theirs, and with a fresh enough check. */
  private async guard(tx: Prisma.TransactionClient, auth: SessionAuth, now: Date): Promise<void> {
    const user = await lockUser(tx, auth.userId);
    if (!user || user.kind !== auth.kind || user.status !== 'active') throw unauthorised();
    if (auth.kind === 'customer') {
      await this.policy.require(tx, auth, 'one_factor', now);
      return;
    }
    const s = await tx.session.findUnique({ where: { id: auth.sessionId }, select: { userId: true, revokedAt: true, expiresAt: true, idleExpiresAt: true, mfaVerifiedAt: true } });
    if (!s || s.userId !== auth.userId || s.revokedAt || s.expiresAt <= now || s.idleExpiresAt <= now) throw unauthorised('session_revoked', 'Sign in again to continue');
    if (!s.mfaVerifiedAt || now.getTime() - s.mfaVerifiedAt.getTime() > STEP_UP_WINDOW_MS) throw forbidden('step_up_required', 'Confirm with your authenticator code to continue');
  }

  async revokeOthers(auth: SessionAuth, requestId?: string): Promise<{ revoked: number }> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await this.guard(tx, auth, now);
      const revoked = await this.sessions.revokeOthers(tx, auth.userId, auth.sessionId, 'revoked_by_user');
      await this.audit.record(tx, {
        actor: { type: auth.kind, id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null },
        action: `auth.${auth.kind}.otherSessionsRevoked`, entityType: 'User', entityId: auth.userId, context: { count: revoked },
      });
      return { revoked };
    });
  }

  /** Customers only (plan D9): one of their own other sessions; the route's owner check already refused anyone else's. */
  async revokeOne(auth: SessionAuth, sessionId: string, requestId?: string): Promise<{ revoked: boolean }> {
    if (sessionId === auth.sessionId) throw unprocessable('current_session', 'To end this session, sign out');
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await this.guard(tx, auth, now);
      const r = await tx.session.updateMany({ where: { id: sessionId, userId: auth.userId, kind: 'customer', revokedAt: null }, data: { revokedAt: now, revokeReason: 'revoked_by_user' } });
      if (r.count === 1) {
        await this.audit.record(tx, { actor: { type: 'customer', id: auth.userId, sessionId: auth.sessionId, requestId: requestId ?? null }, action: 'auth.customer.sessionRevoked', entityType: 'Session', entityId: sessionId });
      }
      return { revoked: r.count === 1 };
    });
  }
}
