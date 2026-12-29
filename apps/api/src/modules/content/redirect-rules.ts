import { isReservedRedirectSource, parseRedirectTarget, raceSlugOfSource } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';

/** Only these races have a page on the public site: published, not demo, not deleted (same rule as the public catalogue). */
export const PUBLIC_RACE = { status: 'published', isDemo: false, deletedAt: null } satisfies Prisma.RaceWhereInput;

/** Why a stored redirect does nothing: it breaks the shared rule (task 21.5), or a public race now has its old address. */
export type NotApplied = 'path_reserved' | 'target_not_allowed' | 'race_exists';

/**
 * The redirects with why each is not applied, or null. The races are looked up once for the whole list, and not at all when
 * no redirect starts from a race address.
 */
export async function withNotApplied<R extends { fromPath: string; toPath: string }>(db: Pick<Prisma.TransactionClient, 'race'>, rows: readonly R[]): Promise<Array<R & { notApplied: NotApplied | null }>> {
  const slugs = [...new Set(rows.map((r) => raceSlugOfSource(r.fromPath)).filter((s) => s !== null))];
  const races = slugs.length === 0 ? [] : await db.race.findMany({ where: { slug: { in: slugs }, ...PUBLIC_RACE }, select: { slug: true } });
  const taken = new Set(races.map((r) => r.slug));
  const why = (r: R): NotApplied | null => {
    if (isReservedRedirectSource(r.fromPath)) return 'path_reserved';
    if (parseRedirectTarget(r.toPath) === null) return 'target_not_allowed';
    const slug = raceSlugOfSource(r.fromPath);
    return slug !== null && taken.has(slug) ? 'race_exists' : null;
  };
  return rows.map((r) => ({ ...r, notApplied: why(r) }));
}
