import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PackageReadinessView } from '@mt/shared';
import { cellLabels, gridPending, shownNotSaved } from '@/lib/package-editor-panel';
import { cellEdited, initPriceForm, reconcilePriceForm, typeInto } from '@/lib/package-setup';
import { extraCell, participationCell, roomCell, type VersionDetail, type VersionRow } from '@/lib/pricing-panel';
import { ChangeList, MissingPrices, PackageActionBar, discardPath } from './package-action-bar';
import { ExistingExtraChoice, NewExtraRow, PlacesField, extraFailure, extraTerms } from './package-editor-forms';
import type { PackagePrices } from './package-setup';
import { PriceGrid, gridGroups, type GridPackage, type PriceGridState } from './price-grid';
import { CREATE_POOL } from './stock-pools';

// Task 19.6: the pieces of the package editor. The whole flow runs in e2e/package-editor.spec.ts.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const pkg = (over: Partial<GridPackage> = {}): GridPackage => ({
  currency: 'AUD', maxExtraNightsBefore: 0, maxExtraNightsAfter: 0,
  participationOptions: [{ type: 'runner_with_entry', enabled: true }, { type: 'runner_own_entry', enabled: false }, { type: 'supporter', enabled: true }],
  entryOptions: [{ raceDistance: { id: 'd1', name: { 'en-AU': 'Marathon' } } }],
  hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: { 'en-AU': 'Twin room' }, minOccupancy: 1, maxOccupancy: 2 }, { id: 'r2', name: { 'en-AU': 'Family room' }, minOccupancy: 3, maxOccupancy: 4 }] }],
  extras: [{ id: 'x1', name: { 'en-AU': 'Cruise' }, pricingUnit: 'per_person' }, { id: 'x2', name: { 'en-AU': 'Transfer' }, pricingUnit: 'per_booking' }],
  ...over,
});
const row = (over: Partial<VersionRow> = {}): VersionRow => ({ id: 'd', packageId: 'p', currency: 'AUD', status: 'draft', version: 2, label: 'Changes of 19 Dec 2026', validFrom: null, validTo: null, publishedAt: null, createdAt: '2027-01-02T00:00:00Z', ...over });
const draft = (rates: VersionDetail['rates'] = { roomRates: [], participationRates: [], extraRates: [] }, missing: VersionDetail['missing'] = []): VersionDetail => ({ ...row(), rates, missing });
const prices = (over: Partial<PackagePrices> = {}): PackagePrices => ({
  list: { currentId: null, lastId: null, items: [row()] }, access: 'ok', draft: draft(), current: null, choice: { kind: 'draft', draft: row() },
  saved: {}, inForce: null, dropped: 0, canEdit: true, busy: false, unsaved: new Set(), markDirty: () => undefined, save: async () => ({ ok: true, message: '' }), reload: async () => undefined,
  ...over,
} as PackagePrices);
/**
 * The grid's state as usePriceGrid builds it, for a given form, with the same pure functions (task 19.fix-9: `dirty` is
 * anything a save would send, typed or suggested; `shown` the suggested prices not saved yet). The hook itself is tested
 * in price-grid.test.tsx.
 */
function gridState(p: GridPackage, form: ReturnType<typeof initPriceForm>, over: Partial<PriceGridState> = {}): PriceGridState {
  const shape = gridGroups(p);
  const labels = cellLabels(p);
  const suggested = over.suggested ?? new Set<string>();
  const pending = gridPending(form, suggested);
  return {
    ...shape, labels, form, typed: shape.cells.filter((c) => cellEdited(form, c)).length, dirty: Object.keys(pending.changes).length > 0, suggested,
    pending: pending.changes, shown: shownNotSaved(form, suggested).map((cell) => ({ cell, label: labels[cell] ?? 'Something this package no longer has' })), missing: null, offerFree: true,
    errors: new Map(), message: null, save: async () => true, reset: () => undefined, type: () => undefined, setMessage: () => undefined, ...over,
  } as PriceGridState;
}
const readiness = (over: Partial<PackageReadinessView> = {}): PackageReadinessView => ({
  packageId: 'p', saleStatus: 'draft', ready: false, canOpenNow: false, missing: [{ code: 'deposit_not_configured', step: 'deposit', message: 'x' }],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'todo', deposit: 'todo', publish: 'todo' }, ...over,
});

