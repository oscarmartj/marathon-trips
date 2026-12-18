// Task 19.6 (plan docs/plans/19.6.md): the package editor with one main action. Pure: the defaults the page applies by
// calling the existing endpoints (occupancy by room type, one stock per distance and per room type, a draft named by its
// date), what the sticky bar offers, which prices are not published yet, and the two in-place creations (an extra with
// its price, a hotel in the race's city) with the step that failed, so a retry carries on instead of starting again.
// Nothing here adds, multiplies or rounds an amount: prices stay the text a person typed or the API's cents as text.
import { BUSINESS_TIME_ZONE } from './business-time';
import { enAU } from './catalogue-panel';
import { t } from './i18n-admin';
import { saveItemPrices, type Answer, type Caller, type SaveOutcome } from './package-setup';
import { cellsDiffer, extraCell, parseMoney, participationCell, roomCell, type Cells } from './pricing-panel';

// ---- Defaults ----

/** How many people a room of each type sleeps, unless the owner changes it (B-flows table c). */
export const OCCUPANCY_BY_ROOM_TYPE: Readonly<Record<string, { min: number; max: number }>> = {
  single: { min: 1, max: 1 },
  twin: { min: 1, max: 2 },
  double: { min: 1, max: 2 },
  triple: { min: 1, max: 3 },
  quad: { min: 1, max: 4 },
  other: { min: 1, max: 2 },
};
export const occupancyFor = (roomType: string): { min: number; max: number } => OCCUPANCY_BY_ROOM_TYPE[roomType] ?? { min: 1, max: 2 };

/** The stock a new room uses by default: one per room type and hotel ("Double rooms - Old Camp"). */
export const roomTypePoolLabel = (hotelName: string, roomType: string): string =>
  t('admin.catalogue.pools.roomTypeStockName', { type: t(`admin.catalogue.roomTypePlural.${roomType}`), hotel: hotelName });

const DAY = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: BUSINESS_TIME_ZONE });
/** The name of a draft the package page starts: "Changes of 19 Dec 2026", the day in the business time zone. */
export const draftLabelFor = (now: Date): string => t('admin.catalogue.packages.editor.draftLabel', { date: DAY.format(now) });

// ---- Unpublished price changes ----

export interface PriceChange {
  cell: string;
  /** The cell texts as the API gave them (dollars with two decimals), '' when there was or is no price. */
  was: string;
  now: string;
}

const isNight = (cell: string) => /^room\|.+\|\d\|night$/.test(cell);

/**
 * The prices that publishing the draft would change: every cell where the fresh draft (`chooseDraft` kind `draft`) differs
 * from the prices in force. A stale draft does not count (the next save starts a new one). On a package without extra
 * nights the hidden night price of a room (always 0.00) is left out, so one room price is one change.
 */
export function unpublishedChanges(draft: Cells | null, live: Cells | null, args: { fresh: boolean; offersExtraNights: boolean }): PriceChange[] {
  if (!draft || !args.fresh) return [];
  const before = live ?? {};
  const cells = [...new Set([...Object.keys(draft), ...Object.keys(before)])].filter((c) => args.offersExtraNights || !isNight(c)).sort();
  return cells.filter((c) => cellsDiffer({ c: draft[c] ?? '' }, { c: before[c] ?? '' })).map((c) => ({ cell: c, was: before[c] ?? '', now: draft[c] ?? '' }));
}

/** What the person sees for a cell: "Old Camp: Twin room, 2 people", "Race entry: Marathon", an extra's name. */
export interface PricedPackage {
  hotels: ReadonlyArray<{ hotel: { name: string }; rooms: ReadonlyArray<{ id: string; name: unknown; minOccupancy: number; maxOccupancy: number }> }>;
  entryOptions: ReadonlyArray<{ raceDistance: { id: string; name: unknown } }>;
  extras: ReadonlyArray<{ id: string; name: unknown }>;
}
export function cellLabels(pkg: PricedPackage): Record<string, string> {
  const out: Record<string, string> = {};
  const L = 'admin.catalogue.packages.editor.cells';
  for (const h of pkg.hotels) {
    for (const r of h.rooms) {
      for (let n = r.minOccupancy; n <= r.maxOccupancy; n++) {
        const room = n === 1 ? t(`${L}.roomOne`, { hotel: h.hotel.name, room: enAU(r.name) }) : t(`${L}.room`, { hotel: h.hotel.name, room: enAU(r.name), count: n });
        out[roomCell(r.id, n, 'price')] = room;
        out[roomCell(r.id, n, 'night')] = t(`${L}.night`, { room });
      }
    }
  }
  for (const e of pkg.entryOptions) out[participationCell('runner_with_entry', e.raceDistance.id)] = t(`${L}.entry`, { distance: enAU(e.raceDistance.name) });
  out[participationCell('runner_own_entry', null)] = t('admin.catalogue.participation.runner_own_entry');
  out[participationCell('supporter', null)] = t('admin.catalogue.participation.supporter');
  for (const x of pkg.extras) out[extraCell(x.id)] = enAU(x.name);
  return out;
}

