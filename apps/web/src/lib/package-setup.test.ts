import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cellEdited, chooseDraft, droppedOnSave, editedCells, formDirty, initPriceForm, itemBody, itemDirty, mergeCells, priceFormSaved, priceFormSubmission, publishBlock,
  reconcilePriceForm, rejectedCells, saveItemPrices, typeInto, withHiddenNights, type Caller, type PriceForm,
} from './package-setup';
import { extraCell, participationCell, ratesToCells, roomCell, type Cells, type RatesJson, type SetRatesBody, type VersionRow } from './pricing-panel';

// Task 16.3: prices typed on the package page go into the draft through the pricing API. These tests drive the save with a
// fake API, so every call it makes (and the ones it must never make) is visible.

const pkg = {
  currency: 'AUD', maxExtraNightsBefore: 0, maxExtraNightsAfter: 0,
  participationOptions: [{ type: 'runner_with_entry', enabled: true }, { type: 'supporter', enabled: true }],
  entryOptions: [{ raceDistance: { id: 'd1', name: {} } }],
  hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: {}, minOccupancy: 1, maxOccupancy: 2 }] }],
  extras: [{ id: 'x1' }],
};
const rates = (over: Partial<RatesJson> = {}): RatesJson => ({
  roomRates: [{ roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: '120000', extraNightPerPersonMinor: '0' }],
  participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: 'd1', amountPerPersonMinor: '45000' }],
  extraRates: [],
  ...over,
});
const row = (over: Partial<VersionRow>): VersionRow => ({ id: 'v', packageId: 'p', currency: 'AUD', status: 'draft', version: 1, label: 'L', validFrom: null, validTo: null, publishedAt: null, createdAt: '2027-01-01T00:00:00Z', ...over });
const detail = (id: string, r: RatesJson, version = 3, status: VersionRow['status'] = 'draft') => ({ ...row({ id, version, status }), rates: r, missing: [] });

type Reply = { status: number; body: Record<string, unknown> };
/** A fake API: answers in order per "METHOD path" and records every call. */
function fakeApi(replies: Record<string, Reply[]>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const call: Caller = async (path, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path, body: init.body });
    const queue = replies[`${method} ${path}`];
    const next = queue?.shift();
    if (!next) throw new Error(`unexpected ${method} ${path}`);
    return next as never;
  };
  return { call, calls };
}
const LIST = '/admin/pricing/packages/p/price-versions';

describe('chooseDraft', () => {
  it.each([
    ['no versions', [], 'none', null],
    ['a draft and nothing published', [row({ id: 'd' })], 'draft', 'd'],
    ['the newest of two drafts', [row({ id: 'a', createdAt: '2027-01-01T00:00:00Z' }), row({ id: 'b', createdAt: '2027-02-01T00:00:00Z' })], 'draft', 'b'],
    ['a draft made after the last publish', [row({ id: 'pub', status: 'published', publishedAt: '2027-01-05T00:00:00Z' }), row({ id: 'd', createdAt: '2027-01-06T00:00:00Z' })], 'draft', 'd'],
    ['a draft older than the prices in force is stale', [row({ id: 'd', createdAt: '2027-01-01T00:00:00Z' }), row({ id: 'pub', status: 'published', publishedAt: '2027-01-05T00:00:00Z' })], 'stale', 'd'],
    ['a scheduled publish counts too', [row({ id: 'd', createdAt: '2027-01-06T00:00:00Z' }), row({ id: 's', status: 'published', publishedAt: '2027-01-07T00:00:00Z', validFrom: '2027-06-01T00:00:00Z' })], 'stale', 'd'],
    ['only published versions', [row({ id: 'pub', status: 'published', publishedAt: '2027-01-05T00:00:00Z' })], 'none', null],
  ] as const)('%s', (_n, items, kind, id) => {
    const c = chooseDraft({ items: [...items] });
    expect(c.kind).toBe(kind);
    expect(c.kind === 'none' ? null : c.draft.id).toBe(id);
  });
});

describe('editedCells', () => {
  it('keeps only what differs from the saved amounts ("250" is "250.00"; an emptied cell counts)', () => {
    expect(editedCells({ a: '250.00', b: '10.00', c: '5.00' }, { a: '250', b: '12', c: '' })).toEqual({ b: '12', c: '' });
  });
});

