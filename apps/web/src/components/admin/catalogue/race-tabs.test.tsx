import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RaceTabs } from './race-tabs';

describe('the tabs of a race page', () => {
  const html = renderToStaticMarkup(<RaceTabs raceId="r1" current="claims" />);

  it('are real links, one per tab, whose address says which tab it is', () => {
    expect(html.match(/<a /g)).toHaveLength(5);
    for (const href of ['/admin/races/r1', '/admin/races/r1?tab=editions', '/admin/races/r1?tab=page', '/admin/races/r1?tab=claims', '/admin/races/r1?tab=advanced']) expect(html).toContain(`href="${href}"`);
    expect(html).toContain('Editions &amp; packages');
    expect(html).toContain('Race page');
  });

  it('follow the tab pattern: a labelled tab list, one selected tab, and only that one in the tab order', () => {
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Sections of this race"');
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/aria-selected="false"/g)).toHaveLength(4);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(4);
    expect(html).toMatch(/id="race-tab-claims"[^>]*aria-selected="true"/);
    expect(html.match(/aria-controls="race-tabpanel"/g)).toHaveLength(5);
  });
});
