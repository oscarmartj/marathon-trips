import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOM_TYPES } from '@mt/shared';
import { describe, expect, it } from 'vitest';
import {
  addExtraWithPrice, addHotelInCity, barState, cellLabels, draftLabelFor, firstPriceEntry, gridPending, mapBounded, missingPrices, namesOf, newExtraProblem, newHotelProblem, occupancyFor,
  readMissingReport, readMissingReports, roomTypePoolLabel, sameName, shownNotSaved, startCells, suggestedCells, suggestionAllowed, unpublishedChanges,
  type BarInput, type SuggestionView,
} from './package-editor-panel';
import { cellEdited, initPriceForm, priceFormSaved, priceFormSubmission, reconcilePriceForm, saveItemPrices, typeInto, type Caller } from './package-setup';
import { extraCell, participationCell, roomCell, type RatesJson, type VersionRow } from './pricing-panel';

// Task 19.6 (plan docs/plans/19.6.md): the package editor's defaults, its sticky bar, the count of unpublished price
// changes, and the in-place creations driven against a fake API, so every call made (and every call never made) shows.

type Reply = { status: number; body: unknown };
function fakeApi(replies: Record<string, Reply[]>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const call: Caller = async (path, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path, body: init.body });
    const next = replies[`${method} ${path}`]?.shift();
    if (!next) throw new Error(`unexpected ${method} ${path}`);
    return next as never;
  };
  const count = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).length;
  return { call, calls, count };
}
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const row = (over: Partial<VersionRow>): VersionRow => ({ id: 'v', packageId: 'p', currency: 'AUD', status: 'draft', version: 1, label: 'L', validFrom: null, validTo: null, publishedAt: null, createdAt: '2027-01-01T00:00:00Z', ...over });
const noRates: RatesJson = { roomRates: [], participationRates: [], extraRates: [] };

describe('defaults', () => {
  it('occupancy follows the room type and every room type has one', () => {
    expect(ROOM_TYPES.map((r) => [r, occupancyFor(r)])).toEqual([
      ['single', { min: 1, max: 1 }], ['twin', { min: 1, max: 2 }], ['double', { min: 1, max: 2 }],
      ['triple', { min: 1, max: 3 }], ['quad', { min: 1, max: 4 }], ['other', { min: 1, max: 2 }],
    ]);
    expect(occupancyFor('unknown')).toEqual({ min: 1, max: 2 });
  });

  it('one stock per room type and hotel, named so', () => {
    expect(roomTypePoolLabel('Old Camp', 'twin')).toBe('Twin rooms - Old Camp');
    expect(roomTypePoolLabel('Old Camp', 'double')).not.toBe(roomTypePoolLabel('Old Camp', 'twin'));
  });

  it('a new draft is named by its day in the business time zone', () => {
    // 15:30 UTC on 18 Dec is already 19 Dec in Brisbane.
    expect(draftLabelFor(new Date('2026-12-18T15:30:00Z'))).toBe('Changes of 19 Dec 2026');
    expect(draftLabelFor(new Date('2026-12-18T13:30:00Z'))).toBe('Changes of 18 Dec 2026');
  });

  it('names are compared without case, spacing or accents', () => {
    expect(sameName('  Café  tour', 'cafe TOUR')).toBe(true);
    expect(sameName('Cafe tour', 'Cafe tours')).toBe(false);
  });
});

describe('unpublishedChanges', () => {
  const live = { [roomCell('r1', 1, 'price')]: '1200.00', [roomCell('r1', 1, 'night')]: '0.00', [extraCell('x1')]: '99.50' };
  const args = { fresh: true, offersExtraNights: false };
  it.each([
    ['nothing changed', { ...live }, []],
    ['"250" and "250.00" are the same', { ...live, [extraCell('x1')]: '99.5' }, []],
    ['one price changed', { ...live, [roomCell('r1', 1, 'price')]: '1100.00' }, [{ cell: roomCell('r1', 1, 'price'), was: '1200.00', now: '1100.00' }]],
    ['a new price', { ...live, [participationCell('supporter', null)]: '0.00' }, [{ cell: participationCell('supporter', null), was: '', now: '0.00' }]],
    ['a price removed', { [roomCell('r1', 1, 'price')]: '1200.00', [roomCell('r1', 1, 'night')]: '0.00' }, [{ cell: extraCell('x1'), was: '99.50', now: '' }]],
    ['the hidden night price of a room is not a change of its own', { ...live, [roomCell('r2', 2, 'price')]: '800.00', [roomCell('r2', 2, 'night')]: '0.00' }, [{ cell: roomCell('r2', 2, 'price'), was: '', now: '800.00' }]],
  ] as const)('%s', (_n, draft, want) => {
    expect(unpublishedChanges(draft, live, args)).toEqual(want);
  });
  it('counts night prices where the package offers extra nights', () => {
    expect(unpublishedChanges({ ...live, [roomCell('r1', 1, 'night')]: '90.00' }, live, { fresh: true, offersExtraNights: true })).toHaveLength(1);
  });
  it('a stale draft, or none, has nothing to publish', () => {
    expect(unpublishedChanges({ [extraCell('x1')]: '1.00' }, live, { fresh: false, offersExtraNights: false })).toEqual([]);
    expect(unpublishedChanges(null, live, args)).toEqual([]);
  });
  it('with nothing in force every draft price is a change', () => {
    expect(unpublishedChanges({ [extraCell('x1')]: '5.00' }, null, args)).toEqual([{ cell: extraCell('x1'), was: '', now: '5.00' }]);
  });
});

describe('cellLabels', () => {
  it('names every cell in plain words', () => {
    const l = cellLabels({
      hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: { 'en-AU': 'Twin room' }, minOccupancy: 1, maxOccupancy: 2 }] }],
      entryOptions: [{ raceDistance: { id: 'd1', name: { 'en-AU': 'Marathon' } } }],
      extras: [{ id: 'x1', name: { 'en-AU': 'Cruise' } }],
    });
    expect(l[roomCell('r1', 1, 'price')]).toBe('Old Camp: Twin room, 1 person');
    expect(l[roomCell('r1', 2, 'price')]).toBe('Old Camp: Twin room, 2 people');
    expect(l[roomCell('r1', 2, 'night')]).toBe('Old Camp: Twin room, 2 people, extra night');
    expect(l[participationCell('runner_with_entry', 'd1')]).toBe('Race entry: Marathon');
    expect(l[participationCell('supporter', null)]).toBe('Supporter (not racing)');
    expect(l[extraCell('x1')]).toBe('Cruise');
    expect(l[roomCell('r1', 3, 'price')]).toBeUndefined();
  });
});