describe('mergeCells and itemBody', () => {
  it('changes only the given cells and keeps every other rate', () => {
    const body = itemBody(detail('d', rates()), pkg, { [extraCell('x1')]: '99.50' });
    expect(body).toEqual({ ok: true, body: { version: 3, roomRates: rates().roomRates, participationRates: rates().participationRates, extraRates: [{ extraId: 'x1', amountMinor: '9950' }] } });
  });
  it('an emptied cell removes that price', () => {
    expect(mergeCells({ a: '1', b: '2' }, { a: ' ' })).toEqual({ b: '2' });
  });
  it('rates for things the package no longer has are dropped, and counted beforehand', () => {
    const old = rates({ extraRates: [{ extraId: 'gone', amountMinor: '500' }] });
    expect(droppedOnSave(old, pkg)).toBe(1);
    const body = itemBody(detail('d', old), pkg, { [extraCell('x1')]: '10' });
    expect(body.ok && body.body.extraRates).toEqual([{ extraId: 'x1', amountMinor: '1000' }]);
    expect(droppedOnSave(null, pkg)).toBe(0);
  });
  it('a typed amount that is not money is a cell error, nothing to send', () => {
    expect(itemBody(detail('d', rates()), pkg, { [extraCell('x1')]: '1.234' })).toEqual({ ok: false, errors: [{ cell: extraCell('x1'), reason: 'decimals' }] });
  });
  it('itemDirty: "250" equals "250.00", an empty cell equals a missing one', () => {
    expect(itemDirty({ a: '250.00' }, { a: '250' })).toBe(false);
    expect(itemDirty({}, { a: '' })).toBe(false);
    expect(itemDirty({ a: '1.00' }, { a: '2' })).toBe(true);
  });
});

