import { COLLECTION_LIMITS, LEAVING_SOON_SLUG } from '@mt/shared';
import { enAU, slugify, withEnAU, wholeNumber } from './catalogue-panel';

// Task 17.3: pure helpers for the "Collections" section of the panel. The form edits the English text only; the text of any
// other language already saved is kept. The API checks everything again (limits, claims, slugs, versions).

export { COLLECTION_LIMITS, LEAVING_SOON_SLUG };

export interface CollectionRow {
  id: string;
  slug: string;
  name: unknown;
  description?: unknown;
  displayOrder: number;
  published: boolean;
  version: number;
  raceCount?: number;
}
export interface CollectionRace {
  id: string;
  slug: string;
  name: unknown;
  status: string;
  isDemo: boolean;
}
export type CollectionDetail = CollectionRow & { races: CollectionRace[] };
export interface CollectionsView {
  items: CollectionRow[];
  automatic: { slug: string; name: unknown; windowDays: number; raceCount: number };
}

export type CollectionValues = Record<string, string | boolean>;

export const newCollectionValues: CollectionValues = { name: '', slug: '', description: '', displayOrder: '0', published: false };

export const collectionValues = (c: Pick<CollectionRow, 'name' | 'slug' | 'description' | 'displayOrder' | 'published'>): CollectionValues => ({
  name: enAU(c.name), slug: c.slug, description: enAU(c.description), displayOrder: String(c.displayOrder), published: c.published,
});

/** What is wrong with the form before it is sent, or null. */
export function collectionProblem(v: CollectionValues): 'name' | 'order' | null {
  if (String(v.name ?? '').trim() === '') return 'name';
  const order = wholeNumber(String(v.displayOrder ?? '').trim());
  if (order === undefined || order < 0 || order > 999) return 'order';
  return null;
}

/** The API body for the form. Other languages already saved are kept; an empty description is sent as none. */
export function collectionBody(v: CollectionValues, previous?: { name?: unknown; description?: unknown }) {
  const name = String(v.name ?? '').trim();
  const description = String(v.description ?? '').trim();
  const kept = withEnAU(previous?.description, description);
  if (description === '') delete kept['en-AU'];
  return {
    slug: String(v.slug ?? '').trim() || slugify(name),
    name: withEnAU(previous?.name, name),
    description: kept,
    displayOrder: wholeNumber(String(v.displayOrder ?? '').trim()) ?? 0,
    published: v.published === true,
  };
}

/** The race ids of a collection with one added (at the end) or removed. Adding a race that is in already changes nothing. */
export const idsWith = (ids: readonly string[], id: string): string[] => (ids.includes(id) ? [...ids] : [...ids, id]);
export const idsWithout = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);

export const raceName = (r: { name: unknown; slug: string }): string => enAU(r.name) || r.slug;
