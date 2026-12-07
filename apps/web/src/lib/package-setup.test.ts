import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chooseDraft, droppedOnSave, editedCells, itemBody, itemDirty, mergeCells, publishBlock, saveItemPrices, type Caller } from './package-setup';
import { extraCell, participationCell, roomCell, type RatesJson, type VersionRow } from './pricing-panel';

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
