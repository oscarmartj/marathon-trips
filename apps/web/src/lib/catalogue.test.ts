import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogueUnavailableError, filtersToSearch, getRace, parseFilters, racesHref } from './catalogue';

describe('race finder filters', () => {
  it('reads every filter from the URL and writes them back unchanged (so a reload keeps them)', () => {
    const params = { q: 'sydney', distance: 'half', type: 'road', month: '5', country: 'au', year: '2027', page: '2' };
    const filters = parseFilters(params);
    expect(filters).toEqual({ q: 'sydney', distance: 'half', type: 'road', month: '5', country: 'AU', year: '2027', page: 2 });
    expect(parseFilters(Object.fromEntries(new URLSearchParams(filtersToSearch(filters))))).toEqual(filters);
  });

  it('combines filters into one query string in a stable order', () => {
    expect(filtersToSearch({ month: '5', distance: 'marathon', country: 'NZ' })).toBe('distance=marathon&month=5&country=NZ');
    expect(racesHref({})).toBe('/races');
    expect(racesHref({ distance: 'half', page: 3 })).toBe('/races?distance=half&page=3');
  });

  it('drops unknown or invalid values instead of passing them to the API', () => {
    expect(parseFilters({ distance: 'sprint', month: '13', country: 'AUS', year: '1999', type: 'x', q: '  ', page: '0', other: 'a' })).toEqual({});
    expect(parseFilters({ month: ['3', '4'] })).toEqual({ month: '3' });
    // Task 17.5: the collection links of the home page filter the list; a bad slug is dropped like any other filter.
    expect(parseFilters({ collection: 'big-city' })).toEqual({ collection: 'big-city' });
    expect(parseFilters({ collection: 'Big City!' })).toEqual({});
    expect(racesHref({ collection: 'leaving-soon', month: '5' })).toBe('/races?month=5&collection=leaving-soon');
  });

  it('never sends page 1 or empty values', () => {
    expect(filtersToSearch({ q: '', page: 1 })).toBe('');
  });
});

describe('text the API cannot accept', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is dropped from the finder like any other filter it cannot use', () => {
    for (const q of ['a\u0000b', 'a\ud800', '\udc00']) expect(parseFilters({ q, distance: 'half' })).toEqual({ distance: 'half' });
    expect(parseFilters({ q: 'Zoë 🏃' })).toEqual({ q: 'Zoë 🏃' });
  });

  it('shows an address that holds it as not found, and any other refusal as unavailable', async () => {
    const answer = (status: number, code: string) => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code }, { status })));
    answer(400, 'invalid_text');
    await expect(getRace('a\u0000b')).resolves.toBeNull();
    answer(400, 'bad_request');
    await expect(getRace('abc')).rejects.toBeInstanceOf(CatalogueUnavailableError);
    answer(500, 'unexpected_error');
    await expect(getRace('abc')).rejects.toBeInstanceOf(CatalogueUnavailableError);
  });
});
