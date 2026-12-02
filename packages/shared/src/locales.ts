/**
 * Task 12.1: the languages defined in code, the single list both the API (which language the switch may turn on) and the
 * web app (which catalogues exist) read. No imports, so the web proxy can use it without pulling in zod.
 *
 * Adding a language here also needs `apps/web/messages/<tag>.json` and its entry in the web catalogue map
 * (`apps/web/src/lib/i18n.ts`, typed by this list, so forgetting it fails the build). Switching it on for the public site
 * is then done in the panel (`/admin/settings/languages`).
 */
export const SITE_DEFAULT_LOCALE = 'en-AU' as const;
export const SITE_LOCALES = ['en-AU', 'es-ES'] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];

export const isSiteLocale = (value: unknown): value is SiteLocale => typeof value === 'string' && (SITE_LOCALES as readonly string[]).includes(value);

/** Registered tags only, each once, the default always first, then in `SITE_LOCALES` order. */
export function canonicalSiteLocales(values: readonly unknown[]): SiteLocale[] {
  const named = values.filter(isSiteLocale);
  return [SITE_DEFAULT_LOCALE, ...SITE_LOCALES.filter((l) => l !== SITE_DEFAULT_LOCALE && named.includes(l))];
}
