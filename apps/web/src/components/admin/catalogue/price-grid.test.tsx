import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { participationCell, type VersionDetail, type VersionRow } from '@/lib/pricing-panel';
import type { PackagePrices, SaveCells } from './package-setup';
import { PriceGrid, type GridPackage, type PriceGridState, usePriceGrid } from './price-grid';

// Task 19.fix-9: what the grid shows is what its save sends. These tests run the real `usePriceGrid` (server render, so
// effects do not run: the state is the first render's), call its `save`, and read the inputs of the grid it draws.

const S = participationCell('supporter', null);
const E = participationCell('runner_with_entry', 'd1');
const pkgOf = (max: number, supporter: boolean, nights: boolean): GridPackage => ({
  currency: 'AUD', maxExtraNightsBefore: 0, maxExtraNightsAfter: nights ? 2 : 0,
  participationOptions: [{ type: 'runner_with_entry', enabled: true }, { type: 'supporter', enabled: supporter }],
  entryOptions: [{ raceDistance: { id: 'd1', name: { 'en-AU': 'Marathon' } } }],
  hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: { 'en-AU': 'Room' }, minOccupancy: 1, maxOccupancy: max }] }],
  extras: [],
});
const row = (over: Partial<VersionRow> = {}): VersionRow => ({ id: 'd', packageId: 'p', currency: 'AUD', status: 'draft', version: 2, label: 'Changes of 19 Dec 2026', validFrom: null, validTo: null, publishedAt: null, createdAt: '2027-01-02T00:00:00Z', ...over });
function pricesWith(over: Partial<PackagePrices>, sent: Array<{ changes: Record<string, string>; base: Record<string, string> }>): PackagePrices {
  const save: SaveCells = async (changes, base) => {
    sent.push({ changes, base });
    return { ok: true, message: '' };
  };
  return {
    list: { currentId: null, lastId: null, items: [] }, access: 'ok', draft: null, current: null, choice: { kind: 'none' },
    saved: {}, inForce: null, dropped: 0, canEdit: true, busy: false, unsaved: new Set(), markDirty: () => undefined, save, reload: async () => undefined,
    ...over,
  } as PackagePrices;
}
/** Renders a component that calls the real hook; returns what it returned and the grid it draws. */
function run(prices: PackagePrices, pkg: GridPackage): { grid: PriceGridState; html: string } {
  let grid: PriceGridState | null = null;
  function Probe() {
    grid = usePriceGrid(prices, pkg);
    return <PriceGrid grid={grid} prices={prices} currency="AUD" packageId="p" />;
  }
  const html = renderToStaticMarkup(<Probe />);
  return { grid: grid!, html };
}
/** Every input of the drawn grid, by id, with its value. */
const inputs = (html: string) => Object.fromEntries([...html.matchAll(/<input id="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
const idOf = (cell: string) => `grid-${cell.replace(/[^a-zA-Z0-9-]/g, '_')}`;
const table = [1, 2, 3, 4].flatMap((max) => [true, false].flatMap((supporter) => [true, false].map((nights) => [max, supporter, nights] as const)));

describe('usePriceGrid: what shows is what is saved', () => {
  it.each(table)('a room for up to %i, supporters %s, extra nights %s, nothing saved yet', async (max, supporter, nights) => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const { grid, html } = run(pricesWith({}, sent), pkgOf(max, supporter, nights));
    const shown = inputs(html);
    // Every price the grid can take has an input; only the supporter's shows something (0.00).
    expect(Object.keys(shown).sort()).toEqual(grid.cells.map(idOf).sort());
    expect(Object.entries(shown).filter(([, v]) => v !== '')).toEqual(supporter ? [[idOf(S), '0.00']] : []);
    expect(grid.dirty).toBe(supporter);
    expect(grid.typed).toBe(0);
    expect(grid.shown.map((x) => x.label)).toEqual(supporter ? ['Supporter (not racing)'] : []);
    expect(html.includes('Free for supporters unless you change it.')).toBe(supporter);
    expect(html).not.toContain('Keep A$');
    // The save sends exactly the boxes that show something not saved, compared with what was saved (nothing).
    expect(await grid.save()).toBe(true);
    if (supporter) expect(sent).toEqual([{ changes: { [S]: '0.00' }, base: Object.fromEntries(grid.cells.map((c) => [c, ''])) }]);
    else expect(sent).toEqual([]);
  });

  it('the hint is tied to the supporter\'s input, and "Save prices" is on with "Not saved yet."', () => {
    const { html } = run(pricesWith({}, []), pkgOf(2, true, false));
    expect(html).toMatch(new RegExp(`id="${idOf(S)}"[^>]*aria-describedby="[^"]*${idOf(S)}-suggested[^"]*"`));
    expect(html).toContain(`id="${idOf(S)}-suggested"`);
    expect(html).toMatch(/<button class="btn btn--plain" type="submit">Save prices<\/button>/);
    expect(html).toContain('Not saved yet.');
  });

  it('a saved supporter price shows as saved and is not sent again', async () => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const { grid, html } = run(pricesWith({ saved: { [S]: '25.00', [E]: '450.00' } }, sent), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('25.00');
    expect(grid.dirty).toBe(false);
    expect(await grid.save()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('read only: no suggestion, the supporter says "No price", never "A$0.00"', () => {
    const { grid, html } = run(pricesWith({ canEdit: false }, []), pkgOf(2, true, false));
    expect(grid.dirty).toBe(false);
    expect(grid.shown).toEqual([]);
    expect(html).not.toContain('A$0.00');
    expect(html).toContain('No price<span class="visually-hidden"> Supporter (not racing): price per person (AUD)</span>');
  });

  it.each([
    ['the fresh draft could not be read', { choice: { kind: 'draft', draft: row() }, draft: null, list: { currentId: null, lastId: null, items: [row()] } }],
    ['the prices in force could not be read (review 19.fix-9, round 2)', { current: null, list: { currentId: 'pub', lastId: 'pub', items: [row({ id: 'pub', status: 'published', publishedAt: '2027-01-01T00:00:00Z' })] } }],
  ] as const)('%s: no 0.00 shown, nothing sent', async (_n, over) => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const { grid, html } = run(pricesWith(over as unknown as Partial<PackagePrices>, sent), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('');
    expect(await grid.save()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('a supporter price in force but not in the draft (emptied, or a draft made without it): the box stays empty, nothing is sent', async () => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const draft: VersionDetail = { ...row(), rates: { roomRates: [], participationRates: [], extraRates: [] }, missing: [{ kind: 'participation', participationType: 'supporter', raceDistanceId: null }] };
    const { grid, html } = run(pricesWith({ draft, choice: { kind: 'draft', draft: row() }, list: { currentId: 'pub', lastId: 'pub', items: [row()] }, inForce: { [S]: '300.00' } }, sent), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('');
    expect(html).not.toContain('Free for supporters unless you change it.');
    expect(grid.shown).toEqual([]);
    expect(grid.missing).toEqual([{ cell: S, label: 'Supporter (not racing)', pending: false }]);
    expect(await grid.save()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('the prices customers see could not be read: no 0.00, no "Customers see no price now", and it says so', () => {
    const draft: VersionDetail = { ...row(), rates: { roomRates: [], participationRates: [], extraRates: [] }, missing: [] };
    const { html } = run(pricesWith({ draft, choice: { kind: 'draft', draft: row() }, current: null, inForce: null, list: { currentId: 'pub', lastId: 'pub', items: [row()] } }, []), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('');
    expect(html).not.toContain('Customers see no price now');
    expect(html).toContain('The prices customers see now could not be read.');
  });

  it('not the first entry (the draft has a race entry price): the supporter box is empty, with a real "Use A$0.00" button, and nothing is sent', async () => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const { grid, html } = run(pricesWith({ saved: { [E]: '450.00' } }, sent), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('');
    expect(html).not.toContain('Free for supporters unless you change it.');
    expect(html).toContain('<button type="button" class="btn btn--plain" data-testid="use-free-supporter">Use A$0.00 (free for supporters)</button>');
    expect(grid.shown).toEqual([]);
    expect(await grid.save()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('no "Use A$0.00" without leave to change prices, when the prices in force were not read, or when the box holds a price', () => {
    expect(run(pricesWith({ saved: { [E]: '450.00' }, canEdit: false }, []), pkgOf(2, true, false)).html).not.toContain('use-free-supporter');
    expect(run(pricesWith({ saved: { [E]: '450.00' }, current: null, list: { currentId: 'pub', lastId: 'pub', items: [row({ id: 'pub', status: 'published', publishedAt: '2027-01-01T00:00:00Z' })] } }, []), pkgOf(2, true, false)).html).not.toContain('use-free-supporter');
    expect(run(pricesWith({ saved: { [E]: '450.00', [S]: '25.00' } }, []), pkgOf(2, true, false)).html).not.toContain('use-free-supporter');
    // The first entry shows the free price itself, so no button either.
    expect(run(pricesWith({}, []), pkgOf(2, true, false)).html).not.toContain('use-free-supporter');
  });

  it('a version scheduled to start later: no free price offered (it may price the supporter), and it is said', async () => {
    const sent: Array<{ changes: Record<string, string>; base: Record<string, string> }> = [];
    const { grid, html } = run(pricesWith({ list: { currentId: null, lastId: 'later', items: [row({ id: 'later', status: 'published', publishedAt: '2027-01-01T00:00:00Z', validFrom: '2027-06-01T00:00:00Z' })] } }, sent), pkgOf(2, true, false));
    expect(inputs(html)[idOf(S)]).toBe('');
    expect(html).not.toContain('Free for supporters unless you change it.');
    expect(html).not.toContain('use-free-supporter');
    expect(html).toContain('Prices are scheduled to start later.');
    expect(await grid.save()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('the summary names what the API says is missing, with "(not saved yet)" for a box waiting to be saved', () => {
    const draft: VersionDetail = { ...row(), rates: { roomRates: [], participationRates: [], extraRates: [] }, missing: [{ kind: 'room', roomOptionId: 'r1', occupancy: 2 }, { kind: 'participation', participationType: 'supporter', raceDistanceId: null }] };
    const { html } = run(pricesWith({ draft, choice: { kind: 'draft', draft: row() }, list: { currentId: null, lastId: null, items: [row()] } }, []), pkgOf(2, true, false));
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('2 prices are still missing. Still to price:');
    expect(text).toContain('Old Camp: Room, 2 people');
    expect(text).toContain('Supporter (not racing) (not saved yet)');
    const one: VersionDetail = { ...draft, missing: [{ kind: 'room', roomOptionId: 'r1', occupancy: 2 }] };
    const single = run(pricesWith({ draft: one, choice: { kind: 'draft', draft: row() }, list: { currentId: null, lastId: null, items: [row()] } }, []), pkgOf(2, true, false)).html;
    expect(single).toContain('1 price is still missing.');
    expect(single).not.toContain('1 prices');
  });

});
