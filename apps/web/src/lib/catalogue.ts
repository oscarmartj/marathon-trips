import type { PublicGalleryItem, PublicImage } from '@mt/shared';
// The subpath, not the barrel: this file is part of the package builder's browser bundle.
import { isStorableText } from '@mt/shared/text';
import { currentLocale } from './i18n';
import { apiBase } from './api-proxy';

/** What the public catalogue API returns (apps/api/src/modules/catalogue/public.service.ts). The web only displays it. */
export interface Distance { id: string; kind: string; distanceMetres: number; name: Record<string, string> }
export interface EditionSummary { year: number; startDate: string | null; endDate: string | null; dateStatus: string; dateConfirmed: boolean; status: string }
export interface RaceSummary {
  slug: string; name: Record<string, string>; countryCode: string; city: string; raceType: string; typicalMonth: number | null;
  summary: Record<string, string>; websiteUrl: string | null; distances: Distance[]; claims: string[]; editions: EditionSummary[];
  /** Task 15.2a/15.2c: the approved main image, or null (the page shows a placeholder). */
  mainImage: PublicImage | null;
}
/**
 * Task 17.4: a package's "from" price as the API computes it (never in the browser). Amounts in minor units as strings;
 * `perPersonMinor` is rounded up, so it times `travellers` is never below `totalMinor` (the builder's total for that
 * configuration). `occupancy` gives single / twin / triple / quad share; `rooms > 1` means a minimum party.
 */
export interface FromPrice {
  currency: string; perPersonMinor: string; totalMinor: string; travellers: number; rooms: number; occupancy: number;
  roomOptionId: string; hotelName: string; participationType: 'runner_with_entry' | 'runner_own_entry' | 'supporter'; raceDistanceId: string | null;
  priceVersionId: string; computedAt: string;
}
export interface PackageSummary {
  id: string; slug: string; name: Record<string, string>; saleStatus: string; checkInDate: string; checkOutDate: string; currency: string; guaranteedEntry: boolean;
  /** Among runner kinds; null when there is nothing to advertise. */
  fromPrice: FromPrice | null;
  /** Supporters only, shown apart; null when the package takes no supporters. */
  supporterFromPrice: FromPrice | null;
}
/** Task 17.2: one day of an edition's itinerary as the API returns it: a calendar date or a day number, never both. */
export interface ItineraryDay { date: string | null; dayNumber: number | null; title: Record<string, string>; text: Record<string, string>; raceDay: boolean }
export interface EditionDetail extends EditionSummary { notes: Record<string, string>; packages: PackageSummary[]; itinerary: ItineraryDay[] }
export interface RaceDetail extends Omit<RaceSummary, 'editions'> {
  editions: EditionDetail[];
  /** Task 17.2: the key of the race's accent colour (`raceAccentHex` turns it into a colour), or null. */
  accent: string | null;
  /** Up to four figures ("42.2 km", "Marathon, Saturday") and the "know before you go" points, claim-checked by the API. */
  challengeFacts: Array<{ value: Record<string, string>; label: Record<string, string> }>;
  knowBeforeYouGo: Array<Record<string, string>>;
  /** Task 15.2c: images and (only while catalogue.video_embeds is on) videos, in order, claim-checked by the API. */
  gallery: PublicGalleryItem[];
}
export type Availability = 'available' | 'low' | 'none';
export interface PackageRoom { id: string; roomType: string; name: Record<string, string>; minOccupancy: number; maxOccupancy: number; availability: Availability }
export interface PackageHotel { id: string; name: string; address: string; city: string; countryCode: string; starRating: number | null; description: Record<string, string>; rooms: PackageRoom[] }
/** A package's deposit as the API states it: a fixed amount (minor units, a string) per person or booking, or a share in basis points. */
export type PackageDeposit = { mode: 'per_person' | 'per_booking'; amountMinor: string } | { mode: 'percent'; bps: number } | null;
export interface PackageExtra {
  id: string; kind: string; name: Record<string, string>; description: Record<string, string>; pricingUnit: 'per_person' | 'per_booking';
  availableTo: 'all' | 'runners' | 'supporters'; mandatory: boolean; maxPerBooking: number | null; availability: Availability;
}
export interface PackageEntry { id: string; distance: Distance; availability: Availability }
/** One package as the public catalogue API returns it (apps/api/src/modules/catalogue/public.service.ts, packageView). */
export interface PackageDetail {
  id: string; slug: string; name: Record<string, string>; saleStatus: string; currency: string;
  race: { slug: string; name: Record<string, string>; claims: string[] };
  edition: { year: number; startDate: string | null; dateStatus: string; dateConfirmed: boolean };
  checkInDate: string; checkOutDate: string; nights: number; includes: Record<string, string>; excludes: Record<string, string>;
  balanceDueDate: string | null; deposit: PackageDeposit; minTravellers: number; maxTravellers: number; maxExtraNightsBefore: number; maxExtraNightsAfter: number;
  participation: string[]; guaranteedEntry: boolean; entries: PackageEntry[]; hotels: PackageHotel[]; extras: PackageExtra[];
}
export interface RaceSearchResult { items: RaceSummary[]; page: number; pageSize: number; total: number }