describe('barState: one main action, always there', () => {
  const base: BarInput = { saleStatus: 'draft', canOpenNow: false, missingCount: 2, canEditPrices: true, typed: 0, unpublished: 0 };
  it.each([
    ['draft, not ready', {}, { message: 'notReady', primary: 'open', secondary: [] }],
    ['draft, one thing left', { missingCount: 1 }, { message: 'notReadyOne', primary: 'open', secondary: [] }],
    ['draft, ready', { canOpenNow: true, missingCount: 0 }, { message: 'ready', primary: 'open', secondary: [] }],
    ['open, nothing to publish', { saleStatus: 'open', canOpenNow: false, missingCount: 0 }, { message: 'upToDate', primary: 'publishIdle', secondary: [] }],
    ['open, without price rights: no publish at all', { saleStatus: 'open', canEditPrices: false }, { message: 'onSale', primary: 'none', secondary: [] }],
    ['open, one change saved in the draft', { saleStatus: 'open', unpublished: 1 }, { message: 'unpublishedOne', primary: 'publish', secondary: ['discard'] }],
    ['open, three changes', { saleStatus: 'open', unpublished: 3 }, { message: 'unpublished', primary: 'publish', secondary: ['discard'] }],
    ['open, typed and not saved', { saleStatus: 'open', typed: 2 }, { message: 'typed', primary: 'publish', secondary: ['discard'] }],
    ['typed and saved changes', { saleStatus: 'open', typed: 1, unpublished: 4 }, { message: 'typedAndUnpublished', primary: 'publish', secondary: ['discard'] }],
    ['draft with changes keeps "Open for booking" beside', { unpublished: 2 }, { message: 'unpublished', primary: 'publish', secondary: ['discard', 'open'] }],
    ['without price rights, changes are not offered', { unpublished: 2, canEditPrices: false }, { message: 'notReady', primary: 'open', secondary: [] }],
    ['closed counts as not open', { saleStatus: 'closed', canOpenNow: true, missingCount: 0 }, { message: 'ready', primary: 'open', secondary: [] }],
    // Task 19.fix-9: a price shown and not saved (the supporter's free price) is named and makes "Publish changes" lead.
    // Review 19.fix-9 (code, round 3): a shown price alone keeps the usual state and main action (it is named as a notice,
    // below), and never offers "Discard" (it would only show it again).
    ['draft, only a shown price: the usual state and action', { shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'notReady', primary: 'open', secondary: [] }],
    ['draft and ready, only a shown price', { canOpenNow: true, missingCount: 0, shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'ready', primary: 'open', secondary: [] }],
    ['closed, only a shown price', { saleStatus: 'closed', shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'notReady', primary: 'open', secondary: [] }],
    ['open, only a shown price', { saleStatus: 'open', missingCount: 0, shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'upToDate', primary: 'publishIdle', secondary: [] }],
    ['two shown', { shown: 2, shownNames: 'A; B' }, { message: 'notReady', primary: 'open', secondary: [] }],
    ['unpublished changes and a shown price: both said, "Discard" for the changes', { unpublished: 2, shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'unpublished', primary: 'publish', secondary: ['discard', 'open'] }],
    ['typed and a shown price', { typed: 1, shown: 1, shownNames: 'Supporter (not racing)' }, { message: 'typed', primary: 'publish', secondary: ['discard', 'open'] }],
    ['without price rights, a shown price is not offered', { shown: 1, shownNames: 'Supporter (not racing)', canEditPrices: false }, { message: 'notReady', primary: 'open', secondary: [] }],
  ] as const)('%s', (_n, over, want) => {
    const s = barState({ ...base, ...over });
    expect({ message: s.message, primary: s.primary, secondary: s.secondary }).toEqual(want);
  });
  it('a shown price is always named, as a second sentence beside the usual state or the other changes', () => {
    expect(barState({ ...base, shown: 1, shownNames: 'Supporter (not racing)' }).notice).toEqual({ key: 'shownOne', values: { count: 1, names: 'Supporter (not racing)' } });
    expect(barState({ ...base, shown: 2, shownNames: 'A; B' }).notice).toEqual({ key: 'shown', values: { count: 2, names: 'A; B' } });
    expect(barState({ ...base, shown: 1, shownNames: 'Supporter (not racing)', canEditPrices: false }).notice).toBeUndefined();
    expect(barState({ ...base, unpublished: 2, shown: 1, shownNames: 'Supporter (not racing)' }).notice).toEqual({ key: 'shownOne', values: { count: 1, names: 'Supporter (not racing)' } });
    expect(barState({ ...base, unpublished: 2 }).notice).toBeUndefined();
  });
});

// ---- Task 19.fix-9: the supporter's free price is what the grid shows and what a save writes ----

