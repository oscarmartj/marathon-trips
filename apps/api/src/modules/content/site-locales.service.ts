import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { SITE_DEFAULT_LOCALE, SITE_LOCALES, canonicalSiteLocales, type SiteLocale, type UpdateSiteLocales } from '@mt/shared';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { AuditActor, AuditService } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { SettingsService } from '../../platform/flags/flags.service';
import { CONTENT_PERMISSIONS } from './manifest';
import { orConflict, versionConflict } from './support';

/**
 * Task 12.1: the languages the public site serves. `internal`, so the generic settings routes neither list nor change it
 * (they only need platform.setting.manage, without step-up); it has its own routes and permission instead.
 */
export const SITE_LOCALES_SETTING = 'site.enabledLocales';
export const SITE_LOCALES_AUDIT_ACTION = 'content.locales.updated';

const storedSchema = z.strictObject({ locales: z.array(z.enum(SITE_LOCALES)).min(1) });

const LOCALE_NAMES: Record<SiteLocale, string> = { 'en-AU': 'English (Australia)', 'es-ES': 'Spanish (Spain)' };

export function defineSiteLocalesSetting(settings: SettingsService): void {
  settings.define(SITE_LOCALES_SETTING, storedSchema, 1, { internal: true, description: 'Languages the public site serves (changed in the panel by an owner with step-up)' });
}

/** A stored value read leniently: never throws, keeps only tags defined in code, the default always first. */
export function readStoredLocales(value: unknown): { locales: SiteLocale[]; clean: boolean } {
  const parsed = storedSchema.safeParse(value);
  if (parsed.success) {
    const locales = canonicalSiteLocales(parsed.data.locales);
    return { locales, clean: locales.length === parsed.data.locales.length && parsed.data.locales.includes(SITE_DEFAULT_LOCALE) };
  }
  const raw = value && typeof value === 'object' && Array.isArray((value as { locales?: unknown }).locales) ? (value as { locales: unknown[] }).locales : [];
  return { locales: canonicalSiteLocales(raw), clean: false };
}

@Injectable()
export class SiteLocalesService {
  private readonly logger = new Logger('SiteLocales');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  /** What the public site serves. No row: the default language only. */
  async current(): Promise<SiteLocale[]> {
    const row = await this.prisma.setting.findUnique({ where: { key: SITE_LOCALES_SETTING }, select: { value: true } });
    if (!row) return [SITE_DEFAULT_LOCALE];
    const { locales, clean } = readStoredLocales(row.value);
    if (!clean) this.logger.warn(`${SITE_LOCALES_SETTING} holds a value the code no longer accepts; serving the languages it still knows`);
    return locales;
  }

  async publicView() {
    return { defaultLocale: SITE_DEFAULT_LOCALE, locales: await this.current() };
  }

  /** The panel's view: state, version and the last change (from the audit log, the record of who changed it). */
  async adminView(auth: AuthContext) {
    const row = await this.prisma.setting.findUnique({ where: { key: SITE_LOCALES_SETTING }, select: { id: true, version: true } });
    const locales = await this.current();
    const last = row
      ? await this.prisma.auditLog.findFirst({ where: { entityType: 'Setting', entityId: row.id, action: SITE_LOCALES_AUDIT_ACTION }, orderBy: { occurredAt: 'desc' }, select: { actorId: true, occurredAt: true } })
      : null;
    const by = last?.actorId ? await this.prisma.user.findUnique({ where: { id: last.actorId }, select: { email: true } }) : null;
    const eff = await this.access.effectiveFor(this.prisma, auth);
    return {
      defaultLocale: SITE_DEFAULT_LOCALE,
      locales,
      registered: SITE_LOCALES.map((tag) => ({ tag, name: LOCALE_NAMES[tag], enabled: locales.includes(tag), alwaysOn: tag === SITE_DEFAULT_LOCALE })),
      version: row?.version ?? 0,
      changedAt: last?.occurredAt.toISOString() ?? null,
      changedBy: by ? { email: by.email } : null,
      canManage: eff.isOwner || eff.keys.has(CONTENT_PERMISSIONS.localeManage),
    };
  }

  /**
   * Optimistic lock on the setting's version, audited before and after with the reason. The same list as stored is a
   * no-op that answers with the current version whatever version was sent, so a retry after a successful change is a 200.
   */
  async update(actor: AuditActor, input: UpdateSiteLocales): Promise<{ locales: SiteLocale[]; version: number }> {
    const next = canonicalSiteLocales(input.locales);
    return orConflict('version_conflict', 'Someone else changed this. Reload and try again.', () =>
      this.prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ id: string; value: unknown; version: number }>>`SELECT id, value, version FROM settings WHERE key = ${SITE_LOCALES_SETTING} FOR UPDATE`;
        const before = row ? readStoredLocales(row.value).locales : [SITE_DEFAULT_LOCALE];
        const version = row?.version ?? 0;
        if (row && before.join(',') === next.join(',')) return { locales: before, version };
        if (version !== input.version) throw versionConflict();
        const value = { locales: next };
        let id: string;
        if (row) {
          const updated = await tx.setting.updateMany({ where: { id: row.id, version }, data: { value, schemaVersion: 1, version: { increment: 1 } } });
          if (updated.count !== 1) throw versionConflict();
          id = row.id;
        } else {
          id = (await tx.setting.create({ data: { key: SITE_LOCALES_SETTING, value, schemaVersion: 1, version: 1 }, select: { id: true } })).id;
        }
        await this.audit.record(tx, {
          actor, action: SITE_LOCALES_AUDIT_ACTION, entityType: 'Setting', entityId: id, reason: input.reason,
          before: { value: row ? { locales: before } : null }, after: { value },
        });
        return { locales: next, version: version + 1 };
      }),
    );
  }
}
