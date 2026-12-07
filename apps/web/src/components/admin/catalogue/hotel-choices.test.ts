import { describe, expect, it } from 'vitest';
import { hotelChoices, type HotelRow } from './hotel-choices';

// Task 16.5: the package's "Add a hotel" list puts the race's country and city first.
const race = { countryCode: 'AU', city: 'Gold Coast' };
const hotels: HotelRow[] = [
  { id: 'a', name: 'Alpha Inn', city: 'Cairns', countryCode: 'AU' },
  { id: 'b', name: 'Beach House', city: 'gold coast', countryCode: 'AU' },
  { id: 'c', name: 'Gold Coast Lodge', city: 'Gold Coast', countryCode: 'NZ' },
  { id: 'd', name: 'Delta Suites', city: 'Gold Coast', countryCode: 'AU' },
];

describe('hotelChoices', () => {
  it.each([
    { name: 'only the race city by default', showAll: false, linked: [], ids: ['b', 'd'], narrowed: true },
    { name: 'race city first with show all', showAll: true, linked: [], ids: ['b', 'd', 'a', 'c'], narrowed: false },
    { name: 'leaves out hotels already in the package', showAll: false, linked: ['b'], ids: ['d'], narrowed: true },
  ])('$name', ({ showAll, linked, ids, narrowed }) => {
    const r = hotelChoices(hotels, linked, race, showAll);
    expect(r.options.map((h) => h.id)).toEqual(ids);
    expect(r.narrowed).toBe(narrowed);
  });

  it('shows every hotel when none is in the race city, and when the race is not loaded yet', () => {
    const r = hotelChoices(hotels, [], { countryCode: 'FR', city: 'Paris' }, false);
    expect(r.options).toHaveLength(4);
    expect(r.local).toBe(0);
    expect(r.narrowed).toBe(false);
    expect(hotelChoices(hotels, [], undefined, false).options).toHaveLength(4);
  });
});
