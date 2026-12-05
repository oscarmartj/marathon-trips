import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturedList, FeaturedRacesPanel, FeaturedToggle, moveId, purgeHome, savedMessage, type FeaturedRow } from './featured-races-panel';

// Task 15.1: the panel's pieces. The whole flow (feature, reorder, see the home, unfeature) runs in e2e/featured-races.spec.ts.
afterEach(() => vi.unstubAllGlobals());

const row = (n: number, over: Partial<FeaturedRow> = {}): FeaturedRow => ({ id: `id-${n}`, slug: `race-${n}`, name: { 'en-AU': `Race ${n}` }, version: 1, featuredRank: n, ...over });
const race = (over: Record<string, unknown> = {}) => ({ id: 'r1', status: 'published', isDemo: false, version: 3, featuredRank: null as number | null, ...over });

describe('moveId', () => {
  it.each([
    ['moves one up', ['a', 'b', 'c'], 'b', -1, ['b', 'a', 'c']],
    ['moves one down', ['a', 'b', 'c'], 'b', 1, ['a', 'c', 'b']],
    ['the first cannot go up', ['a', 'b', 'c'], 'a', -1, ['a', 'b', 'c']],
    ['the last cannot go down', ['a', 'b', 'c'], 'c', 1, ['a', 'b', 'c']],
    ['an unknown id changes nothing', ['a', 'b'], 'z', 1, ['a', 'b']],
    ['a single race stays put', ['a'], 'a', 1, ['a']],
  ] as const)('%s', (_n, ids, id, delta, expected) => {
    expect(moveId(ids, id, delta)).toEqual(expected);
  });

  it('does not change the list it is given', () => {
    const ids = ['a', 'b'];
    moveId(ids, 'a', 1);
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('FeaturedList', () => {
  const html = (items: FeaturedRow[], busy = false) => renderToStaticMarkup(<FeaturedList items={items} busy={busy} onMove={() => undefined} onRemove={() => undefined} />);

  it('is a real table with a caption, header cells and named buttons (no drag handles)', () => {
    const out = html([row(1), row(2), row(3)]);
    expect(out).toContain('<caption>');
    expect(out).toContain('scope="col"');
    expect(out).toContain('aria-label="Move Race 2 up"');
    expect(out).toContain('aria-label="Remove Race 3 from the home page"');
    expect(out).not.toMatch(/draggable|onDrag/);
  });

  it('disables up on the first row and down on the last', () => {
    const out = html([row(1), row(2)]);
    expect(out).toMatch(/data-move="id-1:up" disabled/);
    expect(out).toMatch(/data-move="id-2:down" disabled/);
    expect(out).not.toMatch(/data-move="id-1:down" disabled/);
    expect(out).not.toMatch(/data-move="id-2:up" disabled/);
  });

  it('disables every button while a change is saving', () => {
    expect(html([row(1), row(2)], true).match(/disabled/g)?.length).toBe(6);
  });
});

describe('FeaturedToggle', () => {
  const html = (r: ReturnType<typeof race>) => renderToStaticMarkup(<FeaturedToggle race={r} onChange={() => undefined} />);

  it('offers to feature a published race', () => {
    const out = html(race());
    expect(out).toContain('Feature on home page');
    expect(out).toContain('aria-pressed="false"');
    expect(out).not.toMatch(/<button[^>]*disabled/);
  });

  it.each([
    ['a draft', race({ status: 'draft' }), 'Publish this race before it can be featured.'],
    ['an archived race', race({ status: 'archived' }), 'Publish this race before it can be featured.'],
    ['a demo race', race({ isDemo: true }), 'Demo races cannot be featured.'],
  ])('disables the button for %s and says why', (_n, r, why) => {
    const out = html(r);
    expect(out).toMatch(/<button[^>]*disabled/);
    expect(out).toContain(why);
    expect(out).toContain('aria-describedby="featured-reason"');
  });

  it('shows the position and offers removal for a featured race', () => {
    const out = html(race({ featuredRank: 2 }));
    expect(out).toContain('number 2 in the list');
    expect(out).toContain('Remove from home page');
    expect(out).toContain('aria-pressed="true"');
  });
});

describe('purge and messages', () => {
  it('asks this web server to purge with the CSRF header, and reports anything but ok:true as not live', async () => {
    const fetchFn = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchFn);
    expect(await purgeHome()).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('/admin/races/featured/refresh', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-MT-CSRF': '1' }) }));
    for (const reply of [Response.json({ ok: false }, { status: 503 }), Response.json({}, { status: 403 }), new Response('x', { status: 200 })]) {
      vi.stubGlobal('fetch', vi.fn(async () => reply));
      expect(await purgeHome()).toBe(false);
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await purgeHome()).toBe(false);
  });

  it('says honestly whether the home page already shows the change', () => {
    expect(savedMessage(true)).toContain('shows the change now');
    expect(savedMessage(false)).toContain('up to a minute');
  });

  it('starts with a loading status for screen readers and a live region for announcements', () => {
    const out = renderToStaticMarkup(<FeaturedRacesPanel />);
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-live="polite"');
  });
});
