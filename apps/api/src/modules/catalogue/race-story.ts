import { RACE_ACCENT_KEYS, type StoryDay } from '@mt/shared';
import { unprocessable } from '../../platform/http/api-error';
import { withoutClaims } from '../../platform/claims';

/**
 * Task 17.2 (plan docs/plans/17.2-race-story-data.md): pure helpers for the race story and the edition itinerary. Writes are
 * validated by the zod schemas in @mt/shared; these functions add the rules that need more than one field, and clean the
 * stored JSON for the public API (a claim can be switched off after the text was saved, and old rows may hold anything).
 */

/** Days sorted by date, or by day number; throws 422 for days that mix both kinds or repeat one. */
export function normaliseItinerary(days: readonly StoryDay[]): StoryDay[] {
  const dated = days.filter((d) => d.date !== null).length;
  if (dated !== 0 && dated !== days.length) throw unprocessable('itinerary_mixed_days', 'Use dates for every day, or day numbers for every day, not both');
  const keys = days.map((d) => d.date ?? String(d.dayNumber));
  if (new Set(keys).size !== keys.length) throw unprocessable('itinerary_duplicate_day', 'Two days have the same date or day number');
  const byDate = dated > 0;
  return [...days].sort((a, b) => (byDate ? (a.date! < b.date! ? -1 : 1) : a.dayNumber! - b.dayNumber!));
}

type Localised = Record<string, string>;

/** Only the site's languages, without any language whose text makes a claim the race has not switched on. */
const clean = (v: unknown, enabled: ReadonlySet<string>): Localised => withoutClaims(v, enabled);
/** True when the cleaned text still has its en-AU text (the site's default language): an item without it is dropped. */
const hasMain = (v: Localised): boolean => typeof v['en-AU'] === 'string' && v['en-AU'].trim().length > 0;

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The accent key if it is still in the brand list, else null. */
export const publicAccent = (v: string | null): string | null => (v !== null && (RACE_ACCENT_KEYS as readonly string[]).includes(v) ? v : null);

export function publicChallengeFacts(stored: unknown, enabled: ReadonlySet<string>): Array<{ value: Localised; label: Localised }> {
  return asArray(stored).flatMap((f) => {
    const value = clean(obj(f).value, enabled);
    const label = clean(obj(f).label, enabled);
    return hasMain(value) && hasMain(label) ? [{ value, label }] : [];
  });
}

export function publicKnowBeforeYouGo(stored: unknown, enabled: ReadonlySet<string>): Localised[] {
  return asArray(stored).flatMap((t) => {
    const text = clean(t, enabled);
    return hasMain(text) ? [text] : [];
  });
}

export interface PublicItineraryDay {
  dayNumber: number | null;
  date: string | null;
  title: Localised;
  text: Localised;
  raceDay: boolean;
}

export function publicItinerary(stored: unknown, enabled: ReadonlySet<string>): PublicItineraryDay[] {
  return asArray(stored).flatMap((d) => {
    const o = obj(d);
    const title = clean(o.title, enabled);
    if (!hasMain(title)) return [];
    const date = typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
    const dayNumber = typeof o.dayNumber === 'number' && Number.isInteger(o.dayNumber) ? o.dayNumber : null;
    if (date === null && dayNumber === null) return [];
    return [{ dayNumber: date === null ? dayNumber : null, date, title, text: clean(o.text, enabled), raceDay: o.raceDay === true }];
  });
}
