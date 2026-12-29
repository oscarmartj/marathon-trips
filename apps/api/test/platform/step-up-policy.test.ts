import { describe, expect, it } from 'vitest';
import { AccessService, OWNER_ROLE, STEP_UP_WINDOW_MS, stepUpSatisfiedBy } from '../../src/platform/access/access.service';
import type { AuthContext } from '../../src/platform/access/auth-context';
import { PERMISSIONS, PermissionRegistry, type PermissionDef } from '../../src/platform/access/permissions';
import type { PrismaService } from '../../src/platform/database/prisma.service';
import { ApiError } from '../../src/platform/http/api-error';

// Task fix-owner-step-up (decision of 2026-12-06): an owner's sign-in TOTP check satisfies step-up for the life of the
// session, except on critical permissions (alwaysFreshStepUp); everyone else keeps the 5-minute window; API keys never pass.

const NOW = new Date('2026-12-06T10:00:00.000Z');
const STALE = new Date(NOW.getTime() - 60 * 60_000); // signed in an hour ago
const FRESH = new Date(NOW.getTime() - 60_000);
const EDGE = new Date(NOW.getTime() - STEP_UP_WINDOW_MS);
const JUST_OUT = new Date(NOW.getTime() - STEP_UP_WINDOW_MS - 1);
const FUTURE = new Date(NOW.getTime() + 10 * 60_000); // a clock that ran ahead when the check was stored

const NORMAL = 'test.thing.publish';
const CRITICAL = 'test.thing.erase';
const PLAIN = 'test.thing.read';

/** A staff session: its last TOTP check, and the one it signed in with (null after a recovery-code sign-in). */
const session = (mfaVerifiedAt: Date | null, signInTotpAt: Date | null = mfaVerifiedAt): AuthContext => ({ via: 'session', kind: 'staff', userId: 'u1', sessionId: 's1', mfaVerifiedAt, signInTotpAt });
const apiKey = (scopes: string[]): AuthContext => ({
  via: 'api_key', kind: 'staff', userId: 'u1', sessionId: null, mfaVerifiedAt: null, signInTotpAt: null, apiKeyId: 'k1', scopes: new Set(scopes),
});

function registry(): PermissionRegistry {
  const r = new PermissionRegistry();
  r.register([
    { key: NORMAL, module: 'test', description: 'normal step-up', requiresStepUp: true },
    { key: CRITICAL, module: 'test', description: 'critical step-up', requiresStepUp: true, alwaysFreshStepUp: true },
    { key: PLAIN, module: 'test', description: 'no step-up', apiKeyScopable: true },
  ]);
  return r;
}

/** An AccessService whose role rows come from `roles()` on every call, as the database would answer per request. */
function service(roles: () => Array<{ key: string; permissions: string[] }>): AccessService & { db: PrismaService } {
  const db = {
    userRole: {
      findMany: async () => roles().map((r) => ({ scope: null, role: { key: r.key, permissions: r.permissions.map((permissionKey) => ({ permissionKey })) } })),
    },
  } as unknown as PrismaService;
  return Object.assign(new AccessService(db, registry()), { db });
}

const OWNER = [{ key: OWNER_ROLE, permissions: [] }];
const EDITOR = [{ key: 'editor', permissions: [NORMAL, CRITICAL, PLAIN] }];

