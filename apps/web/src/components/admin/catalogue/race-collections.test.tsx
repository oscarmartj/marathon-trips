import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RaceCollectionsPanel } from './race-collections-panel';

// Task 17.3: the markup of the Collections section before its data loads. Saving, refusals and axe run in e2e/race-collections.spec.ts.
describe('RaceCollectionsPanel', () => {
  const html = renderToStaticMarkup(<RaceCollectionsPanel />);
  it('has a heading, help text and a loading status', () => {
    expect(html).toContain('id="race-collections-title"');
    expect(html).toContain('Groups of races that visitors can filter by');
    expect(html).toContain('role="status"');
  });
  it('the new collection form labels every field and marks the name as required', () => {
    for (const id of ['name', 'slug', 'description', 'displayOrder', 'published']) expect(html).toContain(`for="collection-new-${id}"`);
    expect(html).toMatch(/id="collection-new-name"[^>]*required/);
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('Add collection');
  });
});
