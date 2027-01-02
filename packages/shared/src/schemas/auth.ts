import { z } from 'zod';

// Request bodies of the auth and admin-access routes (task 0.3), shared by the API (validation) and the web app.
// Strict objects: an unknown field is a 422, so a one-time token can only ever travel in the documented field.

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const oneTimeTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const totpCodeSchema = z.string().regex(/^\d{6}$/);
export const recoveryCodeSchema = z.string().trim().min(16).max(24);
export const passwordSchema = z.string().min(12).max(256);
export const reasonSchema = z.string().trim().min(1).max(500).optional();
export const roleKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

export const staffSignInSchema = z.strictObject({ email: emailSchema, password: z.string().min(1).max(256) });
export const staffMfaSchema = z.union([z.strictObject({ code: totpCodeSchema }), z.strictObject({ recoveryCode: recoveryCodeSchema })]);
export const stepUpSchema = z.strictObject({ code: totpCodeSchema });
export const tokenBodySchema = z.strictObject({ token: oneTimeTokenSchema });
export const enrolmentCompleteSchema = z.strictObject({ token: oneTimeTokenSchema, password: passwordSchema, code: totpCodeSchema });
export const magicLinkRequestSchema = z.strictObject({ email: emailSchema });

// Task 10.3: customers' optional second factor and step-up.
export const emailStepUpCodeSchema = z.string().regex(/^\d{6}$/);
/** A customer's second sign-in step: an authenticator code or a recovery code (same shape as staff). */
export const customerMfaSchema = staffMfaSchema;
/** Exactly one of an emailed code, an authenticator code or a recovery code. */
export const customerStepUpSchema = z.union([
  z.strictObject({ emailCode: emailStepUpCodeSchema }),
  z.strictObject({ code: totpCodeSchema }),
  z.strictObject({ recoveryCode: recoveryCodeSchema }),
]);
export const twoFactorConfirmSchema = z.strictObject({ code: totpCodeSchema });

export const createStaffSchema = z.strictObject({ email: emailSchema, roleKeys: z.array(roleKeySchema).max(20).default([]), reason: reasonSchema });
/** `scope` is accepted only to be refused with 422 until scoped access exists (plan 4.3). */
export const setStaffRolesSchema = z.strictObject({ roleKeys: z.array(roleKeySchema).max(20), scope: z.unknown().optional(), reason: reasonSchema });
export const staffActionSchema = z.strictObject({ reason: reasonSchema });

export const createRoleSchema = z.strictObject({ key: roleKeySchema, name: z.string().trim().min(1).max(80), description: z.string().trim().max(500).default(''), reason: reasonSchema });
export const setRolePermissionsSchema = z.strictObject({ permissionKeys: z.array(z.string().max(100)).max(500), version: z.number().int().min(0), reason: reasonSchema });

export const setFlagSchema = z.strictObject({ enabled: z.boolean(), reason: reasonSchema });

/** Task 23.7: a switch a live site needs that is off (GET /admin/flags/needed-for-live). */
export interface LiveSiteSwitch {
  key: string;
  reason: string;
}
export const setSettingSchema = z.strictObject({ value: z.unknown(), version: z.number().int().min(0), reason: reasonSchema });

/** Most rows one page of the history route returns (task 11.3); asking for more is a 422, never a silent clamp. */
export const AUDIT_PAGE_MAX = 50;
export const auditQuerySchema = z.strictObject({
  entityType: z.string().regex(/^[A-Za-z]{1,60}$/),
  entityId: z.uuid(),
  limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).default(AUDIT_PAGE_MAX),
  /** Opaque: the `nextCursor` of the previous page. */
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional(),
});

/** One page of `GET /admin/audit` (task 11.3). `nextCursor` is null on the last page. */
export interface AuditHistoryPage {
  items: Array<{ id: string; occurredAt: string; actorType: string; actorId: string | null; action: string; changes: unknown }>;
  nextCursor: string | null;
}

export type StaffSignIn = z.infer<typeof staffSignInSchema>;

// ---- Task 10.3: what the security and session routes answer (the web shows these; it never works anything out). ----

export const DEVICE_BROWSERS = ['edge', 'chrome', 'firefox', 'safari', 'samsung', 'opera', 'other'] as const;
export const DEVICE_SYSTEMS = ['windows', 'macos', 'ios', 'android', 'chromeos', 'linux', 'other'] as const;
export type DeviceBrowser = (typeof DEVICE_BROWSERS)[number];
export type DeviceSystem = (typeof DEVICE_SYSTEMS)[number];

export interface SessionListItem {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  browser: DeviceBrowser;
  os: DeviceSystem;
}

export interface SessionList {
  items: SessionListItem[];
  total: number;
}

export interface AccountSecurityView {
  twoFactor: {
    /** The customer may turn it on (flag on), or already has it. */
    available: boolean;
    enabled: boolean;
    enabledAt: string | null;
    recoveryCodesLeft: number;
    /** A console reset is scheduled for this instant; signing in with the second factor cancels it. */
    resetScheduledFor: string | null;
  };
  stepUp: {
    /** What a one-factor check asks for: the authenticator when two-step verification is on, otherwise an emailed code. */
    needs: 'email_code' | 'second_factor';
    emailValidUntil: string | null;
    secondFactorValidUntil: string | null;
  };
}
