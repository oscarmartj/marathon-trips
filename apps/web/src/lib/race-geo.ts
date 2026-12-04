// Pure rules for the linked country, city and time zone fields, and for the race date, on the race form (task 14.2).
// The data comes from '@mt/shared/geo', which the form loads lazily; these functions take it as an argument so they can be tested alone.
import type { CitySuggestion } from '@mt/shared/geo';

export interface Geo {
  GEO_COUNTRY_CODES: readonly string[];
  zonesOf(countryCode: string): readonly string[];
  citySuggestions(countryCode: string): readonly CitySuggestion[];
  matchCity(countryCode: string, typed: string): CitySuggestion | undefined;
  monthOfIsoDate(isoDate: string): number;
}

/** The English name of a country, from the browser's own data. Falls back to the code. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames('en-AU', { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Country options sorted by English name. */
export function countryOptions(geo: Pick<Geo, 'GEO_COUNTRY_CODES'>, name: (code: string) => string = countryName): Array<{ value: string; label: string }> {
  return geo.GEO_COUNTRY_CODES.map((value) => ({ value, label: name(value) })).sort((a, b) => a.label.localeCompare(b.label, 'en'));
}

/** Changing the country clears the city, and sets the zone only when the country has just one. Never leaves a pair that does not match. */
export function onCountryChange(geo: Pick<Geo, 'zonesOf'>, countryCode: string): { countryCode: string; city: string; timeZone: string } {
  const zones = geo.zonesOf(countryCode);
  return { countryCode, city: '', timeZone: zones.length === 1 ? zones[0]! : '' };
}

/** Typing a city: a city in the suggestions sets its zone; any other text keeps the zone as it was. */
export function onCityChange(geo: Pick<Geo, 'matchCity'>, countryCode: string, city: string, currentZone: string): { city: string; timeZone: string } {
  const hit = geo.matchCity(countryCode, city);
  return { city, timeZone: hit ? hit.zone : currentZone };
}

/** The zones to offer: those of the country, plus the saved zone if an older race has one that is not in the list (so it is not lost silently). */
export function zoneOptions(geo: Pick<Geo, 'zonesOf'>, countryCode: string, saved: string): string[] {
  const zones = [...geo.zonesOf(countryCode)];
  return saved && !zones.includes(saved) ? [saved, ...zones] : zones;
}

/** 'YYYY-MM-DD' of a date input is returned as is. The text is never turned into a Date, so no time zone can move it. */
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type DateProblem = 'dateEndBeforeStart' | 'dateEndNeedsStart' | 'dateConfirmedNeedsDate';

/** The first edition to send with a new race, or the message key of what is wrong. No date means no edition. */
export function firstEditionFrom(v: Record<string, string | boolean>): { ok: true; firstEdition?: { startDate: string; endDate: string | null; dateStatus: 'provisional' | 'confirmed' } } | { ok: false; problem: DateProblem } {
  const start = String(v.raceDate ?? '').trim();
  const end = String(v.raceEndDate ?? '').trim();
  const confirmed = v.dateConfirmed === true;
  if (!ISO.test(start)) {
    if (ISO.test(end)) return { ok: false, problem: 'dateEndNeedsStart' };
    return confirmed ? { ok: false, problem: 'dateConfirmedNeedsDate' } : { ok: true };
  }
  if (ISO.test(end) && end < start) return { ok: false, problem: 'dateEndBeforeStart' };
  return { ok: true, firstEdition: { startDate: start, endDate: ISO.test(end) ? end : null, dateStatus: confirmed ? 'confirmed' : 'provisional' } };
}