describe('saveItemPrices', () => {
  /** What a form sends: the edited cells, and what it showed as saved for the item (empty unless a test says so). */
  const args = (changes: Record<string, string>, base: Record<string, string> = Object.fromEntries(Object.keys(changes).map((c) => [c, ''])), droppedShown = 0) => ({ packageId: 'p', changes, base, droppedShown, draftLabel: 'Prices from package setup' });
  const PKG = 'GET /admin/catalogue/packages/p';
  const pkgReply = (n = 1, body: object = pkg) => Array.from({ length: n }, () => ({ status: 200, body: body as Record<string, unknown> }));
  const PUB = row({ id: 'pub', status: 'published', publishedAt: '2027-02-01T00:00:00Z' });
  /** A version list whose usable draft is `d` (made after the last publish). */
  const withDraft = { status: 200, body: { currentId: 'pub', lastId: 'pub', items: [PUB, row({ id: 'd', createdAt: '2027-03-01T00:00:00Z' })] } };
  const noDraft = { status: 200, body: { currentId: 'pub', lastId: 'pub', items: [PUB] } };
  const draftFlow = (put: Reply) => fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', rates()) }], 'PUT /admin/pricing/price-versions/d/rates': [put] });

  it('writes into the usable draft: list, GET, PUT, no POST', async () => {
    const f = draftFlow({ status: 200, body: {} });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'd' });
    expect(f.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET', 'PUT']);
  });

  it('an old draft and newer prices in force: a new draft is made and the old one is never written', async () => {
    const list = { currentId: 'pub', lastId: 'pub', items: [row({ id: 'old', createdAt: '2027-01-01T00:00:00Z' }), PUB] };
    const f = fakeApi({
      [PKG]: pkgReply(),
      [`GET ${LIST}`]: [{ status: 200, body: list }],
      [`POST ${LIST}`]: [{ status: 201, body: { id: 'new' } }],
      'GET /admin/pricing/price-versions/new': [{ status: 200, body: detail('new', rates(), 1) }],
      'PUT /admin/pricing/price-versions/new/rates': [{ status: 200, body: {} }],
    });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'new' });
    expect(f.calls.find((c) => c.method === 'POST')?.body).toEqual({ label: 'Prices from package setup', copyCurrent: true });
    expect(f.calls.some((c) => c.path.includes('/old'))).toBe(false);
  });

  it('a POST that worked before a failed PUT is reused on the next save: one POST in all', async () => {
    const made = row({ id: 'new', createdAt: '2027-03-01T00:00:00Z' });
    const f = fakeApi({
      [PKG]: pkgReply(2),
      [`GET ${LIST}`]: [noDraft, { status: 200, body: { currentId: 'pub', lastId: 'pub', items: [PUB, made] } }],
      [`POST ${LIST}`]: [{ status: 201, body: { id: 'new' } }],
      'GET /admin/pricing/price-versions/new': [{ status: 200, body: detail('new', rates(), 1) }, { status: 200, body: detail('new', rates(), 1) }],
      'PUT /admin/pricing/price-versions/new/rates': [{ status: 500, body: {} }, { status: 200, body: {} }],
    });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toMatchObject({ ok: false, reason: 'failed', draftId: 'new' });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'new' });
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('publishing from this page, then saving again: a new draft, the published one is never written', async () => {
    // The draft this page made ("d") is published; the list now shows it published and no draft after it.
    const published = row({ id: 'd', status: 'published', createdAt: '2027-03-01T00:00:00Z', publishedAt: '2027-03-02T00:00:00Z' });
    const f = fakeApi({
      [PKG]: pkgReply(),
      [`GET ${LIST}`]: [{ status: 200, body: { currentId: 'd', lastId: 'd', items: [PUB, published] } }],
      [`POST ${LIST}`]: [{ status: 201, body: { id: 'n2' } }],
      'GET /admin/pricing/price-versions/n2': [{ status: 200, body: detail('n2', rates(), 1) }],
      'PUT /admin/pricing/price-versions/n2/rates': [{ status: 200, body: {} }],
    });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'n2' });
    expect(f.calls.some((c) => c.path.includes('/price-versions/d'))).toBe(false);
  });

  it('another tab publishes other prices after this page made its draft: the next save goes to a new draft', async () => {
    // This page made "d" on 1 March; another tab published "other" on 5 March, so "d" is older than the prices in force.
    const other = row({ id: 'other', status: 'published', createdAt: '2027-03-04T00:00:00Z', publishedAt: '2027-03-05T00:00:00Z' });
    const f = fakeApi({
      [PKG]: pkgReply(),
      [`GET ${LIST}`]: [{ status: 200, body: { currentId: 'other', lastId: 'other', items: [PUB, row({ id: 'd', createdAt: '2027-03-01T00:00:00Z' }), other] } }],
      [`POST ${LIST}`]: [{ status: 201, body: { id: 'n3' } }],
      'GET /admin/pricing/price-versions/n3': [{ status: 200, body: detail('n3', rates(), 1) }],
      'PUT /admin/pricing/price-versions/n3/rates': [{ status: 200, body: {} }],
    });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'n3' });
    expect(f.calls.some((c) => c.path.includes('/price-versions/d'))).toBe(false);
  });

  it.each([
    ['someone saved first', { status: 409, body: { code: 'version_conflict' } }, 'conflict', 'd'],
    ['published or discarded meanwhile', { status: 409, body: { code: 'price_version_not_draft' } }, 'draft_gone', null],
    ['deleted meanwhile', { status: 404, body: { code: 'price_version_not_found' } }, 'draft_gone', null],
    ['no permission', { status: 403, body: { code: 'forbidden' } }, 'forbidden', 'd'],
  ] as const)('PUT answers %s', async (_n, reply, reason, draftId) => {
    const f = draftFlow({ ...reply, body: { ...reply.body } });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toMatchObject({ ok: false, reason, draftId });
  });

  it('a draft that is no longer a draft when read is not written', async () => {
    const f = fakeApi({ [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', rates(), 3, 'published') }] });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toMatchObject({ ok: false, reason: 'draft_gone', draftId: null });
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('the suggested supporter 0 is not sent when another price of the step is saved', async () => {
    const f = draftFlow({ status: 200, body: {} });
    // The own-entry form sends only its own cell; the supporter's suggested 0 lives in another form.
    await saveItemPrices(f.call, args({ [participationCell('runner_with_entry', 'd1')]: '500' }, { [participationCell('runner_with_entry', 'd1')]: '450.00' }));
    const sent = f.calls.find((c) => c.method === 'PUT')!.body as { participationRates: Array<{ participationType: string }> };
    expect(sent.participationRates.map((r) => r.participationType)).toEqual(['runner_with_entry']);
  });

  it('confirming the supporter price sends 0', async () => {
    const f = draftFlow({ status: 200, body: {} });
    await saveItemPrices(f.call, args({ [participationCell('supporter', null)]: '0.00' }));
    const sent = f.calls.find((c) => c.method === 'PUT')!.body as { participationRates: unknown[] };
    expect(sent.participationRates).toContainEqual({ participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '0' });
  });

  // ---- Task 19.fix-9: the supporter's free price, saved with the grid; the API's refusal shown on its row ----

  it('the supporter\'s shown 0 saved by the grid while another tab saved 25 for it: stale, nothing written', async () => {
    const s = participationCell('supporter', null);
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', rates({ participationRates: [...rates().participationRates, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }] })) }] });
    // The grid saw no supporter price (base ''), showed 0.00 and sends it with the entry price that was typed.
    const out = await saveItemPrices(f.call, args({ [participationCell('runner_with_entry', 'd1')]: '500', [s]: '0.00' }, { [participationCell('runner_with_entry', 'd1')]: '450.00', [s]: '' }));
    expect(out).toMatchObject({ ok: false, reason: 'stale' });
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('the grid\'s save sends the shown supporter 0 together with what was typed', async () => {
    const f = draftFlow({ status: 200, body: {} });
    await saveItemPrices(f.call, args({ [participationCell('runner_with_entry', 'd1')]: '500', [participationCell('supporter', null)]: '0.00' }, { [participationCell('runner_with_entry', 'd1')]: '450.00', [participationCell('supporter', null)]: '' }));
    const sent = f.calls.find((c) => c.method === 'PUT')!.body as { participationRates: unknown[] };
    expect(sent.participationRates).toEqual([
      { participationType: 'runner_with_entry', raceDistanceId: 'd1', amountPerPersonMinor: '50000' },
      { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '0' },
    ]);
  });

  it.each([
    ['a participation amount', 'participationRates.1.amountPerPersonMinor', participationCell('supporter', null), 'rejected'],
    ['a room price', 'roomRates.0.pricePerPersonMinor', roomCell('r1', 1, 'price'), 'rejected'],
    // Review 19.fix-9 (code, round 2): shown on the room's price, but said to be the extra night's.
    ['a hidden night (no extra nights): marked on the room price, as the night', 'roomRates.0.extraNightPerPersonMinor', roomCell('r1', 1, 'price'), 'rejected_night'],
  ] as const)('the API refuses %s (422 with its field): the error is on that row, one PUT', async (_n, field, cell, reason) => {
    const f = draftFlow({ status: 422, body: { code: 'validation_failed', message: 'Some fields are not valid', fields: [field] } });
    const out = await saveItemPrices(f.call, args({ [participationCell('supporter', null)]: '0.00' }));
    expect(out).toEqual({ ok: false, reason: 'cells', errors: [{ cell, reason }], draftId: 'd' });
    expect(f.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('a 422 whose field names no row (or no field at all) stays a general error', async () => {
    for (const body of [{ code: 'validation_failed', fields: ['version'] }, { code: 'validation_failed', fields: ['participationRates.9.amountPerPersonMinor'] }, { code: 'rate_duplicated' }]) {
      const f = draftFlow({ status: 422, body });
      expect(await saveItemPrices(f.call, args({ [participationCell('supporter', null)]: '0.00' }))).toMatchObject({ ok: false, reason: 'failed' });
    }
  });

  it('a room price without its extra-night price sends 0 for the night, as the full editor does', async () => {
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', rates({ roomRates: [] })) }], 'PUT /admin/pricing/price-versions/d/rates': [{ status: 200, body: {} }] });
    await saveItemPrices(f.call, args({ [roomCell('r1', 2, 'price')]: '900' }));
    expect((f.calls.find((c) => c.method === 'PUT')!.body as { roomRates: unknown[] }).roomRates).toEqual([{ roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: '90000', extraNightPerPersonMinor: '0' }]);
  });

  it('no permission to read or create versions: forbidden, nothing written', async () => {
    const f = fakeApi({ [`GET ${LIST}`]: [{ status: 403, body: { code: 'forbidden' } }] });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toMatchObject({ ok: false, reason: 'forbidden' });
  });
  // Code review round 2: two tabs. Tab A loaded occupancy 1 at 1000 and occupancy 2 at 800; tab B then set occupancy 1
  // to 1100. A changes only occupancy 2.
  const twoTabs = rates({ roomRates: [
    { roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: '110000', extraNightPerPersonMinor: '0' },
    { roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '0' },
  ] });
  const occ1 = roomCell('r1', 1, 'price');
  const occ2 = roomCell('r1', 2, 'price');
  it('another tab changed this item since the page loaded: nothing is written, the page reloads', async () => {
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', twoTabs) }] });
    const out = await saveItemPrices(f.call, args({ [occ2]: '850' }, { [occ1]: '1000.00', [occ2]: '800.00' }));
    expect(out).toMatchObject({ ok: false, reason: 'stale' });
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('only the edited cells change; every other rate is kept as the fresh draft has it', async () => {
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', twoTabs) }], 'PUT /admin/pricing/price-versions/d/rates': [{ status: 200, body: {} }] });
    // This time the page had loaded tab B's 1100, so its base matches.
    expect(await saveItemPrices(f.call, args({ [occ2]: '850' }, { [occ1]: '1100.00', [occ2]: '800.00' }))).toEqual({ ok: true, draftId: 'd' });
    const sent = f.calls.find((c) => c.method === 'PUT')!.body as { roomRates: Array<{ occupancy: number; pricePerPersonMinor: string }> };
    expect(sent.roomRates.map((r) => [r.occupancy, r.pricePerPersonMinor])).toEqual([[1, '110000'], [2, '85000']]);
  });
  it('a room added and priced in another tab is kept: the shape comes from the package read at save time', async () => {
    const withR2 = rates({ roomRates: [...rates().roomRates, { roomOptionId: 'r2', occupancy: 1, pricePerPersonMinor: '70000', extraNightPerPersonMinor: '0' }] });
    const freshPkg = { ...pkg, hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: {}, minOccupancy: 1, maxOccupancy: 2 }, { id: 'r2', name: {}, minOccupancy: 1, maxOccupancy: 1 }] }] };
    const f = fakeApi({ [PKG]: pkgReply(1, freshPkg), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', withR2) }], 'PUT /admin/pricing/price-versions/d/rates': [{ status: 200, body: {} }] });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }))).toEqual({ ok: true, draftId: 'd' });
    const sent = f.calls.find((c) => c.method === 'PUT')!.body as { roomRates: Array<{ roomOptionId: string }> };
    expect(sent.roomRates.map((r) => r.roomOptionId)).toContain('r2');
  });
  it('saving would drop a different number of rates than the page warned about: nothing is written', async () => {
    const old = rates({ extraRates: [{ extraId: 'gone', amountMinor: '500' }] });
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', old) }] });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }, undefined, 0))).toMatchObject({ ok: false, reason: 'stale' });
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('the warned drop goes through when the page showed it', async () => {
    const old = rates({ extraRates: [{ extraId: 'gone', amountMinor: '500' }] });
    const f = fakeApi({ [PKG]: pkgReply(), [`GET ${LIST}`]: [withDraft], 'GET /admin/pricing/price-versions/d': [{ status: 200, body: detail('d', old) }], 'PUT /admin/pricing/price-versions/d/rates': [{ status: 200, body: {} }] });
    expect(await saveItemPrices(f.call, args({ [extraCell('x1')]: '5' }, undefined, 1))).toEqual({ ok: true, draftId: 'd' });
  });
});

describe('clearing a room price on a package without extra nights (code review round 3, minor)', () => {
  const p1 = roomCell('r1', 1, 'price');
  const n1 = roomCell('r1', 1, 'night');
  it('the hidden extra-night cell is removed with the room price, so the rate goes', () => {
    expect(itemBody(detail('d', rates()), pkg, { [p1]: '' })).toEqual({ ok: true, body: { version: 3, roomRates: [], participationRates: rates().participationRates, extraRates: [] } });
  });
  it('withHiddenNights: only for an emptied room price, only without extra nights, never over a night cell that was sent', () => {
    expect(withHiddenNights({ [p1]: ' ' }, false)).toEqual({ [p1]: ' ', [n1]: '' });
    expect(withHiddenNights({ [p1]: '' }, true)).toEqual({ [p1]: '' });
    expect(withHiddenNights({ [p1]: '10' }, false)).toEqual({ [p1]: '10' });
    expect(withHiddenNights({ [p1]: '', [n1]: '5' }, false)).toEqual({ [p1]: '', [n1]: '5' });
    expect(withHiddenNights({ [extraCell('x1')]: '' }, false)).toEqual({ [extraCell('x1')]: '' });
  });
  it('a package that offers extra nights still asks for the room price when only the night is kept', () => {
    const nights = { ...pkg, maxExtraNightsAfter: 2 };
    const withNight = rates({ roomRates: [{ roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: '120000', extraNightPerPersonMinor: '9000' }] });
    expect(itemBody(detail('d', withNight), nights, { [p1]: '' })).toEqual({ ok: false, errors: [{ cell: p1, reason: 'price_needed' }] });
  });
});

describe('reconcilePriceForm (code review round 3)', () => {
  const a = roomCell('r1', 2, 'price');
  const b = roomCell('r1', 1, 'price');
  const cells = [a, b];
  const form0 = (saved: Cells): PriceForm => initPriceForm(saved, saved);

  it('a typed cell whose saved price changed elsewhere shows the new price, is no longer typed, and is marked was/now', () => {
    const typed = typeInto(form0({ [a]: '400.00', [b]: '300.00' }), a, '450');
    const next = reconcilePriceForm(typed, cells, { [a]: '500.00', [b]: '300.00' }, { [a]: '500.00', [b]: '300.00' });
    expect(next.values[a]).toBe('500.00');
    expect(next.base[a]).toBe('500.00');
    expect(next.touched.has(a)).toBe(false);
    expect(next.changed[a]).toEqual({ was: '400.00', now: '500.00' });
    expect(formDirty(next)).toBe(false);
    expect(priceFormSubmission(next, new Set()).changes).toEqual({});
  });
  it('a typed cell whose saved price did not change keeps the typed text and the price the person saw', () => {
    const typed = typeInto(form0({ [a]: '400.00', [b]: '300.00' }), a, '450');
    const next = reconcilePriceForm(typed, cells, { [a]: '400', [b]: '310.00' }, { [a]: '400', [b]: '310.00' });
    expect(next.values).toEqual({ [a]: '450', [b]: '310.00' });
    expect(next.base).toEqual({ [a]: '400.00', [b]: '310.00' });
    expect(next.changed).toEqual({});
    expect(priceFormSubmission(next, new Set())).toEqual({ changes: { [a]: '450' }, base: { [a]: '400.00', [b]: '310.00' } });
  });
  it('an untouched cell simply takes the new saved price, unmarked', () => {
    const next = reconcilePriceForm(form0({ [a]: '400.00', [b]: '' }), cells, { [a]: '500.00', [b]: '' }, { [a]: '500.00', [b]: '' });
    expect(next.values[a]).toBe('500.00');
    expect(next.changed).toEqual({});
  });
  it('this page\'s own save (the new saved price is what was typed) is not "changed elsewhere"', () => {
    const typed = typeInto(form0({ [a]: '400.00', [b]: '' }), a, '450');
    const next = reconcilePriceForm(typed, cells, { [a]: '450.00', [b]: '' }, { [a]: '450.00', [b]: '' });
    expect(next.changed).toEqual({});
    expect(next.values[a]).toBe('450.00');
    expect(formDirty(next)).toBe(false);
  });
  it('the mark stays until a save works; typing again makes the cell edited against the new price', () => {
    const typed = typeInto(form0({ [a]: '400.00', [b]: '' }), a, '450');
    const flagged = reconcilePriceForm(typed, cells, { [a]: '500.00', [b]: '' }, { [a]: '500.00', [b]: '' });
    const again = typeInto(flagged, a, '450');
    expect(again.changed[a]).toBeDefined();
    expect(cellEdited(again, a)).toBe(true);
    expect(priceFormSubmission(again, new Set()).base[a]).toBe('500.00');
    expect(priceFormSaved(again, { [a]: '450' }).changed).toEqual({});
  });
  it('a suggestion (the supporter\'s 0) is shown, not typed, and sent only as a confirmation', () => {
    const s = participationCell('supporter', null);
    const f = initPriceForm({ [s]: '' }, { [s]: '0.00' });
    expect(formDirty(f)).toBe(false);
    expect(priceFormSubmission(f, new Set([s])).changes).toEqual({ [s]: '0.00' });
    expect(priceFormSubmission(f, new Set()).changes).toEqual({});
  });
  it('returns the same object when nothing changed (no render loop)', () => {
    const f = typeInto(form0({ [a]: '400.00', [b]: '' }), a, '450');
    expect(reconcilePriceForm(f, cells, { [a]: '400.00', [b]: '' }, { [a]: '400.00', [b]: '' })).toBe(f);
  });
});

/**
 * Two tabs against one stateful fake API (the draft's rates, with a compare-and-set version). Each tab holds the form of
 * one or more items as `InlinePrices` does: it reloads the saved cells after every save and reconciles each form with them.
 */
describe('two tabs, one draft: a reload never rebases typed prices (code review round 3, scenarios A and B)', () => {
  const R2 = roomCell('r1', 2, 'price');
  const R1 = roomCell('r1', 1, 'price');
  const X = extraCell('x1');
  const twoRooms = { ...pkg, hotels: [{ hotel: { name: 'Old Camp' }, rooms: [{ id: 'r1', name: {}, minOccupancy: 1, maxOccupancy: 2 }] }] };

  function server() {
    const db = {
      version: 1,
      rates: rates({ roomRates: [
        { roomOptionId: 'r1', occupancy: 1, pricePerPersonMinor: '30000', extraNightPerPersonMinor: '0' },
        { roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: '40000', extraNightPerPersonMinor: '0' },
      ] }) as RatesJson,
      puts: 0,
    };
    const list = { currentId: null, lastId: 'd', items: [row({ id: 'd', createdAt: '2027-03-01T00:00:00Z' })] };
    const call: Caller = async (path, init = {}) => {
      const method = init.method ?? 'GET';
      if (method === 'GET' && path === LIST) return { status: 200, body: list } as never;
      if (method === 'GET' && path === '/admin/catalogue/packages/p') return { status: 200, body: twoRooms } as never;
      if (method === 'GET' && path === '/admin/pricing/price-versions/d') return { status: 200, body: detail('d', structuredClone(db.rates), db.version) } as never;
      if (method === 'PUT' && path === '/admin/pricing/price-versions/d/rates') {
        const body = init.body as SetRatesBody;
        if (body.version !== db.version) return { status: 409, body: { code: 'version_conflict' } } as never;
        db.rates = { roomRates: body.roomRates, participationRates: body.participationRates, extraRates: body.extraRates.map((e) => ({ ...e })) } as RatesJson;
        db.version += 1;
        db.puts += 1;
        return { status: 200, body: {} } as never;
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    return { db, call };
  }

  function tab(call: Caller, db: { rates: RatesJson }, items: Record<string, string[]>) {
    let saved = ratesToCells(db.rates);
    const pick = (cs: string[]) => Object.fromEntries(cs.map((c) => [c, saved[c] ?? '']));
    const forms: Record<string, PriceForm> = Object.fromEntries(Object.entries(items).map(([k, cs]) => [k, initPriceForm(pick(cs), pick(cs))]));
    const reload = () => {
      saved = ratesToCells(db.rates);
      for (const [k, cs] of Object.entries(items)) forms[k] = reconcilePriceForm(forms[k]!, cs, pick(cs), pick(cs));
    };
    return {
      forms,
      reload,
      type: (item: string, cell: string, text: string) => { forms[item] = typeInto(forms[item]!, cell, text); },
      /** The item's save button: does nothing when the form is not dirty (the button is disabled then). */
      save: async (item: string) => {
        if (!formDirty(forms[item]!)) return 'disabled' as const;
        const { changes, base } = priceFormSubmission(forms[item]!, new Set());
        const out = await saveItemPrices(call, { packageId: 'p', changes, base, droppedShown: 0, draftLabel: 'L' });
        reload();
        if (out.ok) forms[item] = priceFormSaved(forms[item]!, changes);
        return out.ok ? ('ok' as const) : out.reason;
      },
    };
  }

  it('scenario A: A saw $400 and typed $450, B saved $500; A\'s save is refused, the cell shows $500, and a second click writes nothing', async () => {
    const { db, call } = server();
    const A = tab(call, db, { room: [R1, R2] });
    const B = tab(call, db, { room: [R1, R2] });
    A.type('room', R2, '450');
    B.type('room', R2, '500');
    expect(await B.save('room')).toBe('ok');
    expect(await A.save('room')).toBe('stale');
    expect(A.forms.room!.values[R2]).toBe('500.00');
    expect(A.forms.room!.changed[R2]).toEqual({ was: '400.00', now: '500.00' });
    expect(await A.save('room')).toBe('disabled');
    expect(ratesToCells(db.rates)[R2]).toBe('500.00');
    expect(db.puts).toBe(1);
    // A enters 450 again, having seen 500: that is a decision made on the current price, and it saves.
    A.type('room', R2, '450');
    expect(await A.save('room')).toBe('ok');
    expect(ratesToCells(db.rates)[R2]).toBe('450.00');
    expect(A.forms.room!.changed).toEqual({});
  });

  it('scenario B: A has $450 unsaved on R, B changes R to $500, A saves another item; R is not rebased and its next save writes nothing', async () => {
    const { db, call } = server();
    const A = tab(call, db, { room: [R1, R2], extra: [X] });
    const B = tab(call, db, { room: [R1, R2] });
    A.type('room', R2, '450');
    B.type('room', R2, '500');
    expect(await B.save('room')).toBe('ok');
    A.type('extra', X, '25');
    expect(await A.save('extra')).toBe('ok');
    expect(ratesToCells(db.rates)[X]).toBe('25.00');
    expect(A.forms.room!.values[R2]).toBe('500.00');
    expect(A.forms.room!.base[R2]).toBe('500.00');
    expect(A.forms.room!.changed[R2]).toEqual({ was: '400.00', now: '500.00' });
    expect(await A.save('room')).toBe('disabled');
    expect(ratesToCells(db.rates)[R2]).toBe('500.00');
  });

  it('scenario B, plain reload (any catalogue change): same result', async () => {
    const { db, call } = server();
    const A = tab(call, db, { room: [R1, R2] });
    const B = tab(call, db, { room: [R1, R2] });
    A.type('room', R2, '450');
    B.type('room', R2, '500');
    await B.save('room');
    A.reload();
    expect(A.forms.room!.values[R2]).toBe('500.00');
    expect(await A.save('room')).toBe('disabled');
    expect(ratesToCells(db.rates)[R2]).toBe('500.00');
  });

  it('a reload where the typed cell\'s saved price did not change keeps the typed text, and the save goes through', async () => {
    const { db, call } = server();
    const A = tab(call, db, { room: [R1, R2] });
    const B = tab(call, db, { room: [R1, R2] });
    A.type('room', R2, '450');
    B.type('room', R1, '310');
    await B.save('room');
    A.reload();
    expect(A.forms.room!.values).toEqual({ [R1]: '310.00', [R2]: '450' });
    expect(A.forms.room!.changed).toEqual({});
    expect(await A.save('room')).toBe('ok');
    expect(ratesToCells(db.rates)).toMatchObject({ [R1]: '310.00', [R2]: '450.00' });
  });
});

describe('publishBlock', () => {
  it.each([
    ['unsaved typing comes first', 2, { missing: [] }, 'unsaved'],
    ['unsaved even when the draft is complete', 1, { missing: [] }, 'unsaved'],
    ['a draft that lacks prices', 0, { missing: [{ kind: 'extra' as const, extraId: 'x' }] }, 'incomplete'],
    ['no draft at all', 0, null, 'incomplete'],
    ['saved and complete', 0, { missing: [] }, null],
  ] as const)('%s', (_n, unsaved, draft, expected) => {
    expect(publishBlock(unsaved, draft as never)).toBe(expected);
  });
});

describe('purity', () => {
  it('has_no_floating_point_money_calls in the package page price code', () => {
    for (const file of [join(__dirname, 'package-setup.ts'), join(__dirname, '../components/admin/catalogue/package-setup.tsx'), join(__dirname, '../components/admin/catalogue/package-detail.tsx')]) {
      const src = readFileSync(file, 'utf8');
      for (const banned of [/parseFloat/, /\.toFixed\(/, /Math\.(round|floor|ceil|trunc|pow)/, /toLocaleString/, /NumberFormat/, /\bNumber\(\s*[a-z]*[Mm]inor/]) {
        expect(src, `${file} ${banned}`).not.toMatch(banned);
      }
    }
  });
});

describe('rejectedCells (task 19.fix-9)', () => {
  const sent: SetRatesBody = {
    version: 1,
    roomRates: [{ roomOptionId: 'r1', occupancy: 2, pricePerPersonMinor: '90000', extraNightPerPersonMinor: '0' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: 'd1', amountPerPersonMinor: '45000' }, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '0' }],
    extraRates: [{ extraId: 'x1', amountMinor: '8950' }],
  };
  it.each([
    [['roomRates.0.pricePerPersonMinor'], true, [{ cell: roomCell('r1', 2, 'price'), reason: 'rejected' }]],
    [['roomRates.0.extraNightPerPersonMinor'], true, [{ cell: roomCell('r1', 2, 'night'), reason: 'rejected' }]],
    [['roomRates.0.extraNightPerPersonMinor'], false, [{ cell: roomCell('r1', 2, 'price'), reason: 'rejected_night' }]],
    [['participationRates.0.amountPerPersonMinor'], false, [{ cell: participationCell('runner_with_entry', 'd1'), reason: 'rejected' }]],
    [['participationRates.1.amountPerPersonMinor', 'participationRates.1'], false, [{ cell: participationCell('supporter', null), reason: 'rejected' }]],
    [['extraRates.0.amountMinor'], false, [{ cell: extraCell('x1'), reason: 'rejected' }]],
    [['extraRates.3.amountMinor'], false, []],
    [['version'], false, []],
    [['extraRates.0.amountMinor', 'reason'], false, []],
    [[], false, []],
  ] as const)('%j (extra nights: %s)', (fields, nights, want) => {
    expect(rejectedCells(sent, [...fields], nights)).toEqual(want);
  });
  it('not a list: nothing', () => {
    expect(rejectedCells(sent, undefined, false)).toEqual([]);
    expect(rejectedCells(sent, 'roomRates.0', false)).toEqual([]);
  });
});
