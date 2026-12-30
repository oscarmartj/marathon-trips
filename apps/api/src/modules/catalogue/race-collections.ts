import { LEAVING_SOON_DAYS, LEAVING_SOON_SLUG } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { NO_CLAIMS, withoutClaims } from '../../platform/claims';

/**
 * Task 17.3 (plan docs/plans/17.3-race-collections.md): pure helpers for race collections. The automatic collection
 * "Leaving soon" has no row: a race is in it when a visible edition with a confirmed date starts today or within
 * LEAVING_SOON_DAYS days. Staff cannot add or remove races by hand.
 */

type Localised = Record<string, string>;

export const LEAVING_SOON = {
  slug: LEAVING_SOON_SLUG,
  name: { 'en-AU': 'Leaving soon', 'es-ES': 'Salen pronto' } satisfies Localised,
  description: { 'en-AU': `Races starting in the next ${LEAVING_SOON_DAYS} days.`, 'es-ES': `Carreras que empiezan en los próximos ${LEAVING_SOON_DAYS} días.` } satisfies Localised,
} as const;

const DAY_MS = 86_400_000;
/** Midnight UTC of the given instant, the same shape as the date columns. */
export const startOfDay = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** Races with a visible, confirmed-date edition starting from today to `LEAVING_SOON_DAYS` days ahead. */
export function leavingSoonWhere(now: Date): Prisma.RaceWhereInput {
  const from = startOfDay(now);
  const to = new Date(from.getTime() + LEAVING_SOON_DAYS * DAY_MS);
  return { editions: { some: { status: { not: 'draft' }, dateStatus: 'confirmed', startDate: { gte: from, lte: to } } } };
}

/** The race filter for a public collection slug: the automatic one, or a published, managed one. */
export function collectionWhere(slug: string, now: Date): Prisma.RaceWhereInput {
  if (slug === LEAVING_SOON_SLUG) return leavingSoonWhere(now);
  return { collections: { some: { collection: { slug, published: true } } } };
}

/** A name or description for the public API: no claim wording, only the site's languages. */
export const publicText = (v: unknown): Localised => withoutClaims(v, NO_CLAIMS);
/** True when a name still has its en-AU text after cleaning (a collection without it is not shown). */
export const hasName = (v: Localised): boolean => typeof v['en-AU'] === 'string' && v['en-AU'].trim().length > 0;

export interface PublicCollection {
  slug: string;
  name: Localised;
  description: Localised;
  automatic: boolean;
  raceCount: number;
}