// ---- The sticky bar ----

export interface BarInput {
  saleStatus: string;
  /** The API's readiness: the package can move to open now. */
  canOpenNow: boolean;
  /** How many things the API says are missing before opening. */
  missingCount: number;
  /** The session may change prices (and the price reads worked). */
  canEditPrices: boolean;
  /** Price cells typed on the page and not saved yet. */
  typed: number;
  /** Saved in the fresh draft and not published (`unpublishedChanges`). */
  unpublished: number;
}
/** `none`: on sale and the session may not change prices, so there is nothing for it to publish (no button). */
export type BarPrimary = 'publish' | 'open' | 'publishIdle' | 'none';
export interface BarState {
  /** Message key under admin.catalogue.packages.editor.bar, with its values. */
  message: string;
  values?: Record<string, number>;
  primary: BarPrimary;
  /** Shown beside the main action. */
  secondary: Array<'discard' | 'open'>;
}

/**
 * One main action, always visible: "Publish changes" while there are price changes (typed or saved in the draft),
 * otherwise "Open for booking" until the package is open, otherwise "Publish changes" held back with its reason. Opening
 * stays reachable beside a pending publish, so it is never hidden. Without the right to change prices there is no
 * "Publish changes" at all (review 19.6, round 1): an open package then shows only its state.
 */
export function barState(i: BarInput): BarState {
  const changes = i.canEditPrices && (i.typed > 0 || i.unpublished > 0);
  if (changes) {
    const one = i.unpublished === 1 ? 'One' : '';
    const message = i.typed > 0 ? (i.unpublished > 0 ? `typedAndUnpublished${one}` : 'typed') : `unpublished${one}`;
    return { message, values: { count: i.unpublished, typed: i.typed }, primary: 'publish', secondary: i.saleStatus === 'open' ? ['discard'] : ['discard', 'open'] };
  }
  if (i.saleStatus !== 'open') return i.canOpenNow ? { message: 'ready', primary: 'open', secondary: [] } : { message: i.missingCount === 1 ? 'notReadyOne' : 'notReady', values: { count: i.missingCount }, primary: 'open', secondary: [] };
  return i.canEditPrices ? { message: 'upToDate', primary: 'publishIdle', secondary: [] } : { message: 'onSale', primary: 'none', secondary: [] };
}

// ---- New extra with its price, in place ----

/** Case, spacing and accents of a name do not matter when looking for one that already exists. */
export const sameName = (a: string, b: string): boolean => {
  const n = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
};

export interface ExtraDraft {
  name: string;
  kind: string;
  price: string;
}
/** What is wrong with the row before anything is sent (a message key under admin.catalogue.packages.editor.newExtra). */
export function newExtraProblem(v: ExtraDraft, canPrice: boolean): 'nameNeeded' | 'priceNeeded' | 'priceInvalid' | null {
  if (v.name.trim() === '') return 'nameNeeded';
  if (!canPrice) return null;
  if (v.price.trim() === '') return 'priceNeeded';
  return parseMoney(v.price).ok ? null : 'priceInvalid';
}

/**
 * How far this attempt got, kept by the page so "Try again" carries on from the step that failed. Only what this attempt
 * made or what the person chose to add is in it: after a reload it is empty, and an extra of that name then shows as
 * "already exists" (review 19.6, round 1), never adopted silently.
 */