async function outcome(svc: AccessService & { db: PrismaService }, auth: AuthContext, key: string): Promise<string> {
  try {
    const r = await svc.checkPermission(svc.db, auth, key, NOW);
    return `allowed:${r.stepUp ?? 'none'}`;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}

describe('stepUpSatisfiedBy (pure rule)', () => {
  const normal = { requiresStepUp: true, alwaysFreshStepUp: false };
  const critical = { requiresStepUp: true, alwaysFreshStepUp: true };
  const none = { requiresStepUp: false, alwaysFreshStepUp: false };
  it.each([
    ['no step-up needed', none, session(null), false, 'not_required'],
    ['owner + not critical + stale sign-in check', normal, session(STALE), true, 'session_mfa'],
    ['owner + critical + stale', critical, session(STALE), true, null],
    ['owner + critical + fresh', critical, session(FRESH), true, 'fresh_code'],
    ['owner + not critical + fresh (fresh wins, for the audit)', normal, session(FRESH), true, 'fresh_code'],
    ['owner + critical + exactly 5 minutes', critical, session(EDGE), true, 'fresh_code'],
    ['owner + critical + 5 minutes and 1 ms', critical, session(JUST_OUT), true, null],
    ['non-owner + stale', normal, session(STALE), false, null],
    ['non-owner + just out of the window', normal, session(JUST_OUT), false, null],
    ['non-owner + fresh', normal, session(FRESH), false, 'fresh_code'],
    ['non-owner + critical + fresh', critical, session(FRESH), false, 'fresh_code'],
    ['owner whose session never passed a TOTP check (recovery code)', normal, session(null), true, null],
    ['owner, recovery-code sign-in, TOTP step-up 6 minutes ago', normal, session(STALE, null), true, null],
    ['owner, recovery-code sign-in, TOTP step-up just now (a fresh code, nothing more)', normal, session(FRESH, null), true, 'fresh_code'],
    ['owner, TOTP sign-in, later step-up also stale', normal, session(JUST_OUT, STALE), true, 'session_mfa'],
    // Clock skew: a check stamped in the future is read as a fresh code (the comparison is unchanged from before this task),
    // so it is never an exemption of its own: always 'fresh_code' (audited unmarked), never 'session_mfa', whoever the user is.
    ['future check, owner + not critical', normal, session(FUTURE), true, 'fresh_code'],
    ['future check, owner + critical', critical, session(FUTURE), true, 'fresh_code'],
    ['future check, non-owner', normal, session(FUTURE), false, 'fresh_code'],
    ['future check, owner after a recovery-code sign-in', normal, session(FUTURE, null), true, 'fresh_code'],
    ['API key, even marked as owner', normal, apiKey([]), true, null],
  ] as const)('%s', (_name, def, auth, isOwner, expected) => {
    expect(stepUpSatisfiedBy(def, auth, isOwner, NOW)).toBe(expected);
  });
});

describe('AccessService.checkPermission (roles read per request)', () => {
  it.each([
    ['owner + not critical + stale → allowed by the session check', OWNER, session(STALE), NORMAL, 'allowed:session_mfa'],
    ['owner + critical + stale → step_up_required', OWNER, session(STALE), CRITICAL, 'step_up_required'],
    ['owner + critical + fresh → allowed', OWNER, session(FRESH), CRITICAL, 'allowed:fresh_code'],
    ['non-owner + step-up + stale → step_up_required', EDITOR, session(STALE), NORMAL, 'step_up_required'],
    ['non-owner + critical + stale → step_up_required', EDITOR, session(STALE), CRITICAL, 'step_up_required'],
    ['non-owner + fresh → allowed', EDITOR, session(FRESH), NORMAL, 'allowed:fresh_code'],
    ['owner without a TOTP check in the session → step_up_required', OWNER, session(null), NORMAL, 'step_up_required'],
    ['owner + no step-up permission → allowed, nothing to record', OWNER, session(null), PLAIN, 'allowed:none'],
    ['API key on a step-up permission → refused as before', OWNER, apiKey([NORMAL]), NORMAL, 'api_key_cannot_use_step_up_permission'],
    ['API key on a critical permission → refused as before', OWNER, apiKey([CRITICAL]), CRITICAL, 'api_key_cannot_use_step_up_permission'],
  ])('%s', async (_name, roles, auth, key, expected) => {
    expect(await outcome(service(() => roles), auth, key)).toBe(expected);
  });

  it('losing the owner role mid-session ends the exemption on the next request', async () => {
    let roles = [...OWNER, ...EDITOR];
    const svc = service(() => roles);
    const auth = session(STALE);
    expect(await outcome(svc, auth, NORMAL)).toBe('allowed:session_mfa');
    roles = EDITOR; // the owner role is removed; the session (and its sign-in check) stays the same
    expect(await outcome(svc, auth, NORMAL)).toBe('step_up_required');
  });

  it('assertPermission is for permissions without step-up; a step-up permission must go through authorise (programming error)', async () => {
    const svc = service(() => OWNER);
    expect((await svc.assertPermission(svc.db, session(STALE), PLAIN, NOW)).isOwner).toBe(true);
    await expect(svc.assertPermission(svc.db, session(STALE), NORMAL, NOW)).rejects.toMatchObject({ code: 'step_up_check_needs_actor' });
    await expect(svc.assertPermission(svc.db, session(FRESH), CRITICAL, NOW)).rejects.toMatchObject({ code: 'step_up_check_needs_actor' });
  });

  it('authorise: the audit actor is marked session_mfa only when the sign-in check stood in for a fresh code', async () => {
    const actor = { type: 'staff' as const, id: 'u1', sessionId: 's1', requestId: 'r1' };
    const owner = service(() => OWNER);
    expect((await owner.authorise(owner.db, session(STALE), NORMAL, actor, NOW)).actor).toEqual({ ...actor, stepUp: 'session_mfa' });
    expect((await owner.authorise(owner.db, session(FRESH), NORMAL, actor, NOW)).actor).toEqual(actor);
    expect((await owner.authorise(owner.db, session(STALE), PLAIN, actor, NOW)).actor).toEqual(actor);
    // A mark the route already put on the actor is kept.
    expect((await owner.authorise(owner.db, session(FRESH), NORMAL, { ...actor, stepUp: 'session_mfa' as const }, NOW)).actor.stepUp).toBe('session_mfa');
    await expect(owner.authorise(owner.db, session(STALE), CRITICAL, actor, NOW)).rejects.toMatchObject({ code: 'step_up_required' });
    await expect(owner.authorise(owner.db, session(STALE, null), NORMAL, actor, NOW)).rejects.toMatchObject({ code: 'step_up_required' });
  });

  it('authoriseWithStepUp (task 21.5): step-up for one use of a permission that declares stepUpWhen, by the same rule as the rest', async () => {
    const SOMETIMES = 'test.thing.move';
    const make = (roles: Array<{ key: string; permissions: string[] }>) => {
      const svc = service(() => roles);
      (svc as unknown as { registry: PermissionRegistry }).registry.register([{ key: SOMETIMES, module: 'test', description: 'x', stepUpWhen: 'it leaves' }]);
      return svc;
    };
    const actor = { type: 'staff' as const, id: 'u1', sessionId: 's1', requestId: 'r1' };
    const holder = make([{ key: 'editor', permissions: [SOMETIMES, PLAIN] }]);
    const ask = (svc: typeof holder, auth: AuthContext, key = SOMETIMES) => svc.authoriseWithStepUp(svc.db, auth, key, actor, NOW);
    await expect(ask(holder, session(STALE))).rejects.toMatchObject({ code: 'step_up_required' });
    await expect(ask(holder, session(JUST_OUT))).rejects.toMatchObject({ code: 'step_up_required' });
    expect((await ask(holder, session(FRESH))).actor).toEqual(actor);
    // The other uses of the permission are as before: no code asked for.
    expect((await holder.assertPermission(holder.db, session(STALE), SOMETIMES, NOW)).keys.has(SOMETIMES)).toBe(true);
    await expect(ask(make(EDITOR), session(FRESH))).rejects.toMatchObject({ code: 'forbidden' }); // a code is no substitute for the permission
    await expect(ask(holder, apiKey([SOMETIMES]))).rejects.toMatchObject({ code: 'api_key_cannot_use_step_up_permission' });
    const owner = make(OWNER);
    expect((await ask(owner, session(STALE))).actor).toEqual({ ...actor, stepUp: 'session_mfa' });
    await expect(ask(owner, session(STALE, null))).rejects.toMatchObject({ code: 'step_up_required' });
    // Asking for it on a permission whose manifest does not say when is a programming error.
    await expect(ask(holder, session(FRESH), PLAIN)).rejects.toMatchObject({ code: 'step_up_when_not_declared' });
  });

  it('stepUpView: what the panel is told matches what checkPermission would answer', async () => {
    const view = async (roles: Array<{ key: string; permissions: string[] }>, mfa: Date | null) => {
      const svc = service(() => roles);
      const v = svc.stepUpView(session(mfa), await svc.effective(svc.db, 'u1'), NOW);
      // The registry also holds the platform's own permissions (the owner has them all); each listed key must be one
      // that checkPermission refuses right now, and each refused one must be listed.
      for (const key of v.freshCodeRequired) expect(await outcome(svc, session(mfa), key)).toBe('step_up_required');
      return v;
    };
    expect(await view(OWNER, STALE)).toEqual({
      stepUpBySession: true, freshCodeRequired: [PERMISSIONS.roleManage, PERMISSIONS.userManage, CRITICAL].sort(),
    });
    expect(await view(OWNER, FRESH)).toEqual({ stepUpBySession: true, freshCodeRequired: [] });
    expect((await view(OWNER, null)).stepUpBySession).toBe(false);
    // Recovery-code sign-in followed by a TOTP step-up: never the session-long exemption.
    const recovered = service(() => OWNER);
    expect(recovered.stepUpView(session(STALE, null), await recovered.effective(recovered.db, 'u1'), NOW).stepUpBySession).toBe(false);
    expect((await view(OWNER, null)).freshCodeRequired).toEqual(expect.arrayContaining([CRITICAL, NORMAL, PERMISSIONS.settingManageFinancial]));
    expect(await view(EDITOR, STALE)).toEqual({ stepUpBySession: false, freshCodeRequired: [CRITICAL, NORMAL].sort() });
  });
});

describe('PermissionRegistry: alwaysFreshStepUp', () => {
  it('refuses a critical permission that does not require step-up', () => {
    const r = new PermissionRegistry();
    const bad: PermissionDef = { key: 'test.thing.wrong', module: 'test', description: 'x', alwaysFreshStepUp: true };
    expect(() => r.register([bad])).toThrow(/alwaysFreshStepUp/);
  });

  it('refuses stepUpWhen on a permission that always needs step-up or can be an API key scope', () => {
    const base = { key: 'test.thing.move', module: 'test', description: 'x', stepUpWhen: 'it leaves' };
    expect(() => new PermissionRegistry().register([{ ...base, requiresStepUp: true }])).toThrow(/stepUpWhen/);
    expect(() => new PermissionRegistry().register([{ ...base, apiKeyScopable: true }])).toThrow(/stepUpWhen/);
    expect(() => new PermissionRegistry().register([base])).not.toThrow();
  });

  it('defaults to false and keeps the platform critical keys', () => {
    const r = registry();
    expect(r.get(NORMAL)?.alwaysFreshStepUp).toBe(false);
    expect(r.get(PERMISSIONS.userManage)?.alwaysFreshStepUp).toBe(true);
    expect(r.get(PERMISSIONS.roleManage)?.alwaysFreshStepUp).toBe(true);
    expect(r.get(PERMISSIONS.settingManageFinancial)?.alwaysFreshStepUp).toBe(false);
  });
});
