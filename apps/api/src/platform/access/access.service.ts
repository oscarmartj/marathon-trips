import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { conflict, forbidden, notFound } from '../http/api-error';
import type { AuditActor } from '../audit/audit.service';
import type { AuthContext } from './auth-context';
import { PermissionRegistry, type PermissionDef } from './permissions';

type Db = Prisma.TransactionClient | PrismaService;

export const OWNER_ROLE = 'owner';
/** A TOTP check this recent is required for permissions marked requiresStepUp (plan 4.2). */
export const STEP_UP_WINDOW_MS = 5 * 60_000;

/**
 * How a step-up permission was satisfied for this request: a TOTP check in the last 5 minutes (`fresh_code`), or, for an
 * owner on a permission that is not critical, the TOTP check this session passed (`session_mfa`, task fix-owner-step-up).
 */
export type StepUpVia = 'fresh_code' | 'session_mfa';

/**
 * The step-up rule (decision of 2026-12-06). `null` means refuse with step_up_required. `isOwner` must come from the
 * user's current roles, read for this request, so losing the owner role ends the exemption at once. An API key never
 * satisfies step-up (it has no TOTP check, and assertPermission refuses it before this).
 *
 * A fresh code is the session's last TOTP check (`mfaVerifiedAt`, moved by sign-in and by step-up) in the last 5 minutes.
 * The owner's exemption rests only on how the session SIGNED IN (`signInTotpAt`, which a step-up never sets): a session
 * that signed in with a recovery code, or that predates the column, never gets it, however many step-ups follow.
 */
export function stepUpSatisfiedBy(
  def: Pick<PermissionDef, 'requiresStepUp' | 'alwaysFreshStepUp'>,
  auth: Pick<AuthContext, 'via' | 'mfaVerifiedAt' | 'signInTotpAt'>,
  isOwner: boolean,
  now: Date,
): StepUpVia | 'not_required' | null {
  if (!def.requiresStepUp) return 'not_required';
  if (auth.via !== 'session') return null;
  if (auth.mfaVerifiedAt && now.getTime() - auth.mfaVerifiedAt.getTime() <= STEP_UP_WINDOW_MS) return 'fresh_code';
  if (sessionStandsInForStepUp(auth, isOwner) && !def.alwaysFreshStepUp) return 'session_mfa';
  return null;
}

/** Whether the owner exemption applies to this session at all: an owner whose session signed in with a TOTP code. */
function sessionStandsInForStepUp(auth: Pick<AuthContext, 'via' | 'signInTotpAt'>, isOwner: boolean): boolean {
  return auth.via === 'session' && auth.signInTotpAt !== null && isOwner;
}

/** The audit actor for an action authorised this way: marked when the owner's sign-in check stood in for a fresh code. */
export function withStepUp<A extends AuditActor>(actor: A, via: StepUpVia | undefined): A {
  return via === 'session_mfa' ? { ...actor, stepUp: 'session_mfa' } : actor;
}

export interface Effective {
  isOwner: boolean;
  keys: ReadonlySet<string>;
}

export interface RoleRow {
  scope: unknown;
  role: { key: string; permissions: Array<{ permissionKey: string }> };
}

/**
 * Effective permissions from a user's role rows. `owner` holds every declared permission. A role assigned with a
 * non-null scope grants nothing until scoped access exists (fail closed, plan 4.3). Keys not declared in code are ignored.
 */
export function computeEffective(rows: readonly RoleRow[], declared: ReadonlySet<string>): Effective {
  const live = rows.filter((r) => r.scope === null || r.scope === undefined);
  const isOwner = live.some((r) => r.role.key === OWNER_ROLE);
  if (isOwner) return { isOwner, keys: new Set(declared) };
  const keys = new Set(live.flatMap((r) => r.role.permissions.map((p) => p.permissionKey)).filter((k) => declared.has(k)));
  return { isOwner, keys };
}

