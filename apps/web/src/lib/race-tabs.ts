// Task 19.8: the five tabs of a race page. A tab is a real link (`?tab=`), so the address says where you are, the back button
// goes to the tab before and a link can be shared. Overview has no query, so the address of a race stays as it was.

export const RACE_TABS = ['overview', 'editions', 'page', 'claims', 'advanced'] as const;
export type RaceTab = (typeof RACE_TABS)[number];

/** The tab named in the address; anything else (or nothing) is Overview. */
export function raceTab(value: string | string[] | undefined | null): RaceTab {
  const v = Array.isArray(value) ? value[0] : value;
  return (RACE_TABS as readonly string[]).includes(v ?? '') ? (v as RaceTab) : 'overview';
}

export const raceTabHref = (raceId: string, tab: RaceTab): string => (tab === 'overview' ? `/admin/races/${raceId}` : `/admin/races/${raceId}?tab=${tab}`);

/** Which tab each section of the race page lives on, by the id of its card. */
export const SECTION_TAB: Readonly<Record<string, RaceTab>> = {
  'race-status': 'overview', 'race-details': 'overview', 'race-distances': 'overview',
  'race-editions': 'editions', 'race-extras': 'editions',
  'race-story': 'page', 'race-media': 'page', 'race-page-links': 'page',
  'race-claims': 'claims',
  'race-featured': 'advanced', 'race-more': 'advanced',
};

/**
 * Old links to a section (`/admin/races/<id>#race-extras-title`, from the package editor) say nothing about a tab. The tab the
 * section now lives on, from the address's fragment, or null when the fragment is not a section of the race page.
 */
export function tabOfFragment(fragment: string): RaceTab | null {
  const id = fragment.replace(/^#/, '').replace(/-title$/, '');
  return SECTION_TAB[id] ?? null;
}

/** Where the focus goes when a key is pressed on a tab: the next or previous one (wrapping), the first or the last; null for any other key. */
export function nextTabIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight': return index === count - 1 ? 0 : index + 1;
    case 'ArrowLeft': return index === 0 ? count - 1 : index - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}
