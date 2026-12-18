import { describe, expect, it } from 'vitest';
import { RACE_TABS, SECTION_TAB, nextTabIndex, raceTab, raceTabHref, tabOfFragment } from './race-tabs';

describe('race tabs', () => {
  it('has the five tabs in order, and anything else in the address is Overview', () => {
    expect([...RACE_TABS]).toEqual(['overview', 'editions', 'page', 'claims', 'advanced']);
    expect(raceTab(undefined)).toBe('overview');
    expect(raceTab('nonsense')).toBe('overview');
    expect(raceTab('')).toBe('overview');
    expect(raceTab('claims')).toBe('claims');
    expect(raceTab(['editions', 'claims'])).toBe('editions');
  });

  it('puts the tab in the address, and leaves the address of a race alone for Overview', () => {
    expect(raceTabHref('r1', 'overview')).toBe('/admin/races/r1');
    expect(raceTabHref('r1', 'page')).toBe('/admin/races/r1?tab=page');
    for (const tab of RACE_TABS) expect(raceTab(new URLSearchParams(raceTabHref('r1', tab).split('?')[1] ?? '').get('tab'))).toBe(tab);
  });

  it('sends an old link to a section to the tab the section is on now', () => {
    expect(tabOfFragment('#race-extras-title')).toBe('editions');
    expect(tabOfFragment('#race-claims')).toBe('claims');
    expect(tabOfFragment('race-story-title')).toBe('page');
    expect(tabOfFragment('#race-featured-title')).toBe('advanced');
    expect(tabOfFragment('#nothing')).toBeNull();
    expect(tabOfFragment('')).toBeNull();
    for (const tab of Object.values(SECTION_TAB)) expect(RACE_TABS).toContain(tab);
  });

  it('moves the focus with the arrow keys (wrapping), Home and End, and ignores other keys', () => {
    expect(nextTabIndex('ArrowRight', 0, 5)).toBe(1);
    expect(nextTabIndex('ArrowRight', 4, 5)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, 5)).toBe(4);
    expect(nextTabIndex('ArrowLeft', 3, 5)).toBe(2);
    expect(nextTabIndex('Home', 3, 5)).toBe(0);
    expect(nextTabIndex('End', 1, 5)).toBe(4);
    expect(nextTabIndex('a', 1, 5)).toBeNull();
    expect(nextTabIndex('Enter', 1, 5)).toBeNull();
  });
});
