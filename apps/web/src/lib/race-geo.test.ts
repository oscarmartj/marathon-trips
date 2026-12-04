import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import * as geoModule from '@mt/shared/geo';
import { describe, expect, it } from 'vitest';
import { RaceGeoFields } from '@/components/admin/catalogue/race-geo-fields';
import { newRaceFields, newRaceValues, raceBody, raceFields } from '@/components/admin/catalogue/races-panel';
import { type Geo, countryName, countryOptions, firstEditionFrom, onCityChange, onCountryChange, zoneOptions } from './race-geo';

// Task 14.2: the linking rules of the race form. The markup is checked on the server render; the lazy load and the clicks run in e2e/race-form-geo.spec.ts.
const geo = geoModule as unknown as Geo;

describe('country options', () => {
  it('names every listed country in English, sorted by name, with the code as the value', () => {
    const options = countryOptions(geo);
    expect(options).toHaveLength(geo.GEO_COUNTRY_CODES.length);
    expect(options.find((o) => o.value === 'AU')?.label).toBe('Australia');
    expect(options.find((o) => o.value === 'GL')?.label).toBe('Greenland');
    for (const o of options) expect(o.label.length, o.value).toBeGreaterThan(0);
    expect(options.map((o) => o.label)).toEqual([...options.map((o) => o.label)].sort((a, b) => a.localeCompare(b, 'en')));
    expect(countryName('AU')).toBe('Australia');
  });
});

describe('linking rules', () => {
  it('changing the country clears the city and never leaves a zone of the old country', () => {
    expect(onCountryChange(geo, 'JP')).toEqual({ countryCode: 'JP', city: '', timeZone: 'Asia/Tokyo' });
    expect(onCountryChange(geo, 'AU')).toEqual({ countryCode: 'AU', city: '', timeZone: '' });
    expect(onCountryChange(geo, '')).toEqual({ countryCode: '', city: '', timeZone: '' });
    for (const cc of geo.GEO_COUNTRY_CODES) {
      const next = onCountryChange(geo, cc);
      expect(next.timeZone === '' || geo.zonesOf(cc).includes(next.timeZone), cc).toBe(true);
    }
  });

  it.each([
    ['AU', 'Perth', '', 'Australia/Perth'],
    ['AU', 'Brisbane', 'Australia/Perth', 'Australia/Brisbane'],
    ['AU', 'gold coast', '', 'Australia/Brisbane'],
    ['AU', 'Tiny Town', 'Australia/Hobart', 'Australia/Hobart'],
    ['AU', 'Tiny Town', '', ''],
    ['AU', 'Per', 'Australia/Perth', 'Australia/Perth'],
    ['NZ', 'Perth', '', ''],
  ])('city %s / %s keeps or sets the zone (%s -> %s)', (cc, city, zone, expected) => {
    expect(onCityChange(geo, cc, city, zone)).toEqual({ city, timeZone: expected });
  });

  it('offers only the zones of the country, and keeps a saved zone that is not in the list', () => {
    expect(zoneOptions(geo, 'NZ', '')).toEqual(['Pacific/Auckland', 'Pacific/Chatham']);
    expect(zoneOptions(geo, 'NZ', 'Pacific/Auckland')).toEqual(['Pacific/Auckland', 'Pacific/Chatham']);
    expect(zoneOptions(geo, 'AU', 'UTC')[0]).toBe('UTC');
    expect(zoneOptions(geo, '', '')).toEqual([]);
  });
});

