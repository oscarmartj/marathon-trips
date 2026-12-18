export interface HotelRow {
  id: string;
  name: string;
  city: string;
  countryCode?: string;
  address?: string;
}

const same = (a: string | undefined, b: string): boolean => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a hotel is in the race's country and city. */
export const isInRaceCity = (hotel: HotelRow, race: { countryCode: string; city: string }): boolean =>
  same(hotel.countryCode, race.countryCode) && same(hotel.city, race.city);

/**
 * The hotels that can still be added to a package. The race's country and city come first; with `showAll` off the
 * other hotels are left out, unless none is left to add in that city (then all are shown so the list is never empty).
 */
export function hotelChoices(hotels: HotelRow[], linkedIds: string[], race: { countryCode: string; city: string } | undefined, showAll: boolean): { options: HotelRow[]; local: number; inCity: number; narrowed: boolean } {
  const free = hotels.filter((h) => !linkedIds.includes(h.id));
  if (!race) return { options: free, local: 0, inCity: 0, narrowed: false };
  const local = free.filter((h) => isInRaceCity(h, race));
  // Hotels of the race city that are already in the package still count: "none set up" is about the hotel list, not about what is left to add (19.2).
  const inCity = hotels.filter((h) => isInRaceCity(h, race)).length;
  if (showAll || local.length === 0) return { options: [...local, ...free.filter((h) => !isInRaceCity(h, race))], local: local.length, inCity, narrowed: false };
  return { options: local, local: local.length, inCity, narrowed: true };
}
