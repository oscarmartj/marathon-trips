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
export type BarPrimary = 'publish' | 'open' | 'publishIdle';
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
 * stays reachable beside a pending publish, so it is never hidden.
 */
export function barState(i: BarInput): BarState {
  const changes = i.canEditPrices && (i.typed > 0 || i.unpublished > 0);
  if (changes) {
    const one = i.unpublished === 1 ? 'One' : '';
    const message = i.typed > 0 ? (i.unpublished > 0 ? `typedAndUnpublished${one}` : 'typed') : `unpublished${one}`;
    return { message, values: { count: i.unpublished, typed: i.typed }, primary: 'publish', secondary: i.saleStatus === 'open' ? ['discard'] : ['discard', 'open'] };
  }
  if (i.saleStatus !== 'open') return i.canOpenNow ? { message: 'ready', primary: 'open', secondary: [] } : { message: i.missingCount === 1 ? 'notReadyOne' : 'notReady', values: { count: i.missingCount }, primary: 'open', secondary: [] };
  return { message: i.canEditPrices ? 'upToDate' : 'onSale', primary: 'publishIdle', secondary: [] };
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

/** How far a previous attempt got, kept by the page so "Try again" carries on from the step that failed. */
export interface ExtraProgress {
  raceExtraId?: string;
  offerId?: string;
}
export type ExtraStep = 'create' | 'offer' | 'price';
export type AddExtraOutcome =
  | { ok: true; progress: ExtraProgress; priced: boolean }
  | { ok: false; step: ExtraStep; progress: ExtraProgress; result?: Answer; save?: SaveOutcome; already?: boolean };

interface CatalogueRow {
  id: string;
  kind: string;
  name: unknown;
  archived: boolean;
}
interface PackageRow {
  extras: Array<{ id: string; raceExtraId: string }>;
  hotels: Array<{ id: string; hotel: { id: string } }>;
}
const ok = (status: number) => status >= 200 && status < 300;

/**
 * Creates an extra in the race's catalogue, offers it in the package and saves its price into the package's draft (the
 * draft the price grid uses, made from the prices in force when there is none): `POST races/:id/extras`, then
 * `POST packages/:id/extras`, then the 16.3 save. Each step first looks for what an earlier attempt already made (the
 * entry, by `progress` or by the same name and kind; the offer, by reading the package), so a retry never makes a second
 * extra. On a first attempt an entry of that name that the package already offers is refused (`already`): its price is
 * changed in the grid, never overwritten from here.
 */
export async function addExtraWithPrice(call: Caller, args: {
  raceId: string;
  packageId: string;
  extra: ExtraDraft;
  canPrice: boolean;
  progress: ExtraProgress;
  droppedShown: number;
  draftLabel: string;
}): Promise<AddExtraOutcome> {
  const progress: ExtraProgress = { ...args.progress };
  const name = args.extra.name.trim();
  if (!progress.raceExtraId) {
    const listed = await call<CatalogueRow[]>(`/admin/catalogue/races/${args.raceId}/extras`);
    if (listed.status !== 200) return { ok: false, step: 'create', progress, result: listed };
    const same = (listed.body as unknown as CatalogueRow[]).find((e) => !e.archived && e.kind === args.extra.kind && sameName(enAU(e.name), name));
    if (same) {
      const pkg = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
      if (pkg.status !== 200) return { ok: false, step: 'create', progress, result: pkg };
      if ((pkg.body as unknown as PackageRow).extras.some((x) => x.raceExtraId === same.id)) return { ok: false, step: 'create', progress, already: true };
      progress.raceExtraId = same.id;
    } else {
      const created = await call<{ id: string }>(`/admin/catalogue/races/${args.raceId}/extras`, { method: 'POST', body: { kind: args.extra.kind, name: { 'en-AU': name }, pricingUnit: 'per_person', availableTo: 'all' } });
      if (!ok(created.status)) return { ok: false, step: 'create', progress, result: created };
      progress.raceExtraId = (created.body as { id: string }).id;
    }
  }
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
  if (!args.canPrice || args.extra.price.trim() === '') return { ok: true, progress, priced: false };
  const cell = extraCell(progress.offerId);
  const save = await saveItemPrices(call, { packageId: args.packageId, changes: { [cell]: args.extra.price }, base: { [cell]: '' }, droppedShown: args.droppedShown, draftLabel: args.draftLabel });
  if (!save.ok) return { ok: false, step: 'price', progress, save };
  return { ok: true, progress, priced: true };
}

// ---- New hotel in the race's city, in place ----

export interface HotelDraft {
  name: string;
  address: string;
  starRating: number | null;
}
export interface HotelProgress {
  hotelId?: string;
}
export type AddHotelOutcome = { ok: true; progress: HotelProgress } | { ok: false; step: 'create' | 'link'; progress: HotelProgress; result?: Answer };

export function newHotelProblem(v: HotelDraft): 'nameNeeded' | 'addressNeeded' | null {
  if (v.name.trim() === '') return 'nameNeeded';
  return v.address.trim() === '' ? 'addressNeeded' : null;
}

/**
 * Creates a hotel in the race's city and country (`POST /admin/catalogue/hotels`) and adds it to the package
 * (`POST packages/:id/hotels`). A hotel of the same name in that city and country, or the one an earlier attempt made, is
 * used instead of a new one; a package that already has it counts as done. So "Try again" never makes a second hotel.
 */
export async function addHotelInCity(call: Caller, args: {
  packageId: string;
  hotel: HotelDraft;
  race: { city: string; countryCode: string };
  hotels: ReadonlyArray<{ id: string; name: string; city: string; countryCode?: string }>;
  progress: HotelProgress;
}): Promise<AddHotelOutcome> {
  const progress: HotelProgress = { ...args.progress };
  const name = args.hotel.name.trim();
  if (!progress.hotelId) {
    const same = args.hotels.find((h) => sameName(h.name, name) && sameName(h.city, args.race.city) && (h.countryCode ?? '').toUpperCase() === args.race.countryCode.toUpperCase());
    if (same) progress.hotelId = same.id;
    else {
      const created = await call<{ id: string }>('/admin/catalogue/hotels', { method: 'POST', body: { name, address: args.hotel.address.trim(), city: args.race.city, countryCode: args.race.countryCode, starRating: args.hotel.starRating } });
      if (!ok(created.status)) return { ok: false, step: 'create', progress, result: created };
      progress.hotelId = (created.body as { id: string }).id;
    }
  }
  const read = await call<PackageRow>(`/admin/catalogue/packages/${args.packageId}`);
  if (read.status !== 200) return { ok: false, step: 'link', progress, result: read };
  if ((read.body as unknown as PackageRow).hotels.some((h) => h.hotel.id === progress.hotelId)) return { ok: true, progress };
  const linked = await call(`/admin/catalogue/packages/${args.packageId}/hotels`, { method: 'POST', body: { hotelId: progress.hotelId } });
  if (ok(linked.status) || (linked.status === 409 && linked.body?.code === 'hotel_already_linked')) return { ok: true, progress };
  return { ok: false, step: 'link', progress, result: linked };
}
