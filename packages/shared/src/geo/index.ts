// Countries, time zones and cities for the race form (task 14.2). The data is bundled: no dependency, no network call.
// Not re-exported from the package index: the admin form loads it lazily through '@mt/shared/geo'.
import { COUNTRY_ZONES } from './zones.generated';
import { CURATED_CITIES } from './cities';

export { COUNTRY_ZONES, CURATED_CITIES };

const ZONE_TO_COUNTRY: ReadonlyMap<string, string> = new Map(Object.entries(COUNTRY_ZONES).flatMap(([cc, zones]) => zones.map((z) => [z, cc] as const)));

/** The countries a race can be in: those with at least one IANA zone, sorted by code. */
export const GEO_COUNTRY_CODES: readonly string[] = Object.keys(COUNTRY_ZONES).sort();

/** The IANA zones of a country, or an empty list for a code that is not in the list (including lower case). */
export function zonesOf(countryCode: string): readonly string[] {
  return Object.hasOwn(COUNTRY_ZONES, countryCode) ? COUNTRY_ZONES[countryCode]! : [];
}

export type RaceGeoProblem = 'country_code_unknown' | 'time_zone_unknown' | 'time_zone_country_mismatch';

/** Why a country and time zone pair cannot be stored, or null when it can. The one rule, shared by the API and the form. */
export function raceGeoProblem(countryCode: string, timeZone: string): RaceGeoProblem | null {
  if (zonesOf(countryCode).length === 0) return 'country_code_unknown';
  const owner = ZONE_TO_COUNTRY.get(timeZone);
  if (owner === undefined) return 'time_zone_unknown';
  return owner === countryCode ? null : 'time_zone_country_mismatch';
}

export interface CitySuggestion {
  city: string;
  zone: string;
}

/**
 * Suggestions for the city box: the curated cities of the country, then a city for each zone id that no curated city already
 * covers by name (America/Argentina/Buenos_Aires gives "Buenos Aires"). A few zone ids name an island or region, not a city
 * (Atlantic/Canary); the box still accepts any free text, so a suggestion is only ever a shortcut.
 */
export function citySuggestions(countryCode: string): readonly CitySuggestion[] {
  const out = new Map<string, CitySuggestion>();
  for (const [city, zone] of CURATED_CITIES[countryCode] ?? []) out.set(city.toLowerCase(), { city, zone });
  for (const zone of zonesOf(countryCode)) {
    const city = zone.split('/').pop()!.replaceAll('_', ' ');
    if (!out.has(city.toLowerCase())) out.set(city.toLowerCase(), { city, zone });
  }
  return [...out.values()].sort((a, b) => a.city.localeCompare(b.city, 'en'));
}

/** The suggestion that a typed city equals (ignoring case and surrounding space), if any. */
export function matchCity(countryCode: string, typed: string): CitySuggestion | undefined {
  const key = typed.trim().toLowerCase();
  return key ? citySuggestions(countryCode).find((s) => s.city.toLowerCase() === key) : undefined;
}

/** The calendar month (1 to 12) of an ISO date string, read from the text so no time zone can shift it. */
export function monthOfIsoDate(isoDate: string): number {
  return Number(isoDate.slice(5, 7));
}