describe('the supporter\'s free price (task 19.fix-9)', () => {
  const S = participationCell('supporter', null);
  const E = participationCell('runner_with_entry', 'd1');
  /** The grid's cells for one room of a given size, with or without supporters and extra nights (as gridGroups orders them). */
  const cellsOf = (max: number, supporter: boolean, nights: boolean) => [
    ...Array.from({ length: max }, (_v, i) => roomCell('r1', i + 1, 'price')),
    ...(nights ? Array.from({ length: max }, (_v, i) => roomCell('r1', i + 1, 'night')) : []),
    E,
    ...(supporter ? [S] : []),
  ];
  const typeAll = (form: ReturnType<typeof initPriceForm>, cells: readonly string[]) => cells.filter((c) => c !== S).reduce((f, c, i) => typeInto(f, c, String(100 + i)), form);
  const table = [1, 2, 3, 4].flatMap((max) => [true, false].flatMap((supporter) => [true, false].map((nights) => [max, supporter, nights] as const)));

  it.each(table)('a room for up to %i, supporters %s, extra nights %s: a supporter price in force, emptied in the draft, is not suggested', (max, supporter, nights) => {
    const cells = cellsOf(max, supporter, nights);
    const suggested = suggestedCells(cells, {}, true, supporter ? { [S]: '300.00' } : null);
    expect(suggested.size).toBe(0);
    const typed = typeAll(initPriceForm({}, startCells(cells, {}, suggested)), cells);
    expect(typed.values[S] ?? '').toBe('');
    expect(Object.keys(gridPending(typed, suggested).changes)).not.toContain(S);
  });

  it.each(table)('a room for up to %i, supporters %s, extra nights %s: what shows is what a save sends', (max, supporter, nights) => {
    const cells = cellsOf(max, supporter, nights);
    const saved = {};
    const suggested = suggestedCells(cells, saved, true);
    expect([...suggested]).toEqual(supporter ? [S] : []);
    const start = startCells(cells, saved, suggested);
    // Loaded: only the supporter's 0.00 shows, and it is what a save would send.
    expect(Object.entries(start).filter(([, v]) => v !== '')).toEqual(supporter ? [[S, '0.00']] : []);
    const loaded = initPriceForm(saved, start);
    expect(gridPending(loaded, suggested).changes).toEqual(supporter ? { [S]: '0.00' } : {});
    expect(shownNotSaved(loaded, suggested)).toEqual(supporter ? [S] : []);
    // The owner types the real prices only: the save sends exactly what every box shows that is not saved.
    const typed = typeAll(loaded, cells);
    const { changes, base } = gridPending(typed, suggested);
    const shown = Object.fromEntries(cells.filter((c) => typed.values[c] !== '').map((c) => [c, typed.values[c]]));
    expect(changes).toEqual(shown);
    expect(base).toEqual({});
    expect(cells.filter((c) => cellEdited(typed, c))).toHaveLength(cells.length - (supporter ? 1 : 0));
    // After the save the API's prices come back: nothing is suggested or pending any more.
    const after = Object.fromEntries(Object.entries(changes).map(([c, v]) => [c, v.includes('.') ? v : `${v}.00`]));
    const nextSuggested = suggestedCells(cells, after, true);
    const next = reconcilePriceForm(priceFormSaved(typed, changes), cells, after, startCells(cells, after, nextSuggested));
    expect(nextSuggested.size).toBe(0);
    expect(gridPending(next, nextSuggested).changes).toEqual({});
  });

  it('a saved supporter price (25.00) is neither suggested nor sent', () => {
    const suggested = suggestedCells([E, S], { [S]: '25.00' }, true);
    expect(suggested.size).toBe(0);
    expect(gridPending(initPriceForm({ [S]: '25.00' }, startCells([E, S], { [S]: '25.00' }, suggested)), suggested).changes).toEqual({});
  });
  // Review 19.fix-9 of the code, grave 1: a supporter price the owner deletes stays deleted; it is never offered back as free.
  it.each([
    ['in force and copied into the draft (A$300)', { [S]: '300.00' }, { [S]: '300.00' }],
    ['in force, a fresh draft made without copying it', {}, { [S]: '300.00' }],
    ['only in the draft (never published)', { [S]: '300.00' }, null],
  ] as const)('a saved price emptied and saved, %s: the box stays empty, nothing more is sent, it stays missing', (_n, draftCells, live) => {
    const cells = [E, S];
    const saved: Record<string, string> = { [E]: '450.00', ...draftCells };
    const before = suggestedCells(cells, saved, true, live);
    const form = initPriceForm(saved, startCells(cells, saved, before));
    expect(form.values[S]).toBe((draftCells as Record<string, string>)[S] ?? '');
    // The owner empties it (or it was empty) and saves: '' is sent where there was a price. Nothing is remembered.
    const typed = typeInto(form, S, '');
    const sent = gridPending(typed, before).changes;
    if ((draftCells as Record<string, string>)[S]) expect(sent).toEqual({ [S]: '' });
    else expect(sent).toEqual({});
    // The reload (or any later load: the rule reads only the API's prices): no supporter price in the draft any more.
    const after: Record<string, string> = { [E]: '450.00' };
    const suggestedAfter = suggestedCells(cells, after, true, live);
    expect(suggestedAfter.size).toBe(0);
    const next = reconcilePriceForm(priceFormSaved(typed, sent), cells, after, startCells(cells, after, suggestedAfter));
    expect(next.values[S]).toBe('');
    expect(gridPending(next, suggestedAfter).changes).toEqual({});
    expect(shownNotSaved(next, suggestedAfter)).toEqual([]);
    // Still named as missing (the API's report), and the box does not hold a price waiting to be saved.
    expect(missingPrices([{ kind: 'participation', participationType: 'supporter', raceDistanceId: null }], { [S]: 'Supporter (not racing)' }, cells)).toEqual([{ cell: S, label: 'Supporter (not racing)' }]);
  });
  it('a supporter price in force is never suggested, even with nothing in the draft', () => {
    expect(suggestedCells([S], {}, true, { [S]: '0.00' }).size).toBe(0);
    expect(suggestedCells([S], {}, true, { [S]: '25.00' }).size).toBe(0);
    expect(suggestedCells([S], {}, true, {}).size).toBe(1);
  });

  // Review 19.fix-9 of the code, round 2 (coordinator's decision A): the free price is pre-filled only at the first entry.
  const R = roomCell('r1', 1, 'price');
  const X = extraCell('x1');
  it.each([
    ['nothing saved yet (no draft, nothing in force)', {}, null, true, true],
    ['a draft with extras only (the assistant\'s step 4)', { [X]: '89.50' }, null, true, true],
    ['a draft with a room price', { [R]: '1200.00', [roomCell('r1', 1, 'night')]: '0.00' }, null, true, false],
    ['a draft with a traveller price (race entry)', { [E]: '450.00' }, null, true, false],
    ['emptied then loaded again: the other prices are still there', { [E]: '450.00', [X]: '89.50' }, null, true, false],
    ['a supporter price in force, nothing in the draft', {}, { [S]: '300.00' }, true, false],
    ['prices in force without a supporter price, grid starting from them', { [R]: '1200.00', [E]: '450.00' }, { [R]: '1200.00', [E]: '450.00' }, true, false],
    ['prices in force without a supporter price, an empty draft made without copying them', {}, { [R]: '1200.00' }, true, true],
    ['the read of the prices in force failed, in draft mode', {}, null, suggestionAllowed({ canEdit: true, choice: 'draft', draftRead: true, currentId: 'pub', currentRead: false }), false],
    ['the read of the prices in force failed, without a draft', {}, null, suggestionAllowed({ canEdit: true, choice: 'none', draftRead: false, currentId: 'pub', currentRead: false }), false],
    ['no leave to change prices', {}, null, false, false],
  ] as const)('suggestedCells: %s', (_n, saved, live, allowed, want) => {
    expect(suggestedCells([R, E, S, X], saved, allowed, live).has(S)).toBe(want);
  });
  it('known limit (review 19.fix-9 of the code, round 3): every room and traveller price deleted with nothing in force is a first entry again', () => {
    const R2 = roomCell('r1', 2, 'price');
    const saved = { [R]: '1200.00', [R2]: '', [E]: '450.00', [S]: '300.00' };
    expect(suggestedCells([R, E, S], saved, true, null).size).toBe(0);
    const typed = typeInto(typeInto(typeInto(initPriceForm(saved, saved), R, ''), E, ''), S, '');
    const sent = gridPending(typed, new Set()).changes;
    expect(sent).toEqual({ [R]: '', [E]: '', [S]: '' });
    // After the save nothing is priced: the free price shows again, at once, as a first entry (visible and named in the bar).
    const after = {};
    const suggestedAfter = suggestedCells([R, E, S], after, true, null);
    expect([...suggestedAfter]).toEqual([S]);
    const next = reconcilePriceForm(priceFormSaved(typed, sent), [R, E, S], after, startCells([R, E, S], after, suggestedAfter));
    expect(next.values[S]).toBe('0.00');
    expect(shownNotSaved(next, suggestedAfter)).toEqual([S]);
  });
  it('firstPriceEntry: only room and traveller prices count; empty texts do not', () => {
    expect(firstPriceEntry({})).toBe(true);
    expect(firstPriceEntry({ [X]: '10.00', [S]: '' })).toBe(true);
    expect(firstPriceEntry({ [S]: '0.00' })).toBe(false);
    expect(firstPriceEntry({ [R]: '1.00' })).toBe(false);
  });

  it('the owner empties the box: nothing is sent for it (it stays missing)', () => {
    const suggested = suggestedCells([S], {}, true);
    const form = typeInto(initPriceForm({}, startCells([S], {}, suggested)), S, '');
    expect(gridPending(form, suggested).changes).toEqual({});
    expect(shownNotSaved(form, suggested)).toEqual([]);
  });
  it('the owner types 15: 15 is sent', () => {
    const suggested = suggestedCells([S], {}, true);
    expect(gridPending(typeInto(initPriceForm({}, startCells([S], {}, suggested)), S, '15'), suggested).changes).toEqual({ [S]: '15' });
  });
  it('without leave to suggest, the box is empty and nothing is sent', () => {
    const suggested = suggestedCells([S], {}, false);
    expect(startCells([S], {}, suggested)).toEqual({ [S]: '' });
    expect(gridPending(initPriceForm({}, startCells([S], {}, suggested)), suggested).changes).toEqual({});
  });
  it('the supporter priced in another tab meanwhile: the box shows that price and the suggestion goes', () => {
    const suggested = suggestedCells([S], {}, true);
    const form = initPriceForm({}, startCells([S], {}, suggested));
    const after = { [S]: '25.00' };
    const next = reconcilePriceForm(form, [S], after, startCells([S], after, suggestedCells([S], after, true)));
    expect(next.values[S]).toBe('25.00');
    expect(gridPending(next, suggestedCells([S], after, true)).changes).toEqual({});
  });

  const view = (over: Partial<SuggestionView> = {}): SuggestionView => ({ canEdit: true, choice: 'none', draftRead: false, currentId: null, currentRead: false, ...over });
  it.each([
    ['no prices at all yet', view(), true],
    ['a fresh draft that was read', view({ choice: 'draft', draftRead: true }), true],
    ['a fresh draft whose read failed', view({ choice: 'draft', draftRead: false }), false],
    ['no fresh draft, the prices in force read', view({ currentId: 'pub', currentRead: true }), true],
    ['no fresh draft, the read of the prices in force failed (review 19.fix-9, round 2)', view({ currentId: 'pub', currentRead: false }), false],
    ['a fresh draft read, the read of the prices in force failed (review 19.fix-9 of the code, round 2)', view({ choice: 'draft', draftRead: true, currentId: 'pub', currentRead: false }), false],
    ['a fresh draft read, the prices in force read', view({ choice: 'draft', draftRead: true, currentId: 'pub', currentRead: true }), true],
    // Review 19.fix-9 (code, round 3): a version scheduled to start later may price the supporter: never a free price over it.
    ['a version scheduled to start later, nothing in force yet', view({ currentId: null, lastId: 'later' }), false],
    ['a version scheduled to start after the one in force', view({ currentId: 'pub', currentRead: true, lastId: 'later' }), false],
    ['a fresh draft and a version scheduled to start later', view({ choice: 'draft', draftRead: true, currentId: 'pub', currentRead: true, lastId: 'later' }), false],
    ['the newest published version is the one in force', view({ currentId: 'pub', currentRead: true, lastId: 'pub' }), true],
    ['a stale draft, the prices in force read', view({ choice: 'stale', currentId: 'pub', currentRead: true }), true],
    ['a stale draft, the prices in force not read', view({ choice: 'stale', currentId: 'pub', currentRead: false }), false],
    ['no leave to change prices (or still loading)', view({ canEdit: false }), false],
  ] as const)('suggestionAllowed: %s', (_n, v, want) => {
    expect(suggestionAllowed(v)).toBe(want);
  });
});