describe('race date to first edition', () => {
  const v = (over: Record<string, string | boolean>) => ({ raceDate: '', raceEndDate: '', dateConfirmed: false, ...over });
  it.each([
    ['no date', v({}), { ok: true }],
    ['a date', v({ raceDate: '2027-07-04' }), { ok: true, firstEdition: { startDate: '2027-07-04', endDate: null, dateStatus: 'provisional' } }],
    ['a date, confirmed', v({ raceDate: '2027-07-04', dateConfirmed: true }), { ok: true, firstEdition: { startDate: '2027-07-04', endDate: null, dateStatus: 'confirmed' } }],
    ['a range', v({ raceDate: '2027-12-31', raceEndDate: '2028-01-02' }), { ok: true, firstEdition: { startDate: '2027-12-31', endDate: '2028-01-02', dateStatus: 'provisional' } }],
    ['same day end', v({ raceDate: '2028-01-01', raceEndDate: '2028-01-01' }), { ok: true, firstEdition: { startDate: '2028-01-01', endDate: '2028-01-01', dateStatus: 'provisional' } }],
    ['end before start', v({ raceDate: '2027-07-04', raceEndDate: '2027-07-03' }), { ok: false, problem: 'dateEndBeforeStart' }],
    ['end without start', v({ raceEndDate: '2027-07-03' }), { ok: false, problem: 'dateEndNeedsStart' }],
    ['confirmed without a date', v({ dateConfirmed: true }), { ok: false, problem: 'dateConfirmedNeedsDate' }],
    ['a half typed date', v({ raceDate: '2027-07' }), { ok: true }],
  ])('%s', (_name, input, expected) => {
    expect(firstEditionFrom(input)).toEqual(expected);
  });

  it('is the same on a machine in any time zone: the text is passed through untouched', () => {
    const out = firstEditionFrom(v({ raceDate: '2027-12-31' }));
    expect(out).toMatchObject({ ok: true, firstEdition: { startDate: '2027-12-31' } });
  });
});

describe('the race forms', () => {
  it('the create form has the date fields after the place fields, and usual month follows the date', () => {
    const keys = newRaceFields().map((f) => f.key);
    expect(keys).toEqual(['name', 'slug', 'countryCode', 'raceDate', 'raceEndDate', 'dateConfirmed', 'raceType', 'typicalMonth', 'summary', 'websiteUrl']);
    const date = newRaceFields().find((f) => f.key === 'raceDate')!;
    expect(date.onChange!('2027-07-04', {})).toEqual({ typicalMonth: '7' });
    expect(date.onChange!('2028-01-01', {})).toEqual({ typicalMonth: '1' });
    expect(date.onChange!('', {})).toEqual({});
    const month = newRaceFields().find((f) => f.key === 'typicalMonth')!;
    expect(month.disabledWhen!({ raceDate: '2027-07-04' })).toBe(true);
    expect(month.disabledWhen!({ raceDate: '' })).toBe(false);
  });

  it('the edit form has the linked place fields and no date fields', () => {
    expect(raceFields().map((f) => f.key)).not.toContain('raceDate');
    expect(raceFields().find((f) => f.key === 'countryCode')?.type).toBe('custom');
  });

  it('the API body carries the three values and no edition on its own', () => {
    const body = raceBody({ ...newRaceValues, name: 'Test', countryCode: 'au', city: ' Perth ', timeZone: 'Australia/Perth', summary: 'x' });
    expect(body).toMatchObject({ countryCode: 'AU', city: 'Perth', timeZone: 'Australia/Perth' });
    expect(body).not.toHaveProperty('firstEdition');
  });

  it('renders labelled controls, each linked to its hint, disabled until the data has loaded', () => {
    const html = renderToStaticMarkup(createElement(RaceGeoFields, { id: 'f', values: { countryCode: 'AU', city: '', timeZone: '' }, update: () => undefined }));
    for (const field of ['country', 'city', 'zone']) {
      expect(html).toMatch(new RegExp(`<label for="f-${field}">`));
      expect(html).toContain(`id="f-${field}"`);
      expect(html).toContain(`aria-describedby="f-${field}-hint"`);
      expect(html).toContain(`id="f-${field}-hint"`);
    }
    expect(html).toContain('list="f-city-list"');
    expect(html.match(/disabled=""/g)).toHaveLength(3);
    expect(html).toContain('Loading the list');
  });
});
