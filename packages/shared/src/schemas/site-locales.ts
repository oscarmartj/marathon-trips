import { z } from 'zod';
import { SITE_DEFAULT_LOCALE, SITE_LOCALES } from '../locales';
import { versionSchema } from './catalogue';

/**
 * Task 12.1: the languages the public site serves, changed by an owner with step-up. Every tag must be defined in code,
 * each once, and the default language is always on. The reason is required: switching a language is a public change.
 */
export const updateSiteLocalesSchema = z
  .strictObject({
    locales: z.array(z.string()).min(1).max(10),
    version: versionSchema,
    reason: z.string().trim().min(3).max(500),
  })
  .superRefine((v, ctx) => {
    const known = SITE_LOCALES as readonly string[];
    v.locales.forEach((l, i) => {
      if (!known.includes(l)) ctx.addIssue({ code: 'custom', path: ['locales', i], message: 'This language is not defined in the code' });
    });
    if (new Set(v.locales).size !== v.locales.length) ctx.addIssue({ code: 'custom', path: ['locales'], message: 'A language is listed twice' });
    if (!v.locales.includes(SITE_DEFAULT_LOCALE)) ctx.addIssue({ code: 'custom', path: ['locales'], message: `${SITE_DEFAULT_LOCALE} is always served` });
  });
export type UpdateSiteLocales = z.infer<typeof updateSiteLocalesSchema>;