describe('missingPrices: the API\'s report by name (task 19.fix-9)', () => {
  const pkgOf = (nights: boolean) => ({
    hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: { 'en-AU': 'Twin room' }, minOccupancy: 1, maxOccupancy: 2 }] }],
    entryOptions: [{ raceDistance: { id: 'd1', name: { 'en-AU': 'Marathon' } } }],
    extras: [{ id: 'x1', name: { 'en-AU': 'Cruise' } }],
    nights,
  });
  const order = (nights: boolean) => [roomCell('r1', 1, 'price'), roomCell('r1', 2, 'price'), ...(nights ? [roomCell('r1', 1, 'night'), roomCell('r1', 2, 'night')] : []), participationCell('runner_with_entry', 'd1'), participationCell('supporter', null), extraCell('x1')];
  it.each([true, false])('extra nights %s: each kind to its name and its own cell, in the grid\'s order', (nights) => {
    const p = pkgOf(nights);
    const report = [
      { kind: 'extra' as const, extraId: 'x1' },
      { kind: 'participation' as const, participationType: 'supporter', raceDistanceId: null },
      ...(nights ? [{ kind: 'extra_night' as const, roomOptionId: 'r1', occupancy: 2 }] : []),
      { kind: 'participation' as const, participationType: 'runner_with_entry', raceDistanceId: 'd1' },
      { kind: 'room' as const, roomOptionId: 'r1', occupancy: 2 },
    ];
    expect(missingPrices(report, cellLabels(p), order(nights))).toEqual([
      { cell: roomCell('r1', 2, 'price'), label: 'Old Camp: Twin room, 2 people' },
      ...(nights ? [{ cell: roomCell('r1', 2, 'night'), label: 'Old Camp: Twin room, 2 people, extra night' }] : []),
      { cell: participationCell('runner_with_entry', 'd1'), label: 'Race entry: Marathon' },
      { cell: participationCell('supporter', null), label: 'Supporter (not racing)' },
      { cell: extraCell('x1'), label: 'Cruise' },
    ]);
  });
  it('something the grid does not show comes last, said plainly', () => {
    const out = missingPrices([{ kind: 'extra', extraId: 'gone' }, { kind: 'participation', participationType: 'supporter', raceDistanceId: null }], cellLabels(pkgOf(false)), order(false));
    expect(out.map((m) => m.label)).toEqual(['Supporter (not racing)', 'Something this package no longer has']);
  });
  it('namesOf joins with semicolons (labels hold commas)', () => {
    expect(namesOf([{ cell: 'a', label: 'Old Camp: Twin room, 2 people' }, { cell: 'b', label: 'Cruise' }])).toBe('Old Camp: Twin room, 2 people; Cruise');
  });
});

