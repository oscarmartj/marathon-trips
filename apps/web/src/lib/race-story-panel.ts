import { MAX_CHALLENGE_FACTS, MAX_ITINERARY_DAYS, MAX_KNOW_BEFORE_YOU_GO, STORY_LIMITS } from '@mt/shared';
import { enAU, withEnAU, wholeNumber, type Localised } from './catalogue-panel';

// Task 17.2: pure helpers for the "Race story" and "Itinerary" sections of the panel. The forms keep rows with the stored
// text of every language (`source`), so changing the English text never drops another language. Nothing is sent that the API
// would refuse for its shape; the API still checks everything (limits, claims, versions).

export { MAX_CHALLENGE_FACTS, MAX_ITINERARY_DAYS, MAX_KNOW_BEFORE_YOU_GO, STORY_LIMITS };

export interface FactRow {
  value: string;
  label: string;
  /** The stored text of every language, kept so other languages survive an English edit. */
  source: { value: unknown; label: unknown };
}
export interface ListRow {
  text: string;
  source: unknown;
}
export interface StoryDraft {
  accent: string;
  facts: FactRow[];
  know: ListRow[];
}
export interface StoredStory {
  accent?: string | null;
  challengeFacts?: Array<{ value?: unknown; label?: unknown }> | null;
  knowBeforeYouGo?: unknown[] | null;
}

export const storyDraftOf = (race: StoredStory): StoryDraft => ({
  accent: race.accent ?? '',
  facts: (race.challengeFacts ?? []).map((f) => ({ value: enAU(f.value), label: enAU(f.label), source: { value: f.value, label: f.label } })),
  know: (race.knowBeforeYouGo ?? []).map((k) => ({ text: enAU(k), source: k })),
});

export const blankFact = (): FactRow => ({ value: '', label: '', source: { value: {}, label: {} } });
export const blankListRow = (): ListRow => ({ text: '', source: {} });

/** Rows that have English text (an empty row is a row the person did not fill, and is left out). */
const filled = (s: string) => s.trim().length > 0;

/** What the API needs: the accent (null clears it), the facts and the list, with other languages kept. */
export function storyBody(draft: StoryDraft, version: number): Record<string, unknown> {
  return {
    version,
    accent: draft.accent === '' ? null : draft.accent,
    challengeFacts: draft.facts.filter((f) => filled(f.value) || filled(f.label)).map((f) => ({ value: withEnAU(f.source.value, f.value), label: withEnAU(f.source.label, f.label) })),
    knowBeforeYouGo: draft.know.filter((k) => filled(k.text)).map((k) => withEnAU(k.source, k.text)),
  };
}

/** The first problem the form can see before it asks the API ('' when none), as a copy key under admin.catalogue.story.problems. */
export function storyProblem(draft: StoryDraft): string {
  if (draft.facts.some((f) => filled(f.value) !== filled(f.label))) return 'factIncomplete';
  if (draft.facts.filter((f) => filled(f.value) && filled(f.label)).length > MAX_CHALLENGE_FACTS) return 'tooManyFacts';
  if (draft.know.filter((k) => filled(k.text)).length > MAX_KNOW_BEFORE_YOU_GO) return 'tooManyItems';
  return '';
}

// ---- Itinerary ----

export type DayMode = 'dates' | 'numbers';
export interface DayRow {
  /** A YYYY-MM-DD date in dates mode, a whole number in numbers mode, as typed. */
  when: string;
  title: string;
  text: string;
  raceDay: boolean;
  source: { title: unknown; text: unknown };
}
export interface ItineraryDraft {
  mode: DayMode;
  days: DayRow[];
}
export interface StoredDay {
  dayNumber?: number | null;
  date?: string | null;
  title?: unknown;
  text?: unknown;
  raceDay?: boolean;
}

export function itineraryDraftOf(stored: readonly StoredDay[] | null | undefined): ItineraryDraft {
  const days = stored ?? [];
  const mode: DayMode = days.length > 0 && days.every((d) => d.date == null) ? 'numbers' : 'dates';
  return {
    mode,
    days: days.map((d) => ({ when: mode === 'dates' ? (d.date ?? '') : String(d.dayNumber ?? ''), title: enAU(d.title), text: enAU(d.text), raceDay: d.raceDay === true, source: { title: d.title, text: d.text } })),
  };
}

export const blankDay = (): DayRow => ({ when: '', title: '', text: '', raceDay: false, source: { title: {}, text: {} } });

/** A copy key under admin.catalogue.story.problems, or '' when the rows can be sent. */
export function itineraryProblem(draft: ItineraryDraft): string {
  const rows = draft.days;
  if (rows.length > MAX_ITINERARY_DAYS) return 'tooManyDays';
  for (const r of rows) {
    if (!filled(r.title)) return 'dayTitleMissing';
    if (draft.mode === 'dates' ? !/^\d{4}-\d{2}-\d{2}$/.test(r.when) : (wholeNumber(r.when) ?? 0) < 1) return draft.mode === 'dates' ? 'dayDateMissing' : 'dayNumberMissing';
  }
  const keys = rows.map((r) => (draft.mode === 'dates' ? r.when : String(wholeNumber(r.when))));
  if (new Set(keys).size !== keys.length) return 'dayRepeated';
  return '';
}

export function itineraryBody(draft: ItineraryDraft, version: number): Record<string, unknown> {
  return {
    version,
    days: draft.days.map((r) => ({
      dayNumber: draft.mode === 'numbers' ? (wholeNumber(r.when) ?? 0) : null,
      date: draft.mode === 'dates' ? r.when : null,
      title: withEnAU(r.source.title, r.title),
      text: filled(r.text) ? withEnAU(r.source.text, r.text) : omitEnAU(r.source.text),
      raceDay: r.raceDay,
    })),
  };
}

/** The other languages of a text whose English text was emptied (the API wants no empty strings, so en-AU goes). */
function omitEnAU(previous: unknown): Localised {
  const rest = previous && typeof previous === 'object' ? Object.entries(previous as Record<string, unknown>).filter(([k, v]) => k !== 'en-AU' && typeof v === 'string' && v.trim() !== '') : [];
  return Object.fromEntries(rest) as Localised;
}

/** Moves a row up (-1) or down (+1); moving past either end changes nothing. */
export function moveRow<T>(rows: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return [...rows];
  const next = [...rows];
  next.splice(to, 0, next.splice(index, 1)[0]!);
  return next;
}