/** The filters of the race finder. Each one maps to a query parameter the API understands. */
export const FILTER_KEYS = ['q', 'distance', 'type', 'month', 'country', 'year', 'collection'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type RaceFilters = Partial<Record<FilterKey, string>> & { page?: number };

export const DISTANCE_KINDS = ['marathon', 'half', 'ten_k', 'five_k', 'ultra', 'other'] as const;
export const RACE_TYPES = ['road', 'trail', 'ultra', 'other'] as const;
export const PAGE_SIZE = 12;

const ALLOWED: Record<string, (v: string) => boolean> = {
  q: (v) => v.length >= 1 && v.length <= 80 && isStorableText(v),
  distance: (v) => (DISTANCE_KINDS as readonly string[]).includes(v),
  type: (v) => (RACE_TYPES as readonly string[]).includes(v),
  month: (v) => /^([1-9]|1[0-2])$/.test(v),
  country: (v) => /^[A-Z]{2}$/.test(v),
  year: (v) => /^20\d{2}$/.test(v),
  collection: (v) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length <= 100,
};

/** Reads filters from the page's search parameters. Anything unknown or invalid is dropped, so a bad link never breaks the page. */
export function parseFilters(params: Record<string, string | string[] | undefined>): RaceFilters {
  const out: RaceFilters = {};
  for (const key of FILTER_KEYS) {
    const raw = params[key];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    const normalised = key === 'country' ? value?.toUpperCase() : value;
    if (normalised && ALLOWED[key]!(normalised)) out[key] = normalised;
  }
  const page = Number(Array.isArray(params.page) ? params.page[0] : params.page);
  if (Number.isInteger(page) && page > 1 && page <= 1000) out.page = page;
  return out;
}

/** The query string for a set of filters (empty values left out, in a stable order), used for both the API and the page URL. */
export function filtersToSearch(filters: RaceFilters, extra: { pageSize?: number } = {}): string {
  const sp = new URLSearchParams();
  for (const key of FILTER_KEYS) if (filters[key]) sp.set(key, filters[key]!);
  if (filters.page && filters.page > 1) sp.set('page', String(filters.page));
  if (extra.pageSize) sp.set('pageSize', String(extra.pageSize));
  return sp.toString();
}

export function racesHref(filters: RaceFilters): string {
  const qs = filtersToSearch(filters);
  return qs ? `/races?${qs}` : '/races';
}

/** Thrown when the API cannot be reached or answers with an error, so Next does not cache an error page as if it were content. */
export class CatalogueUnavailableError extends Error {}

const REVALIDATE_SECONDS = 60;

async function getJson<T>(path: string, tags: string[] = []): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, { headers: { accept: 'application/json' }, next: { revalidate: REVALIDATE_SECONDS, ...(tags.length ? { tags } : {}) } });
  } catch (e) {
    throw new CatalogueUnavailableError(`Catalogue API unreachable: ${(e as Error).message}`);
  }
  if (res.status === 404) return null;
  // An address holding text the API cannot accept names nothing (task 24.12): "not found", not "unavailable".
  if (res.status === 400 && ((await res.json().catch(() => null)) as { code?: string } | null)?.code === 'invalid_text') return null;
  if (!res.ok) throw new CatalogueUnavailableError(`Catalogue API answered ${res.status}`);
  return (await res.json()) as T;
}

