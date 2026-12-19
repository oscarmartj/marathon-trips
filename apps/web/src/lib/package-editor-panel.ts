// Task 19.6 (plan docs/plans/19.6.md): the package editor with one main action. Pure: the defaults the page applies by
// calling the existing endpoints (occupancy by room type, one stock per distance and per room type, a draft named by its
// date), what the sticky bar offers, which prices are not published yet, and the two in-place creations (an extra with
// its price, a hotel in the race's city) with the step that failed, so a retry carries on instead of starting again.
// Nothing here adds, multiplies or rounds an amount: prices stay the text a person typed or the API's cents as text.
import { BUSINESS_TIME_ZONE } from './business-time';
import { enAU } from './catalogue-panel';
import { t } from './i18n-admin';
import { chooseDraft, priceFormSubmission, saveItemPrices, type Answer, type Caller, type PriceForm, type SaveOutcome } from './package-setup';
import { cellsDiffer, extraCell, missingCell, parseMoney, participationCell, roomCell, type Cells, type MissingJson, type VersionList } from './pricing-panel';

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
  /**
   * Task 19.fix-9: prices the grid shows that nobody typed and that are not saved yet (the supporter's free price), and
   * their names. The next save writes them, so the bar says so by name.
   */
  shown?: number;
  shownNames?: string;
}
/** `none`: on sale and the session may not change prices, so there is nothing for it to publish (no button). */
export type BarPrimary = 'publish' | 'open' | 'publishIdle' | 'none';
export interface BarState {
  /** Message key under admin.catalogue.packages.editor.bar, with its values. */
  message: string;
  values?: Record<string, number | string>;
  /** A second sentence (key under the same bar keys), with its values: prices shown and not saved yet. */
  notice?: { key: string; values: Record<string, number | string> };
  primary: BarPrimary;
  /** Shown beside the main action. */
  secondary: Array<'discard' | 'open'>;
}

/**
 * One main action, always visible: "Publish changes" while there are price changes (typed, shown and not saved, or saved
 * in the draft), otherwise "Open for booking" until the package is open, otherwise "Publish changes" held back with its
 * reason. Opening stays reachable beside a pending publish, so it is never hidden. Without the right to change prices
 * there is no "Publish changes" at all (review 19.6, round 1): an open package then shows only its state.
 *
 * Task 19.fix-9: a price the grid shows without anyone typing it (the supporter's free price) is named until it is saved,
 * and makes "Publish changes" the main action (which saves it first, then lists it). "Discard" is offered only when there
 * is something typed or saved to discard: discarding a shown price would only show it again.
 */
export function barState(i: BarInput): BarState {
  const shown = i.shown ?? 0;
  const shownNotice = shown > 0 ? { key: shown === 1 ? 'shownOne' : 'shown', values: { count: shown, names: i.shownNames ?? '' } } : undefined;
  const discardable = i.typed > 0 || i.unpublished > 0;
  // Review 19.fix-9 (code, round 3): a shown price alone does not change the usual state or main action; it is named as
  // a second sentence. It is saved by the grid's own save, or by "Publish changes" once there is something to publish.
  const notice = i.canEditPrices && shownNotice ? { notice: shownNotice } : {};
  if (i.canEditPrices && discardable) {
    const secondary: Array<'discard' | 'open'> = ['discard', ...(i.saleStatus === 'open' ? [] : (['open'] as const))];
    const one = i.unpublished === 1 ? 'One' : '';
    const message = i.typed > 0 ? (i.unpublished > 0 ? `typedAndUnpublished${one}` : 'typed') : `unpublished${one}`;
    return { message, values: { count: i.unpublished, typed: i.typed }, ...notice, primary: 'publish', secondary };
  }
  if (i.saleStatus !== 'open') return i.canOpenNow ? { message: 'ready', ...notice, primary: 'open', secondary: [] } : { message: i.missingCount === 1 ? 'notReadyOne' : 'notReady', values: { count: i.missingCount }, ...notice, primary: 'open', secondary: [] };
  return i.canEditPrices ? { message: 'upToDate', ...notice, primary: 'publishIdle', secondary: [] } : { message: 'onSale', primary: 'none', secondary: [] };
}

