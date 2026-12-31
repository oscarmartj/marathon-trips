import { Injectable } from '@nestjs/common';
import { AppError } from '../errors/safe-error';

export interface PermissionDef {
  /** <module>.<resource>.<action> (plan 1.5). */
  key: string;
  module: string;
  description: string;
  /** A TOTP check in the last 5 minutes is required to use it (plan 4.2, 4.3). */
  requiresStepUp?: boolean;
  /**
   * Critical (decision of 2026-12-06, task fix-owner-step-up): even an owner needs a TOTP check in the last 5 minutes.
   * Without it, an owner whose session passed a TOTP check at sign-in satisfies step-up for the life of the session.
   * Only with requiresStepUp. Kept to a short list: staff accounts, roles and API keys; payment gateway accounts and
   * their credentials; where money goes (bank transfer and PayID payee details, the destination of a manual refund);
   * erasing a customer's personal data. The exact list is pinned by critical_permissions_are_exactly_the_declared_list.
   */
  alwaysFreshStepUp?: boolean;
  /**
   * Task 21.5: only some uses of this permission need step-up, depending on what is asked for; this says which, in words
   * that complete "Needs an authenticator check when ...". The service that knows checks it with
   * AccessService.authoriseWithStepUp. Never together with requiresStepUp (every use needs it) nor apiKeyScopable (a key
   * never passes step-up). `every_conditional_step_up_is_enforced` has a case for each of these.
   */
  stepUpWhen?: string;
  /**
   * May be a scope of an API key (task 8.4). Off unless a manifest says so; never together with requiresStepUp, and
   * never for platform, access, audit or integrations permissions.
   */
  apiKeyScopable?: boolean;
}

/** Modules whose permissions never become API key scopes: they change access, settings or integrations, or reveal them. */
const NEVER_SCOPABLE = /^(platform|access|audit|integrations)\./;

const KEY = /^[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*$/;

export const PERMISSIONS = {
  roleRead: 'access.role.read',
  roleManage: 'access.role.manage',
  userRead: 'access.user.read',
  userManage: 'access.user.manage',
  auditRead: 'audit.log.read',
  flagRead: 'platform.flag.read',
  flagManage: 'platform.flag.manage',
  settingRead: 'platform.setting.read',
  settingManage: 'platform.setting.manage',
  settingManageFinancial: 'platform.setting.manageFinancial',
  systemRead: 'platform.system.read',
  mailResend: 'platform.mail.resend',
} as const;

/** The platform's own permissions (task 0.3). Business modules declare theirs in their manifest. */
export const PLATFORM_PERMISSIONS: readonly PermissionDef[] = [
  { key: PERMISSIONS.roleRead, module: 'access', description: 'See roles and their permissions' },
  { key: PERMISSIONS.roleManage, module: 'access', description: 'Create roles and change their permissions', requiresStepUp: true, alwaysFreshStepUp: true },
  { key: PERMISSIONS.userRead, module: 'access', description: 'See staff accounts and their roles' },
  { key: PERMISSIONS.userManage, module: 'access', description: 'Create, disable, reset and assign roles to staff accounts', requiresStepUp: true, alwaysFreshStepUp: true },
  { key: PERMISSIONS.auditRead, module: 'audit', description: 'Read the audit log (without personal values)' },
  { key: PERMISSIONS.flagRead, module: 'platform', description: 'See feature flags' },
  { key: PERMISSIONS.flagManage, module: 'platform', description: 'Switch feature flags on and off' },
  { key: PERMISSIONS.settingRead, module: 'platform', description: 'See business settings' },
  { key: PERMISSIONS.settingManage, module: 'platform', description: 'Change business settings' },
  { key: PERMISSIONS.settingManageFinancial, module: 'platform', description: 'Change settings that affect money (currency, GST)', requiresStepUp: true },
  { key: PERMISSIONS.systemRead, module: 'platform', description: 'See the system monitor: queues, mail, events, backups (counts and ages, no personal data), and the full API document' },
  { key: PERMISSIONS.mailResend, module: 'platform', description: 'See emails that failed or expired, and send a failed one again' },
];

/** Every permission declared in code; synchronised to the Permission table at start-up. */
@Injectable()
export class PermissionRegistry {
  private readonly defs = new Map<string, PermissionDef>();

  constructor() {
    this.register(PLATFORM_PERMISSIONS);
  }

  register(defs: readonly PermissionDef[]): void {
    for (const d of defs) {
      if (!KEY.test(d.key)) throw new AppError('permission_bad_key', `Permission ${d.key} must be <module>.<resource>.<action>`);
      if (this.defs.has(d.key)) throw new AppError('permission_duplicate', `Permission ${d.key} is declared twice`);
      if (d.apiKeyScopable && (d.requiresStepUp || NEVER_SCOPABLE.test(d.key))) {
        throw new AppError('permission_not_scopable', `Permission ${d.key} cannot be an API key scope`);
      }
      if (d.stepUpWhen !== undefined && (d.requiresStepUp || d.apiKeyScopable)) {
        throw new AppError('permission_step_up_when_conflict', `Permission ${d.key} cannot have stepUpWhen with requiresStepUp or apiKeyScopable`);
      }
      if (d.alwaysFreshStepUp && !d.requiresStepUp) {
        throw new AppError('permission_fresh_without_step_up', `Permission ${d.key} cannot be alwaysFreshStepUp without requiresStepUp`);
      }
      this.defs.set(d.key, { ...d, requiresStepUp: d.requiresStepUp ?? false, alwaysFreshStepUp: d.alwaysFreshStepUp ?? false, apiKeyScopable: d.apiKeyScopable ?? false });
    }
  }

  get(key: string): PermissionDef | undefined {
    return this.defs.get(key);
  }

  all(): PermissionDef[] {
    return [...this.defs.values()];
  }
}
