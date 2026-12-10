import type { CSSProperties } from 'react';
import { raceAccentHex } from '@mt/shared';
import { currentLocale, t } from './i18n';
import { bpsToText, formatMoney } from './builder';
import { getPackage, localisedText, type EditionDetail, type FromPrice, type ItineraryDay, type PackageDeposit, type PackageDetail } from './catalogue';

// Task 17.6: what the race page works out for display. Nothing here adds, multiplies or divides an amount: money is only ever
// formatted from the string the API sent, and every figure in a sentence is a number the API gave.

/** The race's accent as the `--tone` custom property the 17.1 components read; none (or a key not in the brand list) leaves the brand lime. */
export function accentStyle(key: string | null | undefined): CSSProperties | undefined {
  const hex = raceAccentHex(key);
  return hex ? ({ '--tone': hex } as CSSProperties) : undefined;
}

/** "Sat, 30 Oct" for an itinerary date (read in UTC so the day never shifts), "Day 3" for a day number; the race-day note is added in words. */
export function dayLabel(day: Pick<ItineraryDay, 'date' | 'dayNumber' | 'raceDay'>): string {
  const base = day.date
    ? new Intl.DateTimeFormat(currentLocale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day.date}T00:00:00Z`))
    : t('races.detail.dayNumber', { n: day.dayNumber ?? '' });
  return day.raceDay ? `${base} · ${t('races.detail.raceDay')}` : base;
}

export interface ExtraItem { key: string; name: string; description: string }

const EXTRA_KINDS = new Set(['excursion', 'experience']);

/**
 * The excursions and experiences the shown packages offer, once each (the packages copy their race's catalogue entries, so
 * the same entry in two packages has the same name and description). Mandatory extras belong to a package, so they are not
 * listed as things to add. No prices: the public API gives none.
 */
export function extrasOf(packages: ReadonlyArray<Pick<PackageDetail, 'extras'> | null>): ExtraItem[] {
  const seen = new Map<string, ExtraItem>();
  for (const p of packages) {
    for (const x of p?.extras ?? []) {
      if (x.mandatory || !EXTRA_KINDS.has(x.kind)) continue;
      const name = localisedText(x.name);
      if (!name) continue;
      const description = localisedText(x.description);
      const key = `${x.kind}|${name}|${description}`;
      if (!seen.has(key)) seen.set(key, { key, name, description });
    }
  }
  return [...seen.values()];
}

/** The deposit as one line, or null when the package states none. Percentages are the API's basis points written as text. */
export function depositText(deposit: PackageDeposit | undefined, currency: string): string | null {
  if (!deposit) return null;
  if (deposit.mode === 'percent') return t('races.detail.depositPercent', { percent: bpsToText(deposit.bps) });
  const amount = formatMoney(deposit.amountMinor, currency);
  if (!amount) return null;
  return t(deposit.mode === 'per_booking' ? 'races.detail.depositPerBooking' : 'races.detail.depositPerPerson', { amount });
}

/** What a "from" price corresponds to, in words, from the numbers the API gave: occupancy, hotel, a minimum group and a runner who has their own entry. */
export function fromBasis(fp: FromPrice, { supporter = false }: { supporter?: boolean } = {}): string[] {
  const lines: string[] = [];
  if (fp.occupancy >= 1 && fp.occupancy <= 4 && fp.hotelName) {
    lines.push(t('races.detail.basisLine', { occupancy: t(`races.detail.occupancy.${fp.occupancy}`), hotel: fp.hotelName }));
  }
  if (fp.rooms > 1) lines.push(t('races.detail.groupNote', { travellers: fp.travellers, rooms: fp.rooms }));
  if (!supporter && fp.participationType === 'runner_own_entry') lines.push(t('races.detail.ownEntryNote'));
  return lines;
}

/** The amount of a "from" price as text, or '' when the API's string is not digits (then no price line is shown at all). */
export const fromAmount = (fp: FromPrice): string => formatMoney(fp.perPersonMinor, fp.currency);

/** One read of a package's own page per package of the given editions (cached like the race); a read that fails is `null`, never an error. */
export async function readPackages(raceSlug: string, editions: ReadonlyArray<Pick<EditionDetail, 'year' | 'packages'>>): Promise<Array<{ id: string; year: number; detail: PackageDetail | null }>> {
  const jobs = editions.flatMap((e) => e.packages.map((p) => ({ id: p.id, year: e.year, slug: p.slug })));
  return Promise.all(jobs.map(async (j) => ({ id: j.id, year: j.year, detail: await getPackage(raceSlug, j.year, j.slug).catch(() => null) })));
}

/** True when any package of the editions has a "from" price to show. */
export const anyFromPrice = (editions: ReadonlyArray<Pick<EditionDetail, 'packages'>>): boolean =>
  editions.some((e) => e.packages.some((p) => Boolean(p.fromPrice ?? p.supporterFromPrice)));