describe('gridGroups: one grid of prices', () => {
  it('rooms by number of people (only the sizes a room takes), travellers, extras', () => {
    const g = gridGroups(pkg());
    expect(g.columns).toBe(4);
    expect(g.groups.map((x) => x.key)).toEqual(['rooms', 'travellers', 'extras']);
    expect(g.cells).toEqual([
      roomCell('r1', 1, 'price'), roomCell('r1', 2, 'price'), roomCell('r2', 3, 'price'), roomCell('r2', 4, 'price'),
      participationCell('runner_with_entry', 'd1'), participationCell('supporter', null), extraCell('x1'), extraCell('x2'),
    ]);
  });
  it('extra nights get their own rows only when the package offers them', () => {
    const g = gridGroups(pkg({ maxExtraNightsAfter: 2 }));
    expect(g.groups.map((x) => x.key)).toEqual(['rooms', 'nights', 'travellers', 'extras']);
    expect(g.cells).toContain(roomCell('r2', 4, 'night'));
  });
  it('entries only when runners with the entry included can book', () => {
    const g = gridGroups(pkg({ participationOptions: [{ type: 'supporter', enabled: true }] }));
    expect(g.cells).not.toContain(participationCell('runner_with_entry', 'd1'));
  });
});

describe('PriceGrid', () => {
  const saved = { [roomCell('r1', 1, 'price')]: '1200.00', [roomCell('r1', 2, 'price')]: '900.00' };
  it('every input has a label that says what, how many people and the currency; sizes a room does not take are marked', () => {
    const p = pkg();
    const html = renderToStaticMarkup(<PriceGrid grid={gridState(p, initPriceForm(saved, saved))} prices={prices({ saved })} currency="AUD" packageId="p" />);
    const words = text(html);
    expect(words).toContain('Old Camp: Twin room, 2 people: price per person (AUD)');
    expect(words).toContain('Old Camp: Family room, 4 people: price per person (AUD)');
    expect(words).toContain('Race entry: Marathon: price per runner (AUD)');
    expect(words).toContain('Transfer: price per booking (AUD)');
    expect(words).toContain('Not offered');
    expect((html.match(/<input /g) ?? []).length).toBe(8);
    expect(html).toContain('value="1200.00"');
    // Only one way to save, and the draft is named by its date.
    expect((html.match(/>Save prices</g) ?? []).length).toBe(1);
    expect(words).toContain('Your changes are kept in “Changes of 19 Dec 2026” until you publish them.');
    expect(words).toContain('Customers see no prices for this package yet.');
    expect(html).not.toMatch(/Publish/);
  });

  it('a typed price whose saved price changed elsewhere shows the new one, marked was/now and described by the input (16.3)', () => {
    const p = pkg();
    const cell = roomCell('r1', 2, 'price');
    const typed = typeInto(initPriceForm(saved, saved), cell, '850');
    const after = { ...saved, [cell]: '880.00' };
    const form = reconcilePriceForm(typed, gridGroups(p).cells, after, after);
    const html = renderToStaticMarkup(<PriceGrid grid={gridState(p, form)} prices={prices({ saved: after })} currency="AUD" packageId="p" />);
    const id = `grid-${cell.replace(/[^a-zA-Z0-9-]/g, '_')}`;
    const input = new RegExp(`<input id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
    expect(input).toContain('value="880.00"');
    expect(input).toMatch(new RegExp(`aria-describedby="[^"]*${id}-changed`));
    expect(text(html)).toContain('was A$900.00, now A$880.00');
  });

  it('shows what customers see now only beside a price that differs from it', () => {
    const p = pkg();
    const live = { ...saved };
    const draftCells = { ...saved, [roomCell('r1', 2, 'price')]: '850.00' };
    const html = renderToStaticMarkup(<PriceGrid grid={gridState(p, initPriceForm(draftCells, draftCells))} prices={prices({ saved: draftCells, inForce: live })} currency="AUD" packageId="p" />);
    expect((text(html).match(/Customers see A\$900\.00 now/g) ?? []).length).toBe(1);
    expect(text(html)).not.toContain('Customers see A$1,200.00 now');
  });

  it('an older draft is named and said to be unused, with the prices customers see (16.3 notices)', () => {
    const p = pkg();
    const current = { ...row({ id: 'c', status: 'published', label: 'Launch prices' }), rates: { roomRates: [], participationRates: [], extraRates: [] }, missing: [] };
    const html = renderToStaticMarkup(<PriceGrid grid={gridState(p, initPriceForm(saved, saved))} prices={prices({ saved, draft: null, current, choice: { kind: 'stale', draft: row({ label: 'Old spring prices' }) } })} currency="AUD" packageId="p" />);
    const words = text(html);
    expect(words).toContain('Customers see the prices of “Launch prices”.');
    expect(words).toContain('An older draft, “Old spring prices”, was made before the prices customers see now, so it is not used here.');
  });

  it('without the right to change prices the amounts are text, not inputs', () => {
    const p = pkg();
    const html = renderToStaticMarkup(<PriceGrid grid={gridState(p, initPriceForm(saved, saved))} prices={prices({ saved, canEdit: false })} currency="AUD" packageId="p" />);
    expect(html).not.toContain('<input');
    expect(text(html)).toContain('A$1,200.00');
    expect(html).not.toContain('Save prices');
  });
});

describe('PackageActionBar', () => {
  const bar = (over: { prices?: PackagePrices; grid?: PriceGridState; saleStatus?: string; readiness?: PackageReadinessView } = {}) => renderToStaticMarkup(
    <PackageActionBar
      base="/admin/catalogue/packages/p" packageId="p" saleStatus={over.saleStatus ?? 'draft'} version={3} readiness={over.readiness ?? readiness()}
      prices={over.prices ?? prices()} grid={over.grid ?? gridState(pkg(), initPriceForm({}, {}))} offersExtraNights={false} onDone={() => undefined} onDuplicate={() => undefined}
    />,
  );
  const live = { roomRates: [{ roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: '90000', extraNightPerPersonMinor: '0' }], participationRates: [], extraRates: [] };
  const changed = { ...live, roomRates: [{ ...live.roomRates[0]!, pricePerPersonMinor: '85000' }] };

  it('is a labelled region with the state in a live sentence, and "Duplicate package" under More', () => {
    const html = bar();
    expect(html).toMatch(/role="region" aria-label="Package actions"/);
    expect(html).toMatch(/role="status" id="package-bar-state">Not ready to open yet: 1 thing to do/);
    expect(html).toMatch(/<summary[^>]*>More<\/summary>/);
    expect(text(html)).toContain('Duplicate package');
  });

  it('draft and not ready: "Open for booking" is the main action, inactive and described by what is missing', () => {
    expect(bar()).toMatch(/<button type="button" class="btn" aria-disabled="true" aria-describedby="open-missing">Open for booking<\/button>/);
  });

  it('a change saved in the draft: "Publish changes" leads, with "Discard" and "Open for booking" beside', () => {
    const p = prices({ draft: draft(changed), inForce: { [roomCell('r1', 2, 'price')]: '900.00', [roomCell('r1', 2, 'night')]: '0.00' } });
    const html = bar({ prices: p });
    expect(text(html)).toContain('You have 1 unpublished price change.');
    expect(html.indexOf('>Publish changes<')).toBeGreaterThan(-1);
    expect(html.indexOf('>Publish changes<')).toBeLessThan(html.indexOf('>Discard<'));
    expect(html).toContain('>Open for booking<');
  });

  it('open and without the right to change prices: no "Publish changes" at all, only the state', () => {
    const html = bar({ saleStatus: 'open', readiness: readiness({ saleStatus: 'open', missing: [], ready: true }), prices: prices({ canEdit: false }) });
    expect(html).not.toContain('Publish changes');
    expect(html).not.toContain('>Discard<');
    expect(text(html)).toContain('On sale.');
  });

  it('discards only at the version the page counted', () => {
    expect(discardPath('d1', 7)).toBe('/admin/pricing/price-versions/d1?version=7');
  });

  it('a stale draft is not counted as unpublished changes', () => {
    const p = prices({ draft: null, choice: { kind: 'stale', draft: row() }, inForce: { [roomCell('r1', 2, 'price')]: '900.00' } });
    expect(text(bar({ prices: p }))).not.toContain('unpublished');
  });

  it('open with nothing to publish: "Publish changes" stays visible, inactive, with the reason', () => {
    const html = bar({ saleStatus: 'open', readiness: readiness({ saleStatus: 'open', missing: [], ready: true }) });
    expect(html).toMatch(/<button type="button" class="btn" aria-disabled="true" aria-describedby="package-bar-state">Publish changes<\/button>/);
    expect(text(html)).toContain('On sale. Prices are up to date.');
    expect(html).not.toContain('>Discard<');
  });

  it('typed prices count before they are saved', () => {
    const p = pkg();
    const cell = roomCell('r1', 1, 'price');
    const html = bar({ grid: gridState(p, typeInto(initPriceForm({ [cell]: '' }, { [cell]: '' }), cell, '10')) });
    expect(text(html)).toContain('You have price changes that are not saved yet.');
    expect(html).toContain('>Publish changes<');
  });

  // Task 19.fix-9: the supporter's free price, shown and not saved, is named by the bar and makes "Publish changes" lead.
  it('a price shown and not saved is named beside the usual state, which keeps its main action, and there is no "Discard" for it', () => {
    const p = pkg();
    const S = participationCell('supporter', null);
    const suggested = new Set([S]);
    const html = bar({ grid: gridState(p, initPriceForm({ [S]: '' }, { [S]: '0.00' }), { suggested }) });
    expect(text(html)).toContain('Not ready to open yet: 1 thing to do (see Publish). 1 price is shown but not saved yet: Supporter (not racing).');
    expect(html).toMatch(/aria-disabled="true"[^>]*>Open for booking<\/button>/);
    expect(html).not.toContain('>Publish changes<');
    expect(html).not.toContain('>Discard<');
    // With saved changes too, both are said and "Discard" is there for the saved ones.
    const both = bar({ grid: gridState(p, initPriceForm({ [S]: '' }, { [S]: '0.00' }), { suggested }), prices: prices({ draft: draft(changed), inForce: { [roomCell('r1', 2, 'price')]: '900.00' } }) });
    expect(text(both)).toContain('1 unpublished price change. 1 price is shown but not saved yet: Supporter (not racing).');
    expect(both).toContain('>Discard<');
  });
});

describe('MissingPrices: the publish question when prices are missing (task 19.fix-9)', () => {
  it('names them, singular or plural, with a real button to the first', () => {
    const one = renderToStaticMarkup(<MissingPrices count={1} names={[{ cell: 'part|supporter|-', label: 'Supporter (not racing)' }]} onGo={() => undefined} />);
    expect(text(one)).toContain('1 price is still missing. Fill it in before publishing. Still to price: Supporter (not racing)');
    expect(one).not.toContain('1 prices');
    expect(one).toMatch(/<button type="button" class="btn">Fill in Supporter \(not racing\)<\/button>/);
    const two = renderToStaticMarkup(<MissingPrices count={2} names={[{ cell: 'a', label: 'A' }, { cell: 'b', label: 'B' }]} onGo={() => undefined} />);
    expect(text(two)).toContain('2 prices are still missing. Fill them in before publishing.');
    expect(two).toContain('Fill in A');
    // The API's count without names: said, and no button that goes nowhere.
    expect(renderToStaticMarkup(<MissingPrices count={3} names={[]} onGo={() => undefined} />)).not.toContain('<button');
  });
});

describe('ChangeList: what publishing changes', () => {
  const labels = cellLabels(pkg());
  it('lists each price, was and now, in the grid order, as the API saved them', () => {
    const order = gridGroups(pkg()).cells;
    const html = renderToStaticMarkup(<ChangeList order={order} labels={labels} changes={[
      { cell: extraCell('x1'), was: '', now: '89.50' },
      { cell: roomCell('r1', 2, 'price'), was: '900.00', now: '850.00' },
      { cell: 'extra|gone', was: '10.00', now: '' },
    ]} />);
    const words = text(html);
    expect(words).toContain('Old Camp: Twin room, 2 people: A$900.00 → A$850.00');
    expect(words).toContain('Cruise: no price → A$89.50');
    expect(words).toContain('Something this package no longer has: A$10.00 → no price');
    expect(words.indexOf('Twin room')).toBeLessThan(words.indexOf('Cruise'));
  });
  it('lists every change (none summarised), in a scrollable region the keyboard reaches', () => {
    const many = Array.from({ length: 40 }, (_v, i) => ({ cell: `extra|e${i}`, was: '', now: '1.00' }));
    const html = renderToStaticMarkup(<ChangeList labels={{}} changes={many} />);
    expect((html.match(/<li>/g) ?? []).length).toBe(40);
    expect(html).toMatch(/class="change-list" tabindex="0" role="region" aria-label="Prices that change"/);
    expect(text(html)).not.toMatch(/more\./i);
  });
});

describe('New extra and stock', () => {
  it('name, kind and price in one row; no price box without the right to change prices', () => {
    const html = renderToStaticMarkup(<NewExtraRow raceId="r" packageId="p" currency="AUD" prices={prices()} onChanged={() => undefined} />);
    expect(text(html)).toMatch(/Name.*Kind.*Price per person \(AUD\).*Add extra/);
    expect(renderToStaticMarkup(<NewExtraRow raceId="r" packageId="p" currency="AUD" prices={prices({ canEdit: false })} onChanged={() => undefined} />)).not.toContain('Price per person');
  });
  it('says what was made when a later step fails', () => {
    expect(extraFailure({ ok: false, step: 'offer', progress: { raceExtraId: 'x' }, result: { status: 409, body: { code: 'version_conflict' } } }, 'Cruise')).toMatchObject({ retry: true, text: expect.stringContaining('“Cruise” was added to this race\'s extras, but not to this package') });
    expect(extraFailure({ ok: false, step: 'price', progress: { raceExtraId: 'x', offerId: 'o' }, save: { ok: false, reason: 'stale', draftId: 'd' } }, 'Cruise')).toMatchObject({ retry: true, text: expect.stringContaining('“Cruise” is in this package, but its price was not saved') });
    expect(extraFailure({ ok: false, step: 'offer', progress: { raceExtraId: 'x', source: 'existing' } }, 'Transfer')).toMatchObject({ retry: true, text: expect.stringContaining('The existing “Transfer” was not added to this package') });
    expect(extraFailure({ ok: false, step: 'create', progress: {}, gone: true }, 'Cruise')).toMatchObject({ retry: false });
  });
  it('an existing extra of that name is shown with how it is sold, and its price box says per booking when it is', () => {
    const existing = { id: 'rx9', name: 'Airport transfer', kind: 'transfer', pricingUnit: 'per_booking', availableTo: 'runners', offeredHere: false };
    expect(extraTerms(existing)).toBe('Transfer, charged per booking, for runners only');
    const html = renderToStaticMarkup(<ExistingExtraChoice existing={existing} currency="AUD" price="45" onPrice={() => undefined} canPrice busy={false} onAdd={() => undefined} />);
    const words = text(html);
    expect(words).toContain('This race already has an extra called “Airport transfer”: Transfer, charged per booking, for runners only.');
    expect(words).toContain('Price per booking (AUD)');
    expect(words).toContain('Add the existing “Airport transfer”');
    const offered = text(renderToStaticMarkup(<ExistingExtraChoice existing={{ ...existing, offeredHere: true }} currency="AUD" price="45" onPrice={() => undefined} canPrice busy={false} onAdd={() => undefined} />));
    expect(offered).toContain('This package already offers “Airport transfer”.');
    expect(offered).not.toContain('Add the existing');
  });
  it('"Places available" creates the default stock; an existing one is used and said; other stock is under advanced', () => {
    const ctx = (v: string) => ({ id: 'f', values: { poolId: v }, update: () => undefined });
    const creating = text(renderToStaticMarkup(<PlacesField ctx={ctx(CREATE_POOL)} fieldKey="poolId" stockLabel="Room stock" pools={[]} createLabel="Twin rooms - Old Camp" />));
    expect(creating).toContain('Places available');
    expect(creating).toContain('Use other places (advanced)');
    const existing = text(renderToStaticMarkup(<PlacesField ctx={ctx(CREATE_POOL)} fieldKey="poolId" stockLabel="Room stock" pools={[{ id: 'p1', label: 'Twin rooms - Old Camp', capacity: 8 }]} createLabel="Twin rooms - Old Camp" />));
    expect(existing).toContain('Uses the places of “Twin rooms - Old Camp” (8 in all).');
    expect(existing).not.toContain('Places available');
  });
});