export interface ExtraProgress {
  raceExtraId?: string;
  offerId?: string;
  /** Whether the entry was made by this attempt or is an existing one the person chose to add. */
  source?: 'created' | 'existing';
}
export type ExtraStep = 'create' | 'offer' | 'price';
/** An active extra of the race with the name typed: what it is and on what terms it is sold. */
export interface ExistingExtra {
  id: string;
  name: string;
  kind: string;
  pricingUnit: string;
  availableTo: string;
  /** This package already offers it: its price is changed in the grid, never from the row. */
  offeredHere: boolean;
}
export type AddExtraOutcome =
  | { ok: true; progress: ExtraProgress; priced: boolean; source: 'created' | 'existing' }
  | { ok: false; step: ExtraStep; progress: ExtraProgress; result?: Answer; save?: SaveOutcome; existing?: ExistingExtra; gone?: boolean };

interface CatalogueRow {
  id: string;
  kind: string;
  name: unknown;
  pricingUnit: string;
  availableTo: string;
  archived: boolean;
}
interface PackageRow {
  extras: Array<{ id: string; raceExtraId: string }>;
  hotels: Array<{ id: string; hotel: { id: string } }>;
}
const ok = (status: number) => status >= 200 && status < 300;

/**
 * Creates an extra in the race's catalogue (charged per person, for everyone), offers it in the package and saves its
 * price into the package's draft: `POST races/:id/extras`, then `POST packages/:id/extras`, then the 16.3 save.
 *
 * An active extra of the race with the same name is never adopted on its own (review 19.6, round 1): the attempt stops
 * and says what exists (`existing`: its kind, how it is charged and for whom, and whether this package offers it). Only
 * when the person chooses it (`useExisting`, its id) is it offered here, and its price is then for its own terms. A retry
 * carries on with `progress`, which holds only what this attempt made or chose, so it never makes a second extra.
 */
