import { getCollections, getFeaturedRaces, getRace, searchRaces, type PublicCollection, type RaceDetail, type RaceSummary } from './catalogue';
import { hasOpenPackage } from './catalogue-format';

// Task 17.5: what the home page shows, read from the public catalogue. Pure helpers first, then the loader.

/** Races shown as tiles at most (the list page has the rest) and slides in the hero at most. */
export const MAX_TILES = 12;
export const MAX_SLIDES = 5;

/** `open`: a package is open for booking. `soon`: none is. `unknown`: the race's detail could not be read, so we claim nothing. */
export type TileStatus = 'open' | 'soon' | 'unknown';
export interface HomeTile {
  race: RaceSummary;
  status: TileStatus;
}

export const tileStatus = (detail: RaceDetail | null | undefined): TileStatus => (detail ? (hasOpenPackage(detail) ? 'open' : 'soon') : 'unknown');

const RANK: Record<TileStatus, number> = { open: 0, unknown: 1, soon: 2 };

/** Races with open packages first, then those whose state is unknown, then "Coming soon"; each group keeps the incoming order. */
export function orderTiles(tiles: readonly HomeTile[]): HomeTile[] {
  return tiles.map((tile, i) => ({ tile, i })).sort((a, b) => RANK[a.tile.status] - RANK[b.tile.status] || a.i - b.i).map((x) => x.tile);
}

/** The races the owner picked, in their order; with none picked (or the list unreachable), the first upcoming races. */
async function chooseRaces(): Promise<{ races: RaceSummary[]; chosen: boolean }> {
  try {
    const chosen = await getFeaturedRaces();
    if (chosen.length > 0) return { races: chosen, chosen: true };
  } catch {
    // fall through to the automatic list
  }
  try {
    return { races: (await searchRaces({})).items, chosen: false };
  } catch {
    return { races: [], chosen: false };
  }
}

export interface HomeData {
  /** Featured races only (never the automatic list): they drive the hero. */
  slides: RaceSummary[];
  tiles: HomeTile[];
  /** True when the owner chose the races (the section says "featured"). */
  chosen: boolean;
  collections: PublicCollection[];
}

/** Every part is read on its own: when one fails the page still renders, with that part left out. */
export async function loadHome(): Promise<HomeData> {
  const [{ races, chosen }, collections] = await Promise.all([chooseRaces(), getCollections().catch(() => [] as PublicCollection[])]);
  const shown = races.slice(0, MAX_TILES);
  const details = await Promise.all(shown.map((r) => getRace(r.slug).catch(() => undefined)));
  const tiles = orderTiles(shown.map((race, i) => ({ race, status: tileStatus(details[i]) })));
  return { slides: chosen ? races.slice(0, MAX_SLIDES) : [], tiles, chosen, collections };
}
