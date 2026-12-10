import { afterEach, describe, expect, it, vi } from 'vitest';
import { detail, stubCatalogue, summary } from '@/test/catalogue-fixtures';
import { loadHome, MAX_SLIDES, MAX_TILES, orderTiles, tileStatus, type HomeTile } from './home';

afterEach(() => vi.unstubAllGlobals());

const tile = (slug: string, status: HomeTile['status']): HomeTile => ({ race: summary({ slug }), status });
const closed = detail({ editions: [{ year: 2027, startDate: '2027-05-01', endDate: null, dateStatus: 'confirmed', dateConfirmed: true, status: 'announced', notes: {}, itinerary: [], packages: [{ id: 'p', slug: 'x', name: {}, saleStatus: 'closed', checkInDate: '2027-04-29', checkOutDate: '2027-05-03', currency: 'AUD', guaranteedEntry: false, fromPrice: null, supporterFromPrice: null }] }] });

describe('tileStatus and orderTiles (17.5)', () => {
  it('open when a package is open, coming soon when none is, unknown when the detail could not be read', () => {
    expect(tileStatus(detail())).toBe('open');
    expect(tileStatus(closed)).toBe('soon');
    expect(tileStatus(detail({ editions: [] }))).toBe('soon');
    expect(tileStatus(null)).toBe('unknown');
    expect(tileStatus(undefined)).toBe('unknown');
  });
  it('puts open races first, then unknown, then coming soon, keeping the incoming order inside each group', () => {
    const ordered = orderTiles([tile('a', 'soon'), tile('b', 'open'), tile('c', 'unknown'), tile('d', 'open'), tile('e', 'soon')]);
    expect(ordered.map((x) => x.race.slug)).toEqual(['b', 'd', 'c', 'a', 'e']);
  });
});

describe('loadHome (17.5)', () => {
  it('uses the featured races for hero and tiles, and reads the collections', async () => {
    stubCatalogue({ featured: [summary({ slug: 'one' }), summary({ slug: 'two' })], collections: [{ slug: 'extreme', name: { 'en-AU': 'Most extreme' }, description: {}, automatic: false, raceCount: 2 }] });
    const home = await loadHome();
    expect(home.chosen).toBe(true);
    expect(home.slides.map((r) => r.slug)).toEqual(['one', 'two']);
    expect(home.tiles.map((x) => x.status)).toEqual(['open', 'open']);
    expect(home.collections.map((c) => c.slug)).toEqual(['extreme']);
  });
  it('with nothing featured the hero has no slides (brand block) and the tiles are the upcoming races', async () => {
    stubCatalogue({ search: { items: [summary({ slug: 'z' })], page: 1, pageSize: 12, total: 1 } });
    const home = await loadHome();
    expect(home.chosen).toBe(false);
    expect(home.slides).toEqual([]);
    expect(home.tiles.map((x) => x.race.slug)).toEqual(['z']);
  });
  it('caps slides and tiles', async () => {
    const many = Array.from({ length: 20 }, (_, i) => summary({ slug: `r${i}` }));
    stubCatalogue({ featured: many });
    const home = await loadHome();
    expect(home.slides).toHaveLength(MAX_SLIDES);
    expect(home.tiles).toHaveLength(MAX_TILES);
  });
  it('a failing collections list leaves the chips out and nothing else', async () => {
    stubCatalogue({ featured: [summary()], collections: 'down' });
    const home = await loadHome();
    expect(home.collections).toEqual([]);
    expect(home.tiles).toHaveLength(1);
  });
  it('a race whose detail cannot be read is neither open nor coming soon', async () => {
    stubCatalogue({ featured: [summary({ slug: 'gone' })], details: { gone: null } });
    expect((await loadHome()).tiles[0]!.status).toBe('unknown');
  });
  it('the catalogue being down gives an empty home, not an error', async () => {
    stubCatalogue({ status: 500 });
    expect(await loadHome()).toEqual({ slides: [], tiles: [], chosen: false, collections: [] });
  });
});