// ---- The supporter's free price: what the grid shows is what a save writes (task 19.fix-9) ----

export const SUPPORTER_CELL = participationCell('supporter', null);

/** What the page has read of the prices, as far as the suggestion depends on it. */
export interface SuggestionView {
  /** `prices.canEdit`: the session may change prices and the version list was read. */
  canEdit: boolean;
  /** `chooseDraft`'s answer: the page writes into a fresh draft, or a save will start one from the prices in force. */
  choice: 'draft' | 'stale' | 'none';
  /** The fresh draft's detail was read (only meaningful with `choice: 'draft'`). */
  draftRead: boolean;
  /** The version in force, from the list, and whether its detail was read. */
  currentId: string | null;
  currentRead: boolean;
  /** The newest version published, in force or scheduled to start later (the list's `lastId`). */
  lastId?: string | null;
}

/**
 * True when the page's view of the saved prices is complete enough to suggest a price in an empty cell: the person may
 * change prices, and the prices the grid starts from were read (the fresh draft, or else the version in force, which a
 * new draft copies). A failed read must never make an empty cell look like "no price yet" (review 19.fix-9, rounds 1–2).
 */
export function suggestionAllowed(v: SuggestionView): boolean {
  if (!v.canEdit) return false;
  // Review 19.fix-9 (code, round 2): whatever the draft, the prices customers see now must have been read; otherwise a
  // supporter price in force could look like "no price" and be lowered to 0.
  if (v.currentId !== null && !v.currentRead) return false;
  // Review 19.fix-9 (code, round 3): a version scheduled to start later may price the supporter; this page does not read
  // it, so it never offers a free price over it.
  if (scheduledAhead(v)) return false;
  if (v.choice === 'draft') return v.draftRead;
  return true;
}

/** True when a version is published to start later than the one in force (or with none in force yet). */
export const scheduledAhead = (v: Pick<SuggestionView, 'currentId' | 'lastId'>): boolean => (v.lastId ?? null) !== null && v.lastId !== v.currentId;

/** True when the prices the grid starts from hold no room or traveller price yet (extras may be priced): the first entry. */
export const firstPriceEntry = (saved: Cells): boolean => !Object.entries(saved).some(([c, v]) => (c.startsWith('room|') || c.startsWith('part|')) && (v ?? '').trim() !== '');

/**
 * The cells that show a suggestion, saved with the next save as shown: only the supporter's price, and only at the first
 * entry of prices (the draft, or the prices it starts from, holds no room or traveller price; extras may be priced), when
 * the supporter has no price in force and the page read what is in force (`allowed`). Everywhere else a missing supporter
 * price is shown empty, named as missing, with a real "Use A$0.00" button. Nothing is stored: the rule reads the API's
 * prices only (review 19.fix-9 of the code, rounds 1 and 2). Known limit: if the owner deletes every room and traveller
 * price of a draft with nothing in force, that is a first entry again and the free price shows again, visible and named.
 */
export function suggestedCells(cells: readonly string[], saved: Cells, allowed: boolean, inForce: Cells | null = null): ReadonlySet<string> {
  if (!allowed || !firstPriceEntry(saved)) return new Set();
  return new Set(cells.filter((c) => c === SUPPORTER_CELL && (saved[c] ?? '') === '' && (inForce?.[c] ?? '') === ''));
}

/** What each cell of the grid shows before anything is typed: the saved price, or the suggestion (free: 0.00). */
export function startCells(cells: readonly string[], saved: Cells, suggested: ReadonlySet<string>): Cells {
  return Object.fromEntries(cells.map((c) => [c, suggested.has(c) ? '0.00' : saved[c] ?? '']));
}

/**
 * What a save of the grid sends: every edited cell, and every suggested cell the person has not typed into, exactly as
 * the grid shows it, with the saved prices the person saw as the comparison base (`saveItemPrices` writes nothing when
 * they changed elsewhere).
 */
export function gridPending(form: PriceForm, suggested: ReadonlySet<string>): { changes: Cells; base: Cells } {
  return priceFormSubmission(form, suggested);
}

/** The suggested cells shown and not saved: nobody typed into them, and the next save writes them. */
export function shownNotSaved(form: PriceForm, suggested: ReadonlySet<string>): string[] {
  return Object.keys(form.values).filter((c) => suggested.has(c) && !form.touched.has(c));
}

