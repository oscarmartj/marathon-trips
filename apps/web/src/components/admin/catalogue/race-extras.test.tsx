import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { catalogueError } from './kit';
import { entryBody, offerBody, offerOf, offerValues, visibleEntries, type CatalogueEntry, type OfferedExtra } from './race-extras';
import { OfferRow, offerFields } from './package-extras-section';
import { RaceExtrasTable, entryFields } from './race-extras-section';

// Task 16.1b: the pieces of the extras catalogue panel. The whole flow (create, offer in two packages, see them in the builder) runs in e2e/extras-catalogue.spec.ts.
const entry = (n: number, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({ id: `e${n}`, kind: 'excursion', name: { 'en-AU': `Tour ${n}`, 'es-ES': `Visita ${n}` }, description: { 'en-AU': 'A tour.' }, pricingUnit: 'per_person', availableTo: 'all', archived: false, version: 1, liveOffers: 0, ...over });
const offer = (n: number, over: Partial<OfferedExtra> = {}): OfferedExtra => ({ id: `o${n}`, raceExtraId: `e${n}`, kind: 'excursion', name: {}, mandatory: false, maxPerBooking: null, poolId: null, schedule: null, version: 2, ...over });

describe('entryBody', () => {
  it('keeps the other languages and trims the English text', () => {
    const b = entryBody({ name: '  City tour ', kind: 'experience', description: '', pricingUnit: 'per_booking', availableTo: 'runners' }, { name: { 'en-AU': 'Old', 'es-ES': 'Viejo' }, description: { 'en-AU': 'Old text', 'es-ES': 'Texto' } });
    expect(b).toEqual({ kind: 'experience', name: { 'en-AU': 'City tour', 'es-ES': 'Viejo' }, description: { 'es-ES': 'Texto' }, pricingUnit: 'per_booking', availableTo: 'runners' });
  });
  it('a new entry has an empty description object', () => {
    expect(entryBody({ name: 'A', kind: 'meal', description: '', pricingUnit: 'per_person', availableTo: 'all' }).description).toEqual({});
  });
});

describe('visibleEntries', () => {
  const entries = [entry(1), entry(2, { archived: true }), entry(3, { archived: true })];
  it.each([
    ['archived and not offered are hidden', [], ['e1']],
    ['an archived entry still offered stays so it can be withdrawn', [offer(2)], ['e1', 'e2']],
    ['an active entry is always shown', [offer(1)], ['e1']],
  ] as const)('%s', (_n, offered, ids) => {
    expect(visibleEntries(entries, [...offered]).map((e) => e.id)).toEqual(ids);
  });
});

describe('offerBody', () => {
  const base = { mandatory: true, maxPerBooking: ' 4 ', poolId: '', departure: '', origin: '', destination: '' };
  it.each([
    ['numbers, empty stock is null', base, 'excursion', { mandatory: true, maxPerBooking: 4, poolId: null, schedule: null }],
    ['blank maximum is null', { ...base, maxPerBooking: '' }, 'excursion', { mandatory: true, maxPerBooking: null, poolId: null, schedule: null }],
    ['a schedule is ignored for a non-transfer', { ...base, departure: '07:00' }, 'meal', { mandatory: true, maxPerBooking: 4, poolId: null, schedule: null }],
    ['a transfer keeps only what is filled', { ...base, mandatory: false, departure: '07:00', destination: 'Stadium' }, 'transfer', { mandatory: false, maxPerBooking: 4, poolId: null, schedule: { departure: '07:00', destination: 'Stadium' } }],
  ] as const)('%s', (_n, v, kind, expected) => {
    expect(offerBody(v, kind, 5)).toEqual({ ...expected, version: 5 });
  });
  it('round trips the offer values', () => {
    const o = offer(1, { mandatory: true, maxPerBooking: 3, poolId: 'p1', schedule: { origin: 'Hotel' } });
    expect(offerValues(o)).toMatchObject({ mandatory: true, maxPerBooking: '3', poolId: 'p1', origin: 'Hotel', departure: '' });
    expect(offerOf([o], 'e1')).toBe(o);
    expect(offerOf([o], 'e9')).toBeUndefined();
  });
});

describe('RaceExtrasTable', () => {
  const html = (entries: CatalogueEntry[]) => renderToStaticMarkup(<RaceExtrasTable entries={entries} actions={() => <span>actions</span>} />);
  it('is a real table with a caption and header cells', () => {
    const out = html([entry(1)]);
    expect(out).toContain('<caption>Extras and experiences of this race</caption>');
    expect(out).toContain('scope="col"');
    expect(out).toContain('<th scope="row">Tour 1</th>');
  });
  it('shows kind labels including experience, and the archived badge', () => {
    const out = html([entry(1, { kind: 'experience', archived: true })]);
    expect(out).toContain('Experience');
    expect(out).toContain('Archived');
  });
  it('links the packages that offer it, and falls back to a count without package access', () => {
    const withOffers = entry(1, { liveOffers: 1, offers: [{ extraId: 'x', packageId: 'p1', packageSlug: 'weekend', editionYear: 2027, mandatory: false, withdrawn: false }, { extraId: 'y', packageId: 'p2', packageSlug: 'old', editionYear: 2026, mandatory: false, withdrawn: true }] });
    const out = html([withOffers]);
    expect(out).toContain('href="/admin/packages/p1"');
    expect(out).toContain('weekend (2027)');
    expect(out).not.toContain('old (2026)');
    expect(html([entry(2, { liveOffers: 3 })])).toContain('3 packages');
  });
});

describe('fields', () => {
  it('the catalogue form offers every kind, with experience', () => {
    const kind = entryFields().find((f) => f.key === 'kind')!;
    expect(kind.options?.map((o) => o.value)).toContain('experience');
  });
  it('schedule fields exist for transfers only', () => {
    const keys = (kind: string) => offerFields(kind, []).map((f) => f.key);
    expect(keys('transfer')).toContain('departure');
    expect(keys('excursion')).not.toContain('departure');
    expect(keys('excursion')).toEqual(['mandatory', 'maxPerBooking', 'poolId']);
  });
});

describe('OfferRow', () => {
  const html = (e: CatalogueEntry, o?: OfferedExtra) => renderToStaticMarkup(<OfferRow entry={e} offer={o} checkbox={<span>box</span>} settings={<span>settings-block</span>} />);
  it('shows the settings only once offered', () => {
    expect(html(entry(1))).not.toContain('settings-block');
    expect(html(entry(1), offer(1))).toContain('settings-block');
  });
  it('tags a compulsory offer and an archived entry', () => {
    const out = html(entry(1, { archived: true }), offer(1, { mandatory: true }));
    expect(out).toContain('(compulsory)');
    expect(out).toContain('archived in the race');
  });
});

describe('error copy', () => {
  it.each([
    ['race_extra_priced', 409, 'already been priced or booked'],
    ['race_extra_archived', 409, 'archived'],
    ['race_extra_other_race', 422, 'own race'],
    ['race_extra_shared', 409, "race's extras"],
    ['race_extra_not_found', 404, 'could not be found'],
    ['extra_already_offered', 409, 'already offers'],
    ['extra_not_found', 404, 'no longer offers'],
    ['extra_has_rates', 409, 'published prices'],
    ['version_conflict', 409, 'Someone else changed this'],
  ])('%s has its own sentence', (code, status, text) => {
    expect(catalogueError({ status, body: { code } })).toContain(text);
  });
  it('a 403 uses the general text', () => {
    expect(catalogueError({ status: 403, body: {} })).not.toBe('');
  });
});
