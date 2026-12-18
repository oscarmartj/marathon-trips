'use client';

import { useRef, type KeyboardEvent } from 'react';
import { RACE_TABS, nextTabIndex, raceTabHref, type RaceTab } from '@/lib/race-tabs';
import { t } from '@/lib/i18n-admin';

/**
 * Task 19.8: the tabs of a race page. Each tab is a real link (so the address, the back button and "open in a new tab" all
 * work, with no JavaScript needed to change tab), marked up as ARIA tabs: arrow keys, Home and End move the focus along the
 * row, and Enter or Space opens the focused tab, which is the link doing what a link does. Only the current tab is in the
 * tab order (roving tabindex), so Tab goes from the row to the panel.
 */
export function RaceTabs({ raceId, current }: { raceId: string; current: RaceTab }) {
  const refs = useRef<Array<HTMLAnchorElement | null>>([]);
  const move = (e: KeyboardEvent<HTMLAnchorElement>, index: number) => {
    // Space opens the focused tab as Enter does (a link only answers Enter by itself).
    if (e.key === ' ') { e.preventDefault(); e.currentTarget.click(); return; }
    const next = nextTabIndex(e.key, index, RACE_TABS.length);
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
  };
  return (
    <div className="race-tabs" role="tablist" aria-label={t('admin.catalogue.raceTabs.label')}>
      {RACE_TABS.map((tab, i) => (
        <a
          key={tab}
          ref={(el) => { refs.current[i] = el; }}
          id={`race-tab-${tab}`}
          role="tab"
          href={raceTabHref(raceId, tab)}
          aria-selected={tab === current}
          aria-controls="race-tabpanel"
          tabIndex={tab === current ? 0 : -1}
          className={tab === current ? 'race-tabs__tab race-tabs__tab--current' : 'race-tabs__tab'}
          onKeyDown={(e) => move(e, i)}
        >
          {t(`admin.catalogue.raceTabs.${tab}`)}
        </a>
      ))}
    </div>
  );
}