export interface NamedPrice {
  cell: string;
  label: string;
  /** The grid holds a price for it that is not saved yet (it shows; the next save writes it). */
  pending?: boolean;
}

/**
 * The prices the API says are missing (`missing` of the fresh draft, or of the prices in force), as the grid names them,
 * in the grid's order (anything the grid does not show last). Nothing is worked out: the API's report is translated.
 */
export function missingPrices(missing: readonly MissingJson[], labels: Readonly<Record<string, string>>, order: readonly string[]): NamedPrice[] {
  const at = (cell: string) => (order.includes(cell) ? order.indexOf(cell) : order.length);
  const cells = [...new Set(missing.map(missingCell))].sort((a, b) => at(a) - at(b));
  return cells.map((cell) => ({ cell, label: labels[cell] ?? t('admin.catalogue.packages.editor.bar.gone') }));
}

/** The id of a price's input in the grid (`#grid-…` addresses, focus from the dialogs and the go-live list). */
export const priceCellId = (cell: string): string => `grid-${cell.replace(/[^a-zA-Z0-9-]/g, '_')}`;
/** The address-bar fragment the package page reads to put focus on the first price that is missing. */
export const MISSING_PRICE_FRAGMENT = 'grid-missing';

/** The names of a list, for one sentence. Labels may hold commas ("Old Camp: Twin room, 2 people"), so a semicolon. */
export const namesOf = (prices: readonly NamedPrice[]): string => prices.map(nameOf).join('; ');

/** A price's name as every list says it: with "(not saved yet)" when the grid holds a price for it waiting to be saved. */
export const nameOf = (p: NamedPrice): string => (p.pending ? t('admin.catalogue.packages.editor.grid.pendingName', { name: p.label }) : p.label);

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

// ---- The missing prices of a package, for a page that does not hold its prices (task 19.fix-9, edition page) ----

/**
 * The API's report of the prices a package still lacks, read the way the package page reads it: the version list, then the
 * fresh draft (`chooseDraft`) or else the version in force, and the package itself (to name the prices). Null when any
 * read fails, or when there is no version at all: the caller then keeps its general wording. `forbidden` when the session
 * may not read prices (the caller stops reading for every other package). Only GETs.
 */
export async function readMissingReport(call: Caller, packageId: string): Promise<{ missing: MissingJson[]; pkg: Record<string, unknown> } | 'forbidden' | null> {
  const list = await call<VersionList>(`/admin/pricing/packages/${packageId}/price-versions`);
  if (list.status === 403) return 'forbidden';
  if (list.status !== 200) return null;
  const choice = chooseDraft(list.body);
  const versionId = choice.kind === 'draft' ? choice.draft.id : list.body.currentId;
  if (!versionId) return null;
  const [detail, pkg] = await Promise.all([
    call<{ missing: MissingJson[] }>(`/admin/pricing/price-versions/${versionId}`),
    call<Record<string, unknown>>(`/admin/catalogue/packages/${packageId}`),
  ]);
  if (detail.status !== 200 || pkg.status !== 200 || !Array.isArray(detail.body.missing)) return null;
  return { missing: detail.body.missing, pkg: pkg.body };
}

/**
 * The missing-price reports of several packages, at most `limit` read at a time. A refusal (403) stops every read not yet
 * started, at once (review 19.fix-9 of the code, round 3), and `stop` (the reader of the page left, or a later read took
 * over) stops them too. `stopped.forbidden` stays true for the caller, so the page reads nothing more afterwards.
 */
export async function readMissingReports(call: Caller, ids: readonly string[], limit: number, stopped: { forbidden: boolean }, stop: () => boolean) {
  return mapBounded(ids, limit, async (id) => {
    if (stopped.forbidden || stop()) return null;
    const r = await readMissingReport(call, id);
    if (r === 'forbidden') stopped.forbidden = true;
    return r === 'forbidden' ? null : r;
  });
}

/** Runs `work` on every item, at most `limit` at a time, keeping the order; a thrown error becomes null. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<Array<R | null>> {
  const out: Array<R | null> = new Array(items.length).fill(null);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await work(items[i]!);
      } catch {
        out[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}