export async function addExtraWithPrice(call: Caller, args: {
  raceId: string;
  packageId: string;
  extra: ExtraDraft;
  canPrice: boolean;
  progress: ExtraProgress;
  droppedShown: number;
  draftLabel: string;
  /** The id of an existing extra the person chose to add, after being shown it. */
  useExisting?: string;
}): Promise<AddExtraOutcome> {
  const progress: ExtraProgress = { ...args.progress };
  const name = args.extra.name.trim();
  if (!progress.raceExtraId) {
    const listed = await call<CatalogueRow[]>(`/admin/catalogue/races/${args.raceId}/extras`);
    if (listed.status !== 200) return { ok: false, step: 'create', progress, result: listed };
    const rows = listed.body as unknown as CatalogueRow[];
    const same = args.useExisting ? rows.find((e) => e.id === args.useExisting && !e.archived) : rows.find((e) => !e.archived && sameName(enAU(e.name), name));
    if (args.useExisting && !same) return { ok: false, step: 'create', progress, gone: true };
    if (same) {
      const pkg = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
      if (pkg.status !== 200) return { ok: false, step: 'create', progress, result: pkg };
      const offeredHere = (pkg.body as unknown as PackageRow).extras.some((x) => x.raceExtraId === same.id);
      const existing: ExistingExtra = { id: same.id, name: enAU(same.name), kind: same.kind, pricingUnit: same.pricingUnit, availableTo: same.availableTo, offeredHere };
      if (offeredHere || args.useExisting !== same.id) return { ok: false, step: 'create', progress, existing };
      progress.raceExtraId = same.id;
      progress.source = 'existing';
    } else {
      const created = await call<{ id: string }>(`/admin/catalogue/races/${args.raceId}/extras`, { method: 'POST', body: { kind: args.extra.kind, name: { 'en-AU': name }, pricingUnit: 'per_person', availableTo: 'all' } });
      if (!ok(created.status)) return { ok: false, step: 'create', progress, result: created };
      progress.raceExtraId = (created.body as { id: string }).id;
      progress.source = 'created';
    }
  }
  const source = progress.source ?? 'created';
  if (!progress.offerId) {
    const read = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
    if (read.status !== 200) return { ok: false, step: 'offer', progress, result: read };
    let offer = (read.body as unknown as PackageRow).extras.find((x) => x.raceExtraId === progress.raceExtraId);
    if (!offer) {
      const offered = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}/extras`, { method: 'POST', body: { raceExtraId: progress.raceExtraId } });
      if (ok(offered.status)) offer = (offered.body as unknown as PackageRow).extras.find((x) => x.raceExtraId === progress.raceExtraId);
      else if (offered.status === 409 && offered.body?.code === 'extra_already_offered') {
        const again = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
        if (again.status === 200) offer = (again.body as unknown as PackageRow).extras.find((x) => x.raceExtraId === progress.raceExtraId);
      } else return { ok: false, step: 'offer', progress, result: offered };
    }
    if (!offer) return { ok: false, step: 'offer', progress };
    progress.offerId = offer.id;
  }
  if (!args.canPrice || args.extra.price.trim() === '') return { ok: true, progress, priced: false, source };
  const cell = extraCell(progress.offerId);
  const save = await saveItemPrices(call, { packageId: args.packageId, changes: { [cell]: args.extra.price }, base: { [cell]: '' }, droppedShown: args.droppedShown, draftLabel: args.draftLabel });
  if (!save.ok) return { ok: false, step: 'price', progress, save };
  return { ok: true, progress, priced: true, source };
}

// ---- New hotel in the race's city, in place ----

export interface HotelDraft {
  name: string;
  address: string;
  starRating: number | null;
}
export interface HotelProgress {
  hotelId?: string;
  source?: 'created' | 'existing';
}
/** A hotel already set up in the race's city with the name typed. */
export interface ExistingHotel {
  id: string;
  name: string;
  city: string;
  address?: string;
}
export type AddHotelOutcome =
  | { ok: true; progress: HotelProgress; source: 'created' | 'existing' }
  | { ok: false; step: 'create' | 'link'; progress: HotelProgress; result?: Answer; existing?: ExistingHotel };

export function newHotelProblem(v: HotelDraft): 'nameNeeded' | 'addressNeeded' | null {
  if (v.name.trim() === '') return 'nameNeeded';
  return v.address.trim() === '' ? 'addressNeeded' : null;
}

/**
 * Creates a hotel in the race's city and country (`POST /admin/catalogue/hotels`) and adds it to the package
 * (`POST packages/:id/hotels`). A hotel of the same name already in that city and country is never adopted on its own
 * (review 19.6, round 1): the attempt stops with `existing`, and only `useExisting` (its id, chosen by the person) adds it,
 * without changing its details. A retry uses `progress` (what this attempt made or chose); a package that already has the
 * hotel counts as done. So "Try again" never makes a second hotel.
 */
export async function addHotelInCity(call: Caller, args: {
  packageId: string;
  hotel: HotelDraft;
  race: { city: string; countryCode: string };
  hotels: ReadonlyArray<{ id: string; name: string; city: string; countryCode?: string; address?: string }>;
  progress: HotelProgress;
  useExisting?: string;
}): Promise<AddHotelOutcome> {
  const progress: HotelProgress = { ...args.progress };
  const name = args.hotel.name.trim();
  if (!progress.hotelId) {
    const inCity = (h: (typeof args.hotels)[number]) => sameName(h.city, args.race.city) && (h.countryCode ?? '').toUpperCase() === args.race.countryCode.toUpperCase();
    const same = args.hotels.find((h) => inCity(h) && (args.useExisting ? h.id === args.useExisting : sameName(h.name, name)));
    if (same && args.useExisting === same.id) {
      progress.hotelId = same.id;
      progress.source = 'existing';
    } else if (same) {
      return { ok: false, step: 'create', progress, existing: { id: same.id, name: same.name, city: same.city, address: same.address } };
    } else {
      const created = await call<{ id: string }>('/admin/catalogue/hotels', { method: 'POST', body: { name, address: args.hotel.address.trim(), city: args.race.city, countryCode: args.race.countryCode, starRating: args.hotel.starRating } });
      if (!ok(created.status)) return { ok: false, step: 'create', progress, result: created };
      progress.hotelId = (created.body as { id: string }).id;
      progress.source = 'created';
    }
  }
  const source = progress.source ?? 'created';
  const read = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
  if (read.status !== 200) return { ok: false, step: 'link', progress, result: read };
  if ((read.body as unknown as PackageRow).hotels.some((h) => h.hotel.id === progress.hotelId)) return { ok: true, progress, source };
  const linked = await call(`/admin/catalogue/packages/${args.packageId}/hotels`, { method: 'POST', body: { hotelId: progress.hotelId } });
  if (ok(linked.status) || (linked.status === 409 && linked.body?.code === 'hotel_already_linked')) return { ok: true, progress, source };
  return { ok: false, step: 'link', progress, result: linked };
}
