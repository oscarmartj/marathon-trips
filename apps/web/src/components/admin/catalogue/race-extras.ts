import { wholeNumber, withEnAU, withOptionalEnAU } from '@/lib/catalogue-panel';

/** One entry of a race's extras catalogue, as `GET /admin/catalogue/races/:id/extras` returns it (task 16.1a). */
export interface CatalogueEntry {
  id: string;
  kind: string;
  name: unknown;
  description: unknown;
  pricingUnit: string;
  availableTo: string;
  archived: boolean;
  version: number;
  liveOffers: number;
  /** Only with catalogue.package.read. */
  offers?: Array<{ extraId: string; packageId: string; packageSlug: string; editionYear: number; mandatory: boolean; withdrawn: boolean }>;
}

/** What a package holds of an offered entry (the package view). */
export interface OfferedExtra {
  id: string;
  raceExtraId: string;
  kind: string;
  name: unknown;
  mandatory: boolean;
  maxPerBooking: number | null;
  poolId: string | null;
  schedule: { departure?: string; origin?: string; destination?: string } | null;
  version: number;
}

export type EntryValues = Record<string, string | boolean>;

/** The body to create or change an entry. Other languages' text is kept as it was. */
export function entryBody(v: EntryValues, previous?: { name: unknown; description: unknown }) {
  return {
    kind: String(v.kind),
    name: withEnAU(previous?.name, String(v.name)),
    description: withOptionalEnAU(previous?.description, String(v.description)),
    pricingUnit: String(v.pricingUnit),
    availableTo: String(v.availableTo),
  };
}

/** Entries to list in a package: every active entry, and an archived one only while the package still offers it. */
export function visibleEntries(entries: readonly CatalogueEntry[], offered: readonly OfferedExtra[]): CatalogueEntry[] {
  const offeredIds = new Set(offered.map((o) => o.raceExtraId));
  return entries.filter((e) => !e.archived || offeredIds.has(e.id));
}

export const offerOf = (offered: readonly OfferedExtra[], entryId: string): OfferedExtra | undefined => offered.find((o) => o.raceExtraId === entryId);

/** The offer fields staff set per package. Schedule applies to transfers only; an empty one clears it. */
export function offerBody(v: EntryValues, kind: string, version: number) {
  const max = String(v.maxPerBooking).trim();
  const part = (k: string) => String(v[k] ?? '').trim();
  const schedule = kind === 'transfer' && (part('departure') || part('origin') || part('destination')) ? { ...(part('departure') ? { departure: part('departure') } : {}), ...(part('origin') ? { origin: part('origin') } : {}), ...(part('destination') ? { destination: part('destination') } : {}) } : null;
  return { mandatory: v.mandatory === true, maxPerBooking: max === '' ? null : (wholeNumber(max) ?? null), poolId: String(v.poolId) || null, schedule, version };
}

export function offerValues(o: OfferedExtra): EntryValues {
  return { mandatory: o.mandatory, maxPerBooking: o.maxPerBooking === null ? '' : String(o.maxPerBooking), poolId: o.poolId ?? '', departure: o.schedule?.departure ?? '', origin: o.schedule?.origin ?? '', destination: o.schedule?.destination ?? '' };
}