@Injectable()
export class AccessService implements OnApplicationBootstrap {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PermissionRegistry) private readonly registry: PermissionRegistry,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.syncPermissions();
    await this.ensureSystemRoles();
  }

  /** Declared permissions go to the table. A permission removed from code stays, unused: the guard ignores it. */
  async syncPermissions(): Promise<void> {
    for (const d of this.registry.all()) {
      await this.prisma.permission.upsert({
        where: { key: d.key },
        create: { key: d.key, module: d.module, description: d.description, requiresStepUp: d.requiresStepUp ?? false },
        update: { module: d.module, description: d.description, requiresStepUp: d.requiresStepUp ?? false },
      });
    }
  }

  async ensureSystemRoles(): Promise<void> {
    await this.prisma.role.upsert({
      where: { key: OWNER_ROLE },
      create: { key: OWNER_ROLE, name: 'Owner', description: 'Every permission. Cannot be edited.', isSystem: true },
      update: {},
    });
  }

  declaredKeys(): ReadonlySet<string> {
    return new Set(this.registry.all().map((d) => d.key));
  }

  async effective(db: Db, userId: string): Promise<Effective> {
    const rows = await db.userRole.findMany({
      where: { userId, user: { kind: 'staff', status: 'active' } },
      select: { scope: true, role: { select: { key: true, permissions: { select: { permissionKey: true } } } } },
    });
    return computeEffective(rows, this.declaredKeys());
  }

  /** `effective` for many users in one query. A user who is not active staff has no entry in the answer's keys (empty set). */
  async effectiveMany(db: Db, userIds: readonly string[]): Promise<Map<string, Effective>> {
    const rows = await db.userRole.findMany({
      where: { userId: { in: [...userIds] }, user: { kind: 'staff', status: 'active' } },
      select: { userId: true, scope: true, role: { select: { key: true, permissions: { select: { permissionKey: true } } } } },
    });
    const byUser = new Map<string, typeof rows>();
    for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
    const declared = this.declaredKeys();
    return new Map(userIds.map((id) => [id, computeEffective(byUser.get(id) ?? [], declared)]));
  }

  /**
   * What this request may do. For a session: the user's permissions. For an API key (task 8.4): the owner's current
   * permissions intersected with the key's scopes, keeping only API-key-scopable permissions, and never owner status.
   */
  async effectiveFor(db: Db, auth: AuthContext): Promise<Effective> {
    const eff = await this.effective(db, auth.userId);
    if (auth.via !== 'api_key') return eff;
    const keys = [...eff.keys].filter((k) => {
      const def = this.registry.get(k);
      return !!def && auth.scopes.has(k) && def.apiKeyScopable === true && !def.requiresStepUp;
    });
    return { isOwner: false, keys: new Set(keys) };
  }

  /**
   * A second, finer permission checked inside a service (M12): staff only, the permission held. An API key also needs
   * the permission in its scopes and API-key scopable. Only for permissions without step-up: a step-up permission is
   * checked with `authorise`, which also gives the audit actor to record the action with (a programming error here).
   */
  async assertPermission(db: Db, auth: AuthContext | undefined, key: string, now: Date = new Date()): Promise<Effective> {
    if (this.registry.get(key)?.requiresStepUp) throw new AppError('step_up_check_needs_actor', `Check ${key} with AccessService.authorise`);
    return (await this.checkPermission(db, auth, key, now)).eff;
  }

  /**
   * The check for a permission inside a service (M12), with or without step-up, returning the audit actor to record the
   * action with: `actor` marked `stepUp: session_mfa` when the owner's sign-in TOTP check stood in for a fresh code, as
   * AccessGuard does for the route's own permission. A mark already on `actor` (from the route) is kept.
   */
  async authorise<A extends AuditActor>(db: Db, auth: AuthContext | undefined, key: string, actor: A, now: Date = new Date()): Promise<{ eff: Effective; actor: A }> {
    const { eff, stepUp } = await this.checkPermission(db, auth, key, now);
    return { eff, actor: withStepUp(actor, stepUp) };
  }

  /**
   * `authorise` for a use of a permission that needs step-up although the permission as a whole does not (task 21.5: the
   * manifest says when, in `stepUpWhen`). Same rule, window, owner exemption and audit mark as a requiresStepUp permission.
   */
  async authoriseWithStepUp<A extends AuditActor>(db: Db, auth: AuthContext | undefined, key: string, actor: A, now: Date = new Date()): Promise<{ eff: Effective; actor: A }> {
    if (!this.registry.get(key)?.stepUpWhen) throw new AppError('step_up_when_not_declared', `Permission ${key} does not declare stepUpWhen`);
    const { eff, stepUp } = await this.checkPermission(db, auth, key, now, true);
    return { eff, actor: withStepUp(actor, stepUp) };
  }

  /**
   * assertPermission, also saying how step-up was satisfied (`undefined` when the permission needs none), for the audit
   * log. An owner satisfies step-up with the session's sign-in TOTP check except on critical permissions
   * (alwaysFreshStepUp), which need a check in the last 5 minutes like everyone else's. `needsStepUp` asks for step-up on a
   * permission that does not always need it (authoriseWithStepUp).
   */
  async checkPermission(db: Db, auth: AuthContext | undefined, key: string, now: Date = new Date(), needsStepUp = false): Promise<{ eff: Effective; stepUp: StepUpVia | undefined }> {
    const declared = this.registry.get(key);
    if (!declared) throw forbidden('permission_not_declared', 'This action is not available');
    const def = needsStepUp ? { ...declared, requiresStepUp: true } : declared;
    if (!auth || auth.kind !== 'staff') throw forbidden();
    if (auth.via === 'api_key') {
      if (def.requiresStepUp) throw forbidden('api_key_cannot_use_step_up_permission', 'An API key cannot do this; sign in to the panel');
      if (!def.apiKeyScopable || !auth.scopes.has(key)) throw forbidden('api_key_scope_not_allowed', 'This API key does not allow this action');
    }
    const eff = await this.effectiveFor(db, auth);
    if (!eff.keys.has(key)) throw forbidden();
    const via = stepUpSatisfiedBy(def, auth, eff.isOwner, now);
    if (via === null) throw forbidden('step_up_required', 'Confirm with your authenticator code to continue');
    return { eff, stepUp: via === 'not_required' ? undefined : via };
  }

  /**
   * For the panel (GET /auth/staff/session): whether this session's sign-in TOTP check stands in for step-up (an owner
   * with one), and which of the permissions held would ask for an authenticator code right now. Display only: every
   * request is checked by assertPermission.
   */
  stepUpView(auth: AuthContext, eff: Effective, now: Date = new Date()): { stepUpBySession: boolean; freshCodeRequired: string[] } {
    const stepUpBySession = sessionStandsInForStepUp(auth, eff.isOwner);
    const freshCodeRequired = [...eff.keys].filter((k) => {
      const def = this.registry.get(k);
      return !!def && stepUpSatisfiedBy(def, auth, eff.isOwner, now) === null;
    });
    return { stepUpBySession, freshCodeRequired: freshCodeRequired.sort() };
  }

  /**
   * Locks staff user rows in one order (by id) so concurrent admin changes never deadlock; user rows are always locked
   * before the owner role row (assertAnotherOwnerRemains).
   */
  async lockUsers(tx: Prisma.TransactionClient, ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return [];
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ANY(${unique}::uuid[]) ORDER BY id FOR UPDATE`;
    return rows.map((r) => r.id);
  }

  /** Under the actor's lock: the actor is still active staff and still holds `key` (it may have changed since the guard). */
  async lockedActor(tx: Prisma.TransactionClient, actorUserId: string, key: string): Promise<Effective> {
    const actor = await this.effective(tx, actorUserId);
    if (!actor.keys.has(key)) throw forbidden();
    return actor;
  }

  /**
   * G1: an actor may only act on another staff account whose permissions are all within the actor's own, and only an
   * owner acts on an owner. Never on oneself. Locks actor and target (in id order) and re-reads both under the lock.
   */
  async assertCanActOn(tx: Prisma.TransactionClient, actorUserId: string, targetUserId: string, key: string): Promise<{ actor: Effective; target: Effective }> {
    if (actorUserId === targetUserId) throw forbidden('cannot_act_on_self', 'You cannot do this to your own account');
    const locked = await this.lockUsers(tx, [actorUserId, targetUserId]);
    const target = await tx.user.findUnique({ where: { id: targetUserId }, select: { kind: true } });
    if (!locked.includes(targetUserId) || target?.kind !== 'staff') throw notFound();
    const actor = await this.lockedActor(tx, actorUserId, key);
    const targetEff = await this.rolesEffective(tx, targetUserId);
    this.assertCovers(actor, targetEff, 'target');
    return { actor, target: targetEff };
  }

  /** Effective permissions from role rows, whatever the user's status (for targets and role holders). */
  async rolesEffective(tx: Prisma.TransactionClient, userId: string): Promise<Effective> {
    const rows = await tx.userRole.findMany({
      where: { userId },
      select: { scope: true, role: { select: { key: true, permissions: { select: { permissionKey: true } } } } },
    });
    return computeEffective(rows, this.declaredKeys());
  }

  private assertCovers(actor: Effective, other: Effective, who: 'target' | 'holder'): void {
    if (other.isOwner && !actor.isOwner) {
      throw who === 'target' ? forbidden('target_is_owner', 'Only an owner can do this to an owner') : forbidden('role_holder_is_owner', 'An owner holds this role');
    }
    for (const k of other.keys) {
      if (!actor.keys.has(k)) {
        throw who === 'target'
          ? forbidden('target_has_more_permissions', 'This account has permissions you do not have')
          : forbidden('role_holder_has_more_permissions', 'Someone with this role has permissions you do not have');
      }
    }
  }

  /**
   * G1 for a shared role (point 6 of the code review): a non-owner may change a role only if every user holding it has
   * nothing beyond the actor's own permissions. Locks the actor and the holders in id order.
   */
  async assertCanEditRole(tx: Prisma.TransactionClient, actorUserId: string, roleId: string, key: string): Promise<Effective> {
    const holders = await tx.userRole.findMany({ where: { roleId }, select: { userId: true } });
    await this.lockUsers(tx, [actorUserId, ...holders.map((h) => h.userId)]);
    const actor = await this.lockedActor(tx, actorUserId, key);
    if (actor.isOwner) return actor;
    const again = await tx.userRole.findMany({ where: { roleId }, select: { userId: true } });
    for (const h of again) if (h.userId !== actorUserId) this.assertCovers(actor, await this.rolesEffective(tx, h.userId), 'holder');
    return actor;
  }

  /** G1, T9: an actor can only grant or remove roles whose permissions it holds; only an owner touches the owner role. */
  async assertCanHandleRoles(tx: Prisma.TransactionClient, actor: Effective, roleIds: readonly string[]): Promise<void> {
    if (roleIds.length === 0) return;
    const roles = await tx.role.findMany({ where: { id: { in: [...roleIds] } }, select: { id: true, key: true, permissions: { select: { permissionKey: true } } } });
    if (roles.length !== new Set(roleIds).size) throw notFound('role_not_found', 'Role not found');
    for (const r of roles) {
      if (r.key === OWNER_ROLE && !actor.isOwner) throw forbidden('only_owner_assigns_owner', 'Only an owner can assign or remove the owner role');
      for (const p of r.permissions) {
        if (this.registry.get(p.permissionKey) && !actor.keys.has(p.permissionKey)) throw forbidden('role_has_more_permissions', 'This role has permissions you do not have');
      }
    }
  }

  /**
   * T10: before an owner loses the role or is disabled, lock the owner role row (serialising every such change) and
   * make sure another active owner remains.
   */
  async assertAnotherOwnerRemains(tx: Prisma.TransactionClient, leavingUserId: string): Promise<void> {
    const role = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM roles WHERE key = ${OWNER_ROLE} FOR UPDATE`;
    if (role.length === 0) return;
    const remaining = await tx.userRole.count({
      where: { roleId: role[0]!.id, userId: { not: leavingUserId }, user: { status: 'active' } },
    });
    if (remaining === 0) throw conflict('last_owner', 'There must always be at least one active owner');
  }

  async isOwner(db: Db, userId: string): Promise<boolean> {
    return (await this.effective(db, userId)).isOwner;
  }
}