export async function searchRaces(filters: RaceFilters): Promise<RaceSearchResult> {
  const result = await getJson<RaceSearchResult>(`/catalogue/races?${filtersToSearch(filters, { pageSize: PAGE_SIZE })}`);
  if (!result) throw new CatalogueUnavailableError('Catalogue search returned 404');
  return result;
}

/** The cache tag of the featured list: the panel purges it after a change (task 15.1). */
export const FEATURED_RACES_TAG = 'featured-races';

/** The races the owner features on the home page, in order. Empty when none is set; throws when the API is unreachable. */
export async function getFeaturedRaces(): Promise<RaceSummary[]> {
  const result = await getJson<{ items: RaceSummary[] }>('/catalogue/featured-races', [FEATURED_RACES_TAG]);
  return result?.items ?? [];
}

/** The cache tag of the collections list: the panel purges it after a change (task 17.5). */
export const RACE_COLLECTIONS_TAG = 'race-collections';

/** A published collection as the public API lists it (task 17.3). `automatic` is "Leaving soon". */
export interface PublicCollection { slug: string; name: Record<string, string>; description: Record<string, string>; automatic: boolean; raceCount: number }

/** The published collections that hold at least one visible race, in order (the home page and the list use this one reader). Throws when the API is unreachable: callers that can do without chips catch it. */
export async function getCollections(): Promise<PublicCollection[]> {
  const result = await getJson<{ items: PublicCollection[] }>('/catalogue/collections', [RACE_COLLECTIONS_TAG]);
  return result?.items ?? [];
}

export const getRace = (slug: string): Promise<RaceDetail | null> => getJson<RaceDetail>(`/catalogue/races/${encodeURIComponent(slug)}`);

export const getPackage = (raceSlug: string, year: number, packageSlug: string): Promise<PackageDetail | null> =>
  getJson<PackageDetail>(`/catalogue/races/${encodeURIComponent(raceSlug)}/editions/${year}/packages/${encodeURIComponent(packageSlug)}`);

/** Slugs to build at deploy time. If the API is not up yet the list is empty and pages are built on first request instead. */
export async function listRaceSlugs(): Promise<string[]> {
  try {
    const result = await getJson<RaceSearchResult>('/catalogue/races?pageSize=50');
    return result?.items.map((r) => r.slug) ?? [];
  } catch {
    return [];
  }
}

/** Every published race, read page by page from the public API (the API allows at most 50 per page). Throws if the catalogue is unreachable. */
export async function listAllRaces(): Promise<RaceSummary[]> {
  const all: RaceSummary[] = [];
  for (let page = 1; page <= 200; page++) {
    const result = await getJson<RaceSearchResult>(`/catalogue/races?pageSize=50&page=${page}`);
    if (!result) throw new CatalogueUnavailableError('Catalogue search returned 404');
    all.push(...result.items);
    if (result.items.length === 0 || all.length >= result.total) break;
  }
  return all;
}

/** Country codes for the filter, taken from the published races. The selected one is always kept so the form never loses it. */
export async function listCountryCodes(selected?: string): Promise<string[]> {
  let codes: string[] = [];
  try {
    const result = await getJson<RaceSearchResult>('/catalogue/races?pageSize=50');
    codes = result?.items.map((r) => r.countryCode) ?? [];
  } catch {
    codes = [];
  }
  if (selected) codes.push(selected);
  return [...new Set(codes)].sort();
}

/** The text of a localised value in the request's language, else English (Australia), else any language there is. */
export function localisedText(value: Record<string, string> | undefined, locale: string = currentLocale()): string {
  if (!value) return '';
  return value[locale] ?? value['en-AU'] ?? Object.values(value)[0] ?? '';
}