describe('readMissingReport and mapBounded: the edition page names missing prices (task 19.fix-9)', () => {
  const VLIST = '/admin/pricing/packages/p/price-versions';
  const PKGP = '/admin/catalogue/packages/p';
  const missing = [{ kind: 'participation', participationType: 'supporter', raceDistanceId: null }];
  it('the fresh draft\'s report, with the package to name it; only GETs', async () => {
    const api = fakeApi({
      [`GET ${VLIST}`]: [ok({ items: [row({ id: 'd1' })], currentId: null, lastId: null })],
      'GET /admin/pricing/price-versions/d1': [ok({ missing })],
      [`GET ${PKGP}`]: [ok({ id: 'p' })],
    });
    expect(await readMissingReport(api.call, 'p')).toEqual({ missing, pkg: { id: 'p' } });
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('no fresh draft: the prices in force', async () => {
    const pub = row({ id: 'pub', status: 'published', publishedAt: '2027-02-01T00:00:00Z' });
    const api = fakeApi({ [`GET ${VLIST}`]: [ok({ items: [pub], currentId: 'pub', lastId: 'pub' })], 'GET /admin/pricing/price-versions/pub': [ok({ missing: [] })], [`GET ${PKGP}`]: [ok({})] });
    expect(await readMissingReport(api.call, 'p')).toEqual({ missing: [], pkg: {} });
  });
  it.each([
    ['no version at all', { [`GET ${VLIST}`]: [ok({ items: [], currentId: null, lastId: null })] }],
    ['the version read fails', { [`GET ${VLIST}`]: [ok({ items: [row({ id: 'd1' })], currentId: null, lastId: null })], 'GET /admin/pricing/price-versions/d1': [ok({}, 500)], [`GET ${PKGP}`]: [ok({})] }],
    ['the package read fails', { [`GET ${VLIST}`]: [ok({ items: [row({ id: 'd1' })], currentId: null, lastId: null })], 'GET /admin/pricing/price-versions/d1': [ok({ missing })], [`GET ${PKGP}`]: [ok({}, 403)] }],
  ] as const)('%s: null (the general wording stays)', async (_n, replies) => {
    expect(await readMissingReport(fakeApi(JSON.parse(JSON.stringify(replies))).call, 'p')).toBeNull();
  });
  it('prices not readable (403): "forbidden", so the edition page stops reading for the other packages (review 19.fix-9 of the code, minor 3)', async () => {
    const api = fakeApi({ [`GET ${VLIST}`]: [ok({}, 403)] });
    expect(await readMissingReport(api.call, 'p')).toBe('forbidden');
    expect(api.calls).toHaveLength(1);
  });
  it('readMissingReports: a 403 stops every read not yet started, and the page stops reading afterwards (review 19.fix-9 of the code, round 3)', async () => {
    const calls: string[] = [];
    const call: Caller = async (path) => {
      calls.push(path);
      await new Promise((r) => setTimeout(r, 1));
      return { status: 403, body: {} } as never;
    };
    const stopped = { forbidden: false };
    const ids = Array.from({ length: 20 }, (_v, i) => `p${i}`);
    expect(await readMissingReports(call, ids, 4, stopped, () => false)).toEqual(ids.map(() => null));
    expect(stopped.forbidden).toBe(true);
    // Only the reads already started (one per lane) went out; the other 16 never did.
    expect(calls.length).toBeLessThanOrEqual(4);
    expect(calls.every((c) => /\/admin\/pricing\/packages\/p[0-3]\/price-versions$/.test(c))).toBe(true);
    await readMissingReports(call, ids, 4, stopped, () => false);
    expect(calls.length).toBeLessThanOrEqual(4);
  });
  it('readMissingReports: nothing is read once the page has gone', async () => {
    const calls: string[] = [];
    const call: Caller = async (path) => { calls.push(path); return { status: 200, body: {} } as never; };
    await readMissingReports(call, ['a', 'b'], 4, { forbidden: false }, () => true);
    expect(calls).toEqual([]);
  });
  it('mapBounded keeps the order, never runs more than the limit at once, and turns a throw into null', async () => {
    let running = 0;
    let most = 0;
    const out = await mapBounded([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      if (n === 4) throw new Error('x');
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, null, 50, 60, 70]);
    expect(most).toBe(3);
  });
});

describe('newExtraProblem and newHotelProblem', () => {
  it.each([
    [{ name: '', kind: 'meal', price: '10' }, true, 'nameNeeded'],
    [{ name: 'Dinner', kind: 'meal', price: '' }, true, 'priceNeeded'],
    [{ name: 'Dinner', kind: 'meal', price: '10.555' }, true, 'priceInvalid'],
    [{ name: 'Dinner', kind: 'meal', price: '-5' }, true, 'priceInvalid'],
    [{ name: 'Dinner', kind: 'meal', price: '$1,050.50' }, true, null],
    [{ name: 'Dinner', kind: 'meal', price: '' }, false, null],
  ] as const)('%j (may price: %s) -> %s', (v, canPrice, want) => {
    expect(newExtraProblem(v, canPrice)).toBe(want);
  });
  it('a hotel needs a name and an address', () => {
    expect(newHotelProblem({ name: ' ', address: 'x', starRating: null })).toBe('nameNeeded');
    expect(newHotelProblem({ name: 'Inn', address: '', starRating: null })).toBe('addressNeeded');
    expect(newHotelProblem({ name: 'Inn', address: '1 Rd', starRating: 3 })).toBeNull();
  });
});

// ---- New extra with its price ----

const RACE_EXTRAS = '/admin/catalogue/races/race/extras';
const PKG = '/admin/catalogue/packages/p';
const LIST = '/admin/pricing/packages/p/price-versions';
const pkgWith = (extras: Array<{ id: string; raceExtraId: string }>) => ({
  currency: 'AUD', maxExtraNightsBefore: 0, maxExtraNightsAfter: 0, participationOptions: [], entryOptions: [], hotels: [], extras,
});
const extraArgs = { raceId: 'race', packageId: 'p', extra: { name: 'Sunset cruise', kind: 'excursion', price: '89.50' }, canPrice: true, progress: {}, droppedShown: 0, draftLabel: 'Changes of 19 Dec 2026' };
/** The replies of a price save into an existing fresh draft `d1` (16.3's save: list, draft, package, PUT). */
const priceSave = (extras: Array<{ id: string; raceExtraId: string }>, put: Reply = ok({})) => ({
  [`GET ${LIST}`]: [ok({ items: [row({ id: 'd1' })], currentId: null, lastId: null })],
  'GET /admin/pricing/price-versions/d1': [ok({ ...row({ id: 'd1', version: 4 }), rates: noRates, missing: [] })],
  'PUT /admin/pricing/price-versions/d1/rates': [put],
  [`GET ${PKG}#fresh`]: [ok(pkgWith(extras))],
});
/** The fake keys one GET path per reply list: the package is read twice (offer step, then the price save). */
function withPackageReads(replies: Record<string, Reply[]>, reads: Reply[]): Record<string, Reply[]> {
  const out: Record<string, Reply[]> = { ...replies, [`GET ${PKG}`]: reads };
  delete out[`GET ${PKG}#fresh`];
  return out;
}

describe('addExtraWithPrice', () => {
  it('creates, offers and prices: three steps, one of each', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const api = fakeApi(withPackageReads({
      [`GET ${RACE_EXTRAS}`]: [ok([])],
      [`POST ${RACE_EXTRAS}`]: [ok({ id: 'rx1' }, 201)],
      [`POST ${PKG}/extras`]: [ok(pkgWith(offered), 201)],
      ...priceSave(offered),
    }, [ok(pkgWith([])), ok(pkgWith(offered))]));
    const out = await addExtraWithPrice(api.call, extraArgs);
    expect(out).toEqual({ ok: true, progress: { raceExtraId: 'rx1', offerId: 'off1', source: 'created' }, priced: true, source: 'created' });
    expect(api.calls.find((c) => c.method === 'POST' && c.path === RACE_EXTRAS)?.body).toEqual({ kind: 'excursion', name: { 'en-AU': 'Sunset cruise' }, pricingUnit: 'per_person', availableTo: 'all' });
    expect(api.calls.find((c) => c.method === 'POST' && c.path === `${PKG}/extras`)?.body).toEqual({ raceExtraId: 'rx1' });
    // The price goes into the draft as cents, from the dollars typed (no float).
    const put = api.calls.find((c) => c.method === 'PUT')?.body as { extraRates: unknown[] };
    expect(put.extraRates).toEqual([{ extraId: 'off1', amountMinor: '8950' }]);
  });

  it('a failed offer keeps the entry; "Try again" offers it without making a second extra', async () => {
    const api = fakeApi({
      [`GET ${RACE_EXTRAS}`]: [ok([])],
      [`POST ${RACE_EXTRAS}`]: [ok({ id: 'rx1' }, 201)],
      [`GET ${PKG}`]: [ok(pkgWith([]))],
      [`POST ${PKG}/extras`]: [ok({ code: 'version_conflict' }, 409)],
    });
    const first = await addExtraWithPrice(api.call, extraArgs);
    expect(first).toMatchObject({ ok: false, step: 'offer', progress: { raceExtraId: 'rx1', source: 'created' } });
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const again = fakeApi(withPackageReads({ [`POST ${PKG}/extras`]: [ok(pkgWith(offered), 201)], ...priceSave(offered) }, [ok(pkgWith([])), ok(pkgWith(offered))]));
    const second = await addExtraWithPrice(again.call, { ...extraArgs, progress: first.progress });
    expect(second).toMatchObject({ ok: true, priced: true, source: 'created' });
    expect(again.count('POST', RACE_EXTRAS)).toBe(0);
    expect(again.count('GET', RACE_EXTRAS)).toBe(0);
  });

  it('an offer that went through although its answer was lost is found, not offered twice', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const api = fakeApi(withPackageReads(priceSave(offered), [ok(pkgWith(offered)), ok(pkgWith(offered))]));
    const out = await addExtraWithPrice(api.call, { ...extraArgs, progress: { raceExtraId: 'rx1' } });
    expect(out).toMatchObject({ ok: true, progress: { offerId: 'off1' } });
    expect(api.count('POST', `${PKG}/extras`)).toBe(0);
  });

  it('a 409 "already offered" reads the package again and carries on', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const api = fakeApi(withPackageReads({ [`POST ${PKG}/extras`]: [ok({ code: 'extra_already_offered' }, 409)], ...priceSave(offered) }, [ok(pkgWith([])), ok(pkgWith(offered)), ok(pkgWith(offered))]));
    expect(await addExtraWithPrice(api.call, { ...extraArgs, progress: { raceExtraId: 'rx1' } })).toMatchObject({ ok: true, priced: true });
  });

  it('a failed price keeps the offer; "Try again" saves only the price', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const api = fakeApi(withPackageReads(priceSave(offered, ok({ code: 'boom' }, 500)), [ok(pkgWith(offered)), ok(pkgWith(offered))]));
    const first = await addExtraWithPrice(api.call, { ...extraArgs, progress: { raceExtraId: 'rx1' } });
    expect(first).toMatchObject({ ok: false, step: 'price', progress: { raceExtraId: 'rx1', offerId: 'off1' } });
    const again = fakeApi(withPackageReads(priceSave(offered), [ok(pkgWith(offered))]));
    expect(await addExtraWithPrice(again.call, { ...extraArgs, progress: first.progress })).toMatchObject({ ok: true, priced: true });
    expect(again.count('POST', `${PKG}/extras`) + again.count('POST', RACE_EXTRAS)).toBe(0);
  });

  it('a price changed elsewhere meanwhile is never written over (16.3: stale, nothing sent)', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const replies = withPackageReads(priceSave(offered), [ok(pkgWith(offered)), ok(pkgWith(offered))]);
    replies['GET /admin/pricing/price-versions/d1'] = [ok({ ...row({ id: 'd1', version: 4 }), rates: { ...noRates, extraRates: [{ extraId: 'off1', amountMinor: '7000' }] }, missing: [] })];
    const api = fakeApi(replies);
    const out = await addExtraWithPrice(api.call, { ...extraArgs, progress: { raceExtraId: 'rx1' } });
    expect(out).toMatchObject({ ok: false, step: 'price', save: { ok: false, reason: 'stale' } });
    expect(api.count('PUT', '/admin/pricing/price-versions/d1/rates')).toBe(0);
  });

  // Review 19.6, round 1: an extra of the same name is never taken silently, whatever its kind or terms.
  const transfer = { id: 'rx9', kind: 'transfer', name: { 'en-AU': 'sunset  CRUISE' }, pricingUnit: 'per_booking', availableTo: 'runners', archived: false };
  it('a first attempt with the name of an existing extra stops and says how that one is sold; nothing is written', async () => {
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok([transfer])], [`GET ${PKG}`]: [ok(pkgWith([]))] });
    const out = await addExtraWithPrice(api.call, extraArgs);
    expect(out).toEqual({ ok: false, step: 'create', progress: {}, existing: { id: 'rx9', name: 'sunset  CRUISE', kind: 'transfer', pricingUnit: 'per_booking', availableTo: 'runners', offeredHere: false } });
    expect(api.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('one the package already offers is shown as such, with no way to add it again', async () => {
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok([transfer])], [`GET ${PKG}`]: [ok(pkgWith([{ id: 'o', raceExtraId: 'rx9' }]))] });
    expect(await addExtraWithPrice(api.call, { ...extraArgs, useExisting: 'rx9' })).toMatchObject({ ok: false, step: 'create', existing: { offeredHere: true }, progress: {} });
    expect(api.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('the existing extra is added only when the person chooses it, and its price is saved for it', async () => {
    const offered = [{ id: 'off9', raceExtraId: 'rx9' }];
    const api = fakeApi(withPackageReads({ [`GET ${RACE_EXTRAS}`]: [ok([transfer])], [`POST ${PKG}/extras`]: [ok(pkgWith(offered), 201)], ...priceSave(offered) }, [ok(pkgWith([])), ok(pkgWith([])), ok(pkgWith(offered))]));
    const out = await addExtraWithPrice(api.call, { ...extraArgs, extra: { ...extraArgs.extra, price: '45' }, useExisting: 'rx9' });
    expect(out).toEqual({ ok: true, progress: { raceExtraId: 'rx9', offerId: 'off9', source: 'existing' }, priced: true, source: 'existing' });
    expect(api.count('POST', RACE_EXTRAS)).toBe(0);
    expect((api.calls.find((c) => c.method === 'PUT')?.body as { extraRates: unknown[] }).extraRates).toEqual([{ extraId: 'off9', amountMinor: '4500' }]);
  });

  it('a chosen extra that was archived meanwhile is not added', async () => {
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok([{ ...transfer, archived: true }])] });
    expect(await addExtraWithPrice(api.call, { ...extraArgs, useExisting: 'rx9' })).toMatchObject({ ok: false, step: 'create', gone: true, progress: {} });
    expect(api.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('after a reload (no progress) the extra an earlier attempt created shows as existing, not adopted', async () => {
    const mine = { id: 'rx1', kind: 'excursion', name: { 'en-AU': 'Sunset cruise' }, pricingUnit: 'per_person', availableTo: 'all', archived: false };
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok([mine])], [`GET ${PKG}`]: [ok(pkgWith([]))] });
    expect(await addExtraWithPrice(api.call, extraArgs)).toMatchObject({ ok: false, step: 'create', existing: { id: 'rx1' } });
    expect(api.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('an archived extra of that name does not count: a new one is created', async () => {
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok([{ ...transfer, archived: true }])], [`POST ${RACE_EXTRAS}`]: [ok({ code: 'x' }, 422)] });
    expect(await addExtraWithPrice(api.call, extraArgs)).toMatchObject({ ok: false, step: 'create', progress: {} });
    expect(api.count('POST', RACE_EXTRAS)).toBe(1);
  });

  it('without the right to change prices the extra is made and offered, and no price call is made', async () => {
    const offered = [{ id: 'off1', raceExtraId: 'rx1' }];
    const api = fakeApi({ [`GET ${PKG}`]: [ok(pkgWith([]))], [`POST ${PKG}/extras`]: [ok(pkgWith(offered), 201)] });
    expect(await addExtraWithPrice(api.call, { ...extraArgs, canPrice: false, progress: { raceExtraId: 'rx1', source: 'created' } })).toEqual({ ok: true, progress: { raceExtraId: 'rx1', offerId: 'off1', source: 'created' }, priced: false, source: 'created' });
    expect(api.calls.some((c) => c.path.startsWith('/admin/pricing'))).toBe(false);
  });

  it('a failed first step leaves nothing to retry from', async () => {
    const api = fakeApi({ [`GET ${RACE_EXTRAS}`]: [ok({ code: 'forbidden' }, 403)] });
    expect(await addExtraWithPrice(api.call, extraArgs)).toMatchObject({ ok: false, step: 'create', progress: {} });
  });
});

