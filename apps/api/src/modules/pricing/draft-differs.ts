import type { Prisma } from '../../generated/prisma/client';
import { loadRates, versionInForce } from './rates';

type Tx = Prisma.TransactionClient;

type Rates = Pick<Awaited<ReturnType<typeof loadRates>>, 'roomRates' | 'participationRates' | 'extraRates'>;

/** One line per rate: what it prices and its integer amounts (minor units, as digits). Order-free. */
function rateLines(r: Rates): string[] {
  const n = (v: bigint) => v.toString();
  return [
    ...r.roomRates.map((x) => `room|${x.roomOptionId}|${x.occupancy}|${n(x.pricePerPersonMinor)}|${n(x.extraNightPerPersonMinor)}|${x.currency}`),
    ...r.participationRates.map((x) => `part|${x.participationType}|${x.raceDistanceId ?? '-'}|${n(x.amountPerPersonMinor)}|${x.currency}`),
    ...r.extraRates.map((x) => `extra|${x.extraId}|${n(x.amountMinor)}|${x.currency}`),
  ].sort();
}

/** True when the two sets of rates are not the same, rate for rate (no total is worked out). */
export function ratesDiffer(a: Rates, b: Rates): boolean {
  const x = rateLines(a);
  const y = rateLines(b);
  return x.length !== y.length || x.some((line, i) => line !== y[i]);
}

/**
 * Task 19.5 (plan docs/plans/19.5.md): whether a package has price changes saved but not published. The draft looked at is
 * the one the package page writes into: the newest draft created after the last publication (an older one is stale and
 * not used). It "differs" when its rates are not exactly those of the version in force, or, with nothing in force, when it
 * has any rate at all. Read only.
 */
export async function pricesDraftDiffers(tx: Tx, packageId: string, now: Date = new Date()): Promise<boolean> {
  const lastPublication = await tx.priceVersion.findFirst({ where: { packageId, publishedAt: { not: null } }, orderBy: { publishedAt: 'desc' }, select: { publishedAt: true } });
  const draft = await tx.priceVersion.findFirst({
    where: { packageId, status: 'draft', ...(lastPublication?.publishedAt ? { createdAt: { gt: lastPublication.publishedAt } } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, currency: true },
  });
  if (!draft) return false;
  const draftRates = await loadRates(tx, draft.id, draft.currency);
  const current = await versionInForce(tx, packageId, now);
  if (!current) return rateLines(draftRates).length > 0;
  return ratesDiffer(draftRates, await loadRates(tx, current.id, current.currency));
}
