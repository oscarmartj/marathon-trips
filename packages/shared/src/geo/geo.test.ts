import { describe, expect, it } from 'vitest';
import { ISO_COUNTRY_CODES } from '../iso-countries';
import { CURATED_CITIES, COUNTRY_ZONES, GEO_COUNTRY_CODES, citySuggestions, matchCity, monthOfIsoDate, raceGeoProblem, zonesOf } from './index';

describe('geo data (task 14.2)', () => {
  it('lists only valid ISO 3166-1 alpha-2 codes, each with at least one zone', () => {
    expect(GEO_COUNTRY_CODES.length).toBeGreaterThan(200);
    for (const cc of GEO_COUNTRY_CODES) {
      expect(ISO_COUNTRY_CODES.has(cc), cc).toBe(true);
      expect(zonesOf(cc).length, cc).toBeGreaterThan(0);
    }
  });

  it('lists only zones this runtime accepts as IANA zones, each under exactly one country', () => {
    const seen = new Map<string, string>();
    for (const [cc, zones] of Object.entries(COUNTRY_ZONES)) {
      for (const zone of zones) {
        expect(() => new Intl.DateTimeFormat('en-AU', { timeZone: zone }), zone).not.toThrow();
        expect(seen.get(zone), `${zone} is listed under ${seen.get(zone)} and ${cc}`).toBeUndefined();
        seen.set(zone, cc);
        expect(raceGeoProblem(cc, zone), zone).toBeNull();
      }
    }
  });

  it('keeps the zones the project already uses', () => {
    expect(zonesOf('AU')).toEqual(expect.arrayContaining(['Australia/Brisbane', 'Australia/Perth', 'Australia/Sydney', 'Australia/Hobart']));
    expect(zonesOf('GL')).toContain('America/Nuuk');
    expect(zonesOf('NZ')).toContain('Pacific/Auckland');
  });

  it('every curated city has a zone of its own country, and every curated country is a listed country', () => {
    for (const [cc, cities] of Object.entries(CURATED_CITIES)) {
      expect(GEO_COUNTRY_CODES, cc).toContain(cc);
      for (const [city, zone] of cities) expect(zonesOf(cc), `${city} -> ${zone}`).toContain(zone);
    }
  });
});

describe('raceGeoProblem', () => {
  it.each([
    ['AU', 'Australia/Brisbane', null],
    ['NZ', 'Pacific/Auckland', null],
    ['AU', 'Pacific/Auckland', 'time_zone_country_mismatch'],
    ['AU', 'Mars/Olympus_Mons', 'time_zone_unknown'],
    ['AU', 'australia/brisbane', 'time_zone_unknown'],
    ['AU', 'UTC', 'time_zone_unknown'],
    ['AU', '', 'time_zone_unknown'],
    ['au', 'Australia/Brisbane', 'country_code_unknown'],
    ['', 'Australia/Brisbane', 'country_code_unknown'],
    ['ZZ', 'Australia/Brisbane', 'country_code_unknown'],
    ['BV', 'Atlantic/Bouvet', 'country_code_unknown'],
    ['__proto__', 'Australia/Brisbane', 'country_code_unknown'],
  ])('%s + %s -> %s', (cc, zone, expected) => {
    expect(raceGeoProblem(cc, zone)).toBe(expected);
  });
});

describe('cities', () => {
  it('suggests curated cities first-class, plus a city per zone id, sorted, with the implied zone', () => {
    const au = citySuggestions('AU');
    expect(au.find((s) => s.city === 'Perth')?.zone).toBe('Australia/Perth');
    expect(au.find((s) => s.city === 'Gold Coast')?.zone).toBe('Australia/Brisbane');
    expect(au.find((s) => s.city === 'Broken Hill')?.zone).toBe('Australia/Broken_Hill');
    expect(au.map((s) => s.city)).toEqual([...au.map((s) => s.city)].sort((a, b) => a.localeCompare(b, 'en')));
    expect(new Set(au.map((s) => s.city.toLowerCase())).size).toBe(au.length);
    for (const s of au) expect(zonesOf('AU')).toContain(s.zone);
  });

  it('matches a typed city ignoring case and space, and leaves an unknown town unmatched', () => {
    expect(matchCity('AU', '  perth ')?.zone).toBe('Australia/Perth');
    expect(matchCity('AU', 'Tiny Town')).toBeUndefined();
    expect(matchCity('AU', '')).toBeUndefined();
    expect(matchCity('ZZ', 'Perth')).toBeUndefined();
  });
});

describe('monthOfIsoDate', () => {
  it.each([['2026-12-31', 12], ['2027-01-01', 1], ['2028-02-29', 2], ['2027-07-04', 7]])('%s -> %i, whatever the machine time zone', (d, m) => {
    expect(monthOfIsoDate(d)).toBe(m);
  });
});