// ---- New hotel in the race's city ----

describe('addHotelInCity', () => {
  const pkgHotels = (ids: string[]) => ({ extras: [], hotels: ids.map((id, i) => ({ id: `ph${i}`, hotel: { id } })) });
  const args = { packageId: 'p', hotel: { name: 'Noosa Lodge', address: '1 Beach Rd', starRating: 4 }, race: { city: 'Noosa', countryCode: 'AU' }, hotels: [], progress: {} };

  it('creates the hotel in the race city and country, then adds it', async () => {
    const api = fakeApi({ 'POST /admin/catalogue/hotels': [ok({ id: 'h1' }, 201)], [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok(pkgHotels(['h1']), 201)] });
    expect(await addHotelInCity(api.call, args)).toEqual({ ok: true, progress: { hotelId: 'h1', source: 'created' }, source: 'created' });
    expect(api.calls[0]!.body).toEqual({ name: 'Noosa Lodge', address: '1 Beach Rd', city: 'Noosa', countryCode: 'AU', starRating: 4 });
    expect(api.calls.at(-1)!.body).toEqual({ hotelId: 'h1' });
  });

  it('a failed link keeps the hotel; "Try again" links the same one', async () => {
    const api = fakeApi({ 'POST /admin/catalogue/hotels': [ok({ id: 'h1' }, 201)], [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok({ code: 'demo_mismatch' }, 409)] });
    const first = await addHotelInCity(api.call, args);
    expect(first).toMatchObject({ ok: false, step: 'link', progress: { hotelId: 'h1' } });
    const again = fakeApi({ [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok(pkgHotels(['h1']), 201)] });
    expect(await addHotelInCity(again.call, { ...args, progress: first.progress })).toMatchObject({ ok: true, source: 'created' });
    expect(again.count('POST', '/admin/catalogue/hotels')).toBe(0);
  });

  it('a hotel already linked (answer lost, or 409) counts as done', async () => {
    const linked = fakeApi({ [`GET ${PKG}`]: [ok(pkgHotels(['h1']))] });
    expect(await addHotelInCity(linked.call, { ...args, progress: { hotelId: 'h1' } })).toMatchObject({ ok: true });
    expect(linked.calls.some((c) => c.method === 'POST')).toBe(false);
    const conflict = fakeApi({ [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok({ code: 'hotel_already_linked' }, 409)] });
    expect(await addHotelInCity(conflict.call, { ...args, progress: { hotelId: 'h1' } })).toMatchObject({ ok: true });
  });

  // Review 19.6, round 1: a hotel of that name in the city is shown, never adopted or called new.
  const hotels = [{ id: 'old', name: 'noosa lodge', city: 'NOOSA', countryCode: 'AU', address: '9 Old Rd' }, { id: 'nz', name: 'Noosa Lodge', city: 'Noosa', countryCode: 'NZ' }];
  it('a hotel of the same name in that city and country stops the attempt and is shown; nothing is written', async () => {
    const api = fakeApi({});
    expect(await addHotelInCity(api.call, { ...args, hotels })).toEqual({ ok: false, step: 'create', progress: {}, existing: { id: 'old', name: 'noosa lodge', city: 'NOOSA', address: '9 Old Rd' } });
    expect(api.calls).toHaveLength(0);
  });

  it('the existing hotel is added only when chosen, as it is (no new hotel, nothing typed is sent)', async () => {
    const api = fakeApi({ [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok(pkgHotels(['old']), 201)] });
    expect(await addHotelInCity(api.call, { ...args, hotels, useExisting: 'old' })).toEqual({ ok: true, progress: { hotelId: 'old', source: 'existing' }, source: 'existing' });
    expect(api.count('POST', '/admin/catalogue/hotels')).toBe(0);
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a hotel of that name in another country is not the same: a new one is created', async () => {
    const api = fakeApi({ 'POST /admin/catalogue/hotels': [ok({ id: 'h2' }, 201)], [`GET ${PKG}`]: [ok(pkgHotels([]))], [`POST ${PKG}/hotels`]: [ok(pkgHotels(['h2']), 201)] });
    expect(await addHotelInCity(api.call, { ...args, hotels: [hotels[1]!] })).toMatchObject({ ok: true, source: 'created' });
  });

  it('a refused creation makes nothing', async () => {
    const api = fakeApi({ 'POST /admin/catalogue/hotels': [ok({ code: 'forbidden' }, 403)] });
    expect(await addHotelInCity(api.call, args)).toMatchObject({ ok: false, step: 'create', progress: {} });
    expect(api.calls).toHaveLength(1);
  });
});

// ---- The one price grid keeps 16.3's conflict handling ----

describe('price grid: version conflicts (16.3 still holds for the whole grid)', () => {
  const a = roomCell('r1', 1, 'price');
  const b = roomCell('r1', 2, 'price');
  const e = extraCell('x1');
  const cells = [a, b, e];
  const saved = { [a]: '1200.00', [b]: '900.00', [e]: '' };
  const pkg = { currency: 'AUD', maxExtraNightsBefore: 0, maxExtraNightsAfter: 0, participationOptions: [], entryOptions: [], hotels: [{ hotel: { name: 'H' }, rooms: [{ id: 'r1', name: {}, minOccupancy: 1, maxOccupancy: 2 }] }], extras: [{ id: 'x1' }] };
  const draftRates = (bMinor: string): RatesJson => ({
    roomRates: [{ roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: '120000', extraNightPerPersonMinor: '0' }, { roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: bMinor, extraNightPerPersonMinor: '0' }],
    participationRates: [], extraRates: [],
  });
  const replies = (bMinor: string) => ({
    [`GET ${LIST}`]: [ok({ items: [row({ id: 'd1' })], currentId: null, lastId: null })],
    'GET /admin/pricing/price-versions/d1': [ok({ ...row({ id: 'd1', version: 7 }), rates: draftRates(bMinor), missing: [] })],
    [`GET ${PKG}`]: [ok(pkg)],
    'PUT /admin/pricing/price-versions/d1/rates': [ok({})],
  });

  it('a cell typed in the grid whose price changed in another tab is not written; the grid marks it and keeps the rest', async () => {
    let form = typeInto(initPriceForm(saved, saved), b, '850');
    form = typeInto(form, e, '45');
    // Another tab saved 880 for b meanwhile: the save sees it and sends nothing.
    const api = fakeApi(replies('88000'));
    const { changes, base } = priceFormSubmission(form, new Set());
    const out = await saveItemPrices(api.call, { packageId: 'p', changes, base, droppedShown: 0, draftLabel: 'Changes of 19 Dec 2026' });
    expect(out).toMatchObject({ ok: false, reason: 'stale' });
    expect(api.count('PUT', '/admin/pricing/price-versions/d1/rates')).toBe(0);
    // After the reload: b shows the new price, marked was/now and no longer typed; the extra keeps what was typed.
    const reloaded = { ...saved, [b]: '880.00' };
    const next = reconcilePriceForm(form, cells, reloaded, reloaded);
    expect(next.values[b]).toBe('880.00');
    expect(next.changed[b]).toEqual({ was: '900.00', now: '880.00' });
    expect(next.touched.has(b)).toBe(false);
    expect(next.values[e]).toBe('45');
    // The second save sends only the extra, over the fresh draft: b keeps the other tab's 880.
    const again = fakeApi(replies('88000'));
    const second = priceFormSubmission(next, new Set());
    expect(Object.keys(second.changes)).toEqual([e]);
    expect(await saveItemPrices(again.call, { packageId: 'p', changes: second.changes, base: second.base, droppedShown: 0, draftLabel: 'x' })).toMatchObject({ ok: true });
    const put = again.calls.find((c) => c.method === 'PUT')!.body as { roomRates: Array<{ occupancy: number; pricePerPersonMinor: string }>; extraRates: unknown[]; version: number };
    expect(put.roomRates.find((r) => r.occupancy === 2)!.pricePerPersonMinor).toBe('88000');
    expect(put.extraRates).toEqual([{ extraId: 'x1', amountMinor: '4500' }]);
    expect(put.version).toBe(7);
  });

  it('an untouched cell simply takes the new price', () => {
    const form = initPriceForm(saved, saved);
    const reloaded = { ...saved, [a]: '1300.00' };
    const next = reconcilePriceForm(form, cells, reloaded, reloaded);
    expect(next.values[a]).toBe('1300.00');
    expect(next.changed[a]).toBeUndefined();
  });

  // Task 19.fix-9: the grid now passes its suggestions (`gridPending`), tested above; without them only typing is sent.
  it('priceFormSubmission without suggestions sends only what was typed', () => {
    const s = participationCell('supporter', null);
    const form = initPriceForm({ [s]: '' }, { [s]: '0.00' });
    expect(priceFormSubmission(form, new Set()).changes).toEqual({});
    expect(priceFormSubmission(typeInto(form, s, '0.00'), new Set()).changes).toEqual({ [s]: '0.00' });
  });
});

describe('no money arithmetic in the editor', () => {
  it('package-editor-panel.ts never adds, multiplies or rounds an amount', () => {
    const src = readFileSync(join(__dirname, 'package-editor-panel.ts'), 'utf8');
    expect(src).not.toMatch(/parseFloat|Number\(.*(price|amount|minor)|Math\.round|toFixed/i);
  });
});
