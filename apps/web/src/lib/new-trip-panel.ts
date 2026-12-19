// Task 19.9 (plan docs/plans/19.9.md): the "New trip" assistant. Pure: the defaults it fills in (dates around race day,
// the balance due date, a distance's name and length, a room's name and occupancy), which step to open when a trip is
// resumed, and what "Go live" still has to do. The defaults are applied in the browser by calling the existing endpoints;
// the API guesses nothing. Nothing here adds, multiplies or rounds an amount: prices stay text or the API's cents.
import type { GoLivePackageView, GoLiveView, PackageSetupStep } from '@mt/shared';
import { BUSINESS_TIME_ZONE } from './business-time';
import { t } from './i18n-admin';
import { occupancyFor } from './package-editor-panel';
import type { Answer, Caller } from './package-setup';

export const WIZARD_STEPS = ['race', 'stay', 'rooms', 'extras', 'prices', 'golive'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const stepNumber = (s: WizardStep): number => WIZARD_STEPS.indexOf(s) + 1;
export function stepFromNumber(n: string | null | undefined): WizardStep | null {
  const i = n && /^[1-6]$/.test(n) ? Number(n) - 1 : -1;
  return i >= 0 ? WIZARD_STEPS[i]! : null;
}

// ---- Calendar dates ----

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(s: string): boolean {
  if (!ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** Moves a calendar date by whole days. UTC midnight on both sides, so no time zone or daylight saving can shift it. */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Today's date in a time zone (by default the business's), as YYYY-MM-DD. */
export function todayIn(now: Date, timeZone: string = BUSINESS_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Nights before race day and after it that a package covers by default (B-flows, section b). */
export const NIGHTS_BEFORE = 2;
export const NIGHTS_AFTER = 1;
/** Days before check-in that the balance is due by default. */
export const BALANCE_DAYS_BEFORE_CHECK_IN = 60;

export interface StayDefaults {
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
  nights: number;
  /** The balance date would have been in the past, so it is today (or check-in, if that is sooner). */
  balanceMovedToToday: boolean;
}

/**
 * The stay around race day: check in 2 nights before, check out the day after, the balance 60 days before check-in. A
 * balance date that would already be past becomes today (the business's day), never later than check-in, so the API's
 * rule "due on or before check-in" always holds. Null when the race date is not a real date.
 */
export function stayDefaults(raceDate: string, today: string): StayDefaults | null {
  if (!isIsoDate(raceDate) || !isIsoDate(today)) return null;
  const checkInDate = addDays(raceDate, -NIGHTS_BEFORE);
  const checkOutDate = addDays(raceDate, NIGHTS_AFTER);
  const wanted = addDays(checkInDate, -BALANCE_DAYS_BEFORE_CHECK_IN);
  const floor = today < checkInDate ? today : checkInDate;
  const balanceDueDate = wanted < floor ? floor : wanted;
  return { checkInDate, checkOutDate, balanceDueDate, nights: NIGHTS_BEFORE + NIGHTS_AFTER, balanceMovedToToday: balanceDueDate !== wanted };
}

/** Whole nights between two calendar dates. */
export function nightsOf(checkIn: string, checkOut: string): number | null {
  if (!isIsoDate(checkIn) || !isIsoDate(checkOut)) return null;
  return Math.round((Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / 86_400_000);
}

/** "Race weekend, 3 nights". */
export function defaultPackageName(nights: number): string {
  return nights === 1 ? t('admin.newTrip.stay.defaultNameOne') : t('admin.newTrip.stay.defaultName', { count: nights });
}

/** What is wrong with the stay before anything is sent (message keys under admin.newTrip.errors), in field order. */
export function stayProblems(v: { name: string; checkInDate: string; checkOutDate: string; balanceDueDate: string; types: readonly string[] }): Array<{ field: string; key: string }> {
  const out: Array<{ field: string; key: string }> = [];
  if (v.name.trim() === '') out.push({ field: 'name', key: 'packageName' });
  if (!isIsoDate(v.checkInDate)) out.push({ field: 'checkInDate', key: 'checkIn' });
  if (!isIsoDate(v.checkOutDate)) out.push({ field: 'checkOutDate', key: 'checkOut' });
  else if (isIsoDate(v.checkInDate) && v.checkOutDate <= v.checkInDate) out.push({ field: 'checkOutDate', key: 'checkOutBeforeCheckIn' });
  if (!isIsoDate(v.balanceDueDate)) out.push({ field: 'balanceDueDate', key: 'balanceDue' });
  else if (isIsoDate(v.checkInDate) && v.balanceDueDate > v.checkInDate) out.push({ field: 'balanceDueDate', key: 'balanceAfterCheckIn' });
  if (v.types.length === 0) out.push({ field: 'types', key: 'whoCanBook' });
  return out;
}

// ---- Race and distance ----

/** The usual length of each kind of distance in metres; null where there is none (the owner types it). */
export const DISTANCE_METRES: Readonly<Record<string, number | null>> = { marathon: 42195, half: 21097, ten_k: 10000, five_k: 5000, ultra: null, other: null };

/** The name and length a distance gets from its kind, unless the owner changes them. */
export function distanceDefaults(kind: string): { name: string; metres: string } {
  const m = DISTANCE_METRES[kind] ?? null;
  return { name: t(`admin.catalogue.distanceKinds.${kind}`), metres: m === null ? '' : String(m) };
}

/** What a distance form fills in when its kind changes: only the fields the owner has not edited by hand. */
export function followKind(kind: string, edited: { name: boolean; metres: boolean }): { name?: string; distanceMetres?: string } {
  const d = distanceDefaults(kind);
  return { ...(edited.name ? {} : { name: d.name }), ...(edited.metres ? {} : { distanceMetres: d.metres }) };
}

/** A length this far (as a share) from the usual one for its kind gets a warning. It never blocks saving. */
export const DISTANCE_WARNING_SHARE = 0.05;

/** The copy key of the warning for a length that departs from the usual one for its kind, or null (no usual length, empty or not a number, close enough). */
export function distanceWarningKey(kind: string, metres: string): string | null {
  const usual = DISTANCE_METRES[kind] ?? null;
  const text = metres.trim();
  if (usual === null || !/^\d+$/.test(text)) return null;
  return Math.abs(Number(text) - usual) > usual * DISTANCE_WARNING_SHARE ? kind : null;
}

export interface RaceDraft {
  name: string;
  countryCode: string;
  city: string;
  timeZone: string;
  raceDate: string;
  summary: string;
  distanceKind: string;
  distanceName: string;
  distanceMetres: string;
}
/** What is wrong with step 1 before anything is sent. `needsDate`/`needsDistance` say which parts this race still lacks. */
export function raceProblems(v: RaceDraft, parts: { newRace: boolean; needsDate: boolean; needsDistance: boolean }): Array<{ field: string; key: string }> {
  const out: Array<{ field: string; key: string }> = [];
  if (parts.newRace) {
    if (v.name.trim() === '') out.push({ field: 'name', key: 'raceName' });
    if (!v.countryCode) out.push({ field: 'country', key: 'country' });
    if (v.city.trim() === '') out.push({ field: 'city', key: 'city' });
    if (!v.timeZone) out.push({ field: 'zone', key: 'timeZone' });
  }
  if (parts.needsDate && (!isIsoDate(v.raceDate) || v.raceDate < '2000-01-01' || v.raceDate > '2200-12-31')) out.push({ field: 'raceDate', key: 'raceDate' });
  if (parts.needsDistance) {
    if (v.distanceName.trim() === '') out.push({ field: 'distanceName', key: 'distanceName' });
    if (!/^\d{1,7}$/.test(v.distanceMetres.trim()) || Number(v.distanceMetres) < 1 || Number(v.distanceMetres) > 1_000_000) out.push({ field: 'distanceMetres', key: 'distanceMetres' });
  }
  if (parts.newRace && v.summary.trim() === '') out.push({ field: 'summary', key: 'summary' });
  return out;
}

/** Case, spacing and accents of a name do not matter when looking for one that already exists. */
export const sameName = (a: string, b: string): boolean => {
  const n = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
};

/** The editions a new package can go into: not finished, not called off. Newest year first. */
export function usableEditions<E extends { year: number; status: string }>(editions: readonly E[]): E[] {
  return editions.filter((e) => e.status === 'draft' || e.status === 'announced' || e.status === 'active').sort((a, b) => b.year - a.year);
}

// ---- Rooms ----

/** A room's name and how many people it sleeps, from its type ("Double room", 1 to 2). */
export function roomDefaults(roomType: string): { name: string; min: number; max: number } {
  return { name: t('admin.newTrip.rooms.defaultName', { type: t(`admin.catalogue.roomTypes.${roomType}`) }), ...occupancyFor(roomType) };
}

// ---- Which step to open ----

export interface TripRecords {
  race: { distances: readonly unknown[]; editions: ReadonlyArray<{ status: string; year: number }> } | null;
  editionId: string | null;
  pkg: { id: string } | null;
  /** The package's readiness, from the API. */
  steps: Partial<Record<PackageSetupStep, string>> | null;
  /** The package's draft has price changes not published yet. */
  pricesDraftDiffers?: boolean | null;
}

/**
 * The step to open when a trip is resumed: the first one that is not done, read from the records themselves. Extras are
 * optional, so they are never "the step left"; a trip with everything done opens on "Review and go live".
 */
export function firstOpenStep(r: TripRecords): WizardStep {
  // Without an edition named, step 1 asks which one to sell: one is never picked silently.
  if (!r.race || r.race.distances.length === 0 || !r.editionId) return 'race';
  if (!r.pkg) return 'stay';
  const s = r.steps;
  if (!s || s.details === 'todo') return 'stay';
  if (s.entries === 'todo' || s.hotels === 'todo') return 'rooms';
  if (s.prices === 'todo' || s.deposit === 'todo') return 'prices';
  return 'golive';
}

/** How far the assistant may go: a step needs what the steps before it make. */
export function reachable(step: WizardStep, r: { raceId: string | null; editionId: string | null; packageId: string | null }): boolean {
  if (step === 'race') return true;
  if (step === 'stay') return r.raceId !== null && r.editionId !== null;
  return r.packageId !== null;
}

/** The assistant's address for a record, so a trip can be resumed from anywhere (the 19.5 list links here). */
export const newTripHref = (ids: { package?: string; edition?: string; race?: string }, step?: WizardStep): string => {
  const q = new URLSearchParams();
  if (ids.package) q.set('package', ids.package);
  else if (ids.edition) q.set('edition', ids.edition);
  else if (ids.race) q.set('race', ids.race);
  if (step) q.set('step', String(stepNumber(step)));
  const s = q.toString();
  return `/admin/new-trip${s ? `?${s}` : ''}`;
};

// ---- Go live ----

export type GoLiveStep = 'prices' | 'race' | 'edition' | 'package';
export const GO_LIVE_ORDER: readonly GoLiveStep[] = ['prices', 'race', 'edition', 'package'];

/** The price side of the plan, as the page read it (`pendingChanges`, the fresh draft and the version list). */
export interface PricePlanInput {
  /** The session may read prices (else the go-live read has no price facts either). */
  access: boolean;
  canPublish: boolean;
  /** Price cells the fresh draft changes against the prices in force. */
  changes: number;
  /** Prices the fresh draft still lacks, from the API. */
  missing: number;
  /** Typed in the grid and not saved yet. */
  typed: number;
  /** Task 19.fix-9: shown in the grid without being typed (the supporter's free price) and not saved yet. */
  shown?: number;
  draft: { id: string; version: number } | null;
  replacesVersionId: string | null;
}

/** Codes of the readiness check that publishing prices settles. */
export const PRICE_CODES: ReadonlySet<string> = new Set(['no_current_price_version', 'price_version_incomplete', 'price_terms_changed']);

export type GoLiveBlock =
  | { reason: 'demo' | 'raceArchived' | 'editionClosed' | 'noPackage' | 'pricesTyped' | 'pricesShown' | 'pricesMissing' | 'pricesForbidden' | 'pricesNotRead' }
  | { reason: 'packageMissing'; items: ReadonlyArray<{ code: string; message: string }> };

export interface GoLivePlan {
  steps: GoLiveStep[];
  block: GoLiveBlock | null;
  /** Shown already: nothing is left to do. */
  live: boolean;
}

/**
 * What "Go live" still has to do, in order, from what the API reports now. A step already done is not in the plan, so
 * running the plan again after a refusal carries on from there and repeats nothing. The plan is held back (`block`) when
 * the API's own facts say a step would be refused anyway: the server's readiness gate still decides when it runs.
 */
export function goLivePlan(view: GoLiveView, pkg: GoLivePackageView | null, prices: PricePlanInput): GoLivePlan {
  if (!pkg) return { steps: [], block: { reason: 'noPackage' }, live: false };
  if (view.race.isDemo) return { steps: [], block: { reason: 'demo' }, live: false };
  if (view.race.status === 'archived') return { steps: [], block: { reason: 'raceArchived' }, live: false };
  if (view.edition.status === 'completed' || view.edition.status === 'cancelled') return { steps: [], block: { reason: 'editionClosed' }, live: false };
  const steps: GoLiveStep[] = [];
  if (prices.typed > 0) return { steps: [], block: { reason: 'pricesTyped' }, live: false };
  // A price shown and not saved, that nobody typed (the supporter's free price): said as such (review 19.fix-9, round 2).
  if ((prices.shown ?? 0) > 0) return { steps: [], block: { reason: 'pricesShown' }, live: false };
  // The API says the draft differs from the prices in force but this page counted no change: it has not read them yet.
  if (pkg.pricesDraftDiffers === true && prices.changes === 0) return { steps: [], block: { reason: 'pricesNotRead' }, live: false };
  if (prices.changes > 0) {
    if (!prices.access || !prices.canPublish || !prices.draft) return { steps: [], block: { reason: 'pricesForbidden' }, live: false };
    if (prices.missing > 0) return { steps: [], block: { reason: 'pricesMissing' }, live: false };
    steps.push('prices');
  }
  if (view.race.status === 'draft') steps.push('race');
  if (view.edition.status === 'draft') steps.push('edition');
  if (pkg.steps.publish !== 'done') {
    // Prices about to be published settle their own readiness codes; anything else the API lists still stops opening.
    const left = pkg.missing.filter((m) => !(steps.includes('prices') && PRICE_CODES.has(m.code)));
    if (left.length > 0) return { steps: [], block: { reason: 'packageMissing', items: left }, live: false };
    steps.push('package');
  }
  return { steps, block: null, live: steps.length === 0 && pkg.publiclyVisible };
}

export type StepResult = { step: GoLiveStep | 'refresh'; state: 'done' | 'failed' | 'notTried'; message?: string };

/** The report after a run: each planned step done, the one refused (with the API's message), the rest not tried. */
export function reportOf(plan: readonly GoLiveStep[], done: number, failure: string | null, refreshed: boolean | null): StepResult[] {
  const out: StepResult[] = plan.map((step, i) => (i < done ? { step, state: 'done' } : i === done && failure !== null ? { step, state: 'failed', message: failure } : { step, state: 'notTried' }));
  if (failure === null && refreshed !== null) out.push({ step: 'refresh', state: refreshed ? 'done' : 'failed' });
  return out;
}

// ---- Step 3: entries and a room, each with its stock (review 19.9, round 1) ----

/** The select value that means "make this stock now" (stock-pools.ts `CREATE_POOL`). */
export const MAKE_STOCK = '__create__';
const normalised = (s: string) => s.toLowerCase().replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim();

/** Places as the API accepts them: a whole number from 0 to 100,000. */
export function placesOf(text: string): number | null {
  const s = text.trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n <= 100_000 ? n : null;
}

export interface EntryWant {
  distanceId: string;
  distanceName: string;
  /** A stock id, or `MAKE_STOCK`. */
  choice: string;
  label: string;
  places: string;
}
export interface RoomWant {
  packageHotelId: string;
  name: string;
  roomType: string;
  min: string;
  max: string;
  choice: string;
  label: string;
  places: string;
}
/** What would make the API refuse the room, checked before anything is sent (message keys under admin.newTrip.errors). */
export function roomProblems(r: RoomWant, stockExists: boolean): Array<{ field: string; key: string }> {
  const out: Array<{ field: string; key: string }> = [];
  if (r.name.trim() === '' || r.name.trim().length > 100) out.push({ field: 'name', key: 'roomName' });
  const min = /^\d$/.test(r.min.trim()) ? Number(r.min) : NaN;
  const max = /^\d$/.test(r.max.trim()) ? Number(r.max) : NaN;
  if (!(min >= 1 && min <= 4) || !(max >= 1 && max <= 4)) out.push({ field: 'occupancy', key: 'occupancyRange' });
  else if (min > max) out.push({ field: 'occupancy', key: 'occupancyOrder' });
  if (r.choice === MAKE_STOCK && !stockExists && placesOf(r.places) === null) out.push({ field: 'places', key: 'roomPlaces' });
  return out;
}

/** The stock this attempt made, by label: a retry uses it instead of making another (the API has no unique label). */
export interface StockProgress {
  made: Readonly<Record<string, string>>;
}
interface PoolRow {
  id: string;
  kind: string;
  label: string;
}
interface PackageRead {
  entryOptions: Array<{ raceDistance: { id: string } }>;
  hotels: Array<{ id: string; rooms: Array<{ name: unknown; roomType: string }> }>;
}
export type RoomsOutcome =
  | { ok: true; progress: StockProgress; roomMade: boolean }
  | {
    ok: false;
    progress: StockProgress;
    what: 'read' | 'entry' | 'room';
    name?: string;
    result?: Answer;
    /** The label of stock made by this attempt and not used yet: it is kept and used on the next try. */
    stockKept?: string;
  };
const okStatus = (s: number) => s >= 200 && s < 300;
const textOf = (v: unknown): string => (v && typeof v === 'object' && typeof (v as Record<string, unknown>)['en-AU'] === 'string' ? (v as Record<string, string>)['en-AU']! : '');

/**
 * Saves step 3 from what the server says now, never from what the page read earlier: the package and the edition's
 * stock are read first, so an entry option or a room that exists is not sent again, and stock of that label (or made by
 * an earlier attempt, `progress`) is used instead of making another. When the stock is made but the entry or room is
 * refused, the outcome says so (`stockKept`) and the next attempt uses that stock.
 */
export async function saveEntriesAndRoom(call: Caller, args: { editionId: string; packageId: string; entries: readonly EntryWant[]; room: RoomWant | null; progress: StockProgress }): Promise<RoomsOutcome> {
  const made: Record<string, string> = { ...args.progress.made };
  const progress = () => ({ made: { ...made } });
  const [pkgRead, poolsRead] = await Promise.all([
    call<PackageRead>(`/admin/catalogue/packages/${args.packageId}`),
    call<PoolRow[]>(`/admin/catalogue/editions/${args.editionId}/pools`),
  ]);
  if (pkgRead.status !== 200) return { ok: false, progress: progress(), what: 'read', result: pkgRead };
  if (poolsRead.status !== 200) return { ok: false, progress: progress(), what: 'read', result: poolsRead };
  const pkg = pkgRead.body as unknown as PackageRead;
  const pools = poolsRead.body as unknown as PoolRow[];
  const known = (kind: string, label: string) => {
    const id = made[`${kind}|${normalised(label)}`];
    if (id && pools.some((p) => p.id === id)) return id;
    return pools.find((p) => p.kind === kind && normalised(p.label) === normalised(label))?.id ?? null;
  };
  /** The stock to use: the chosen one, the one of that label, or new stock (remembered in `made`). */
  const stock = async (kind: 'entry' | 'room', choice: string, label: string, places: string): Promise<{ id: string; fresh: boolean } | Answer> => {
    if (choice !== MAKE_STOCK) return { id: choice, fresh: false };
    const have = known(kind, label);
    if (have) return { id: have, fresh: false };
    const capacity = placesOf(places);
    if (capacity === null) return { status: 422, body: { code: 'places_invalid' } };
    const r = await call<{ id: string }>(`/admin/catalogue/editions/${args.editionId}/pools`, { method: 'POST', body: { kind, label, capacity } });
    if (r.status !== 201) return r;
    const id = (r.body as { id: string }).id;
    made[`${kind}|${normalised(label)}`] = id;
    return { id, fresh: true };
  };
  for (const e of args.entries) {
    if (pkg.entryOptions.some((o) => o.raceDistance.id === e.distanceId)) continue;
    const s = await stock('entry', e.choice, e.label, e.places);
    if (!('id' in s)) return { ok: false, progress: progress(), what: 'entry', name: e.distanceName, result: s };
    const r = await call(`/admin/catalogue/packages/${args.packageId}/entry-options`, { method: 'POST', body: { raceDistanceId: e.distanceId, entryPoolId: s.id } });
    if (!okStatus(r.status)) return { ok: false, progress: progress(), what: 'entry', name: e.distanceName, result: r, ...(s.fresh || made[`entry|${normalised(e.label)}`] === s.id ? { stockKept: e.label } : {}) };
  }
  const room = args.room;
  if (!room) return { ok: true, progress: progress(), roomMade: false };
  const hotel = pkg.hotels.find((h) => h.id === room.packageHotelId);
  // A room of that name and type is already there (an earlier attempt whose answer was lost): not sent again.
  if (hotel?.rooms.some((x) => x.roomType === room.roomType && normalised(textOf(x.name)) === normalised(room.name))) return { ok: true, progress: progress(), roomMade: true };
  const s = await stock('room', room.choice, room.label, room.places);
  if (!('id' in s)) return { ok: false, progress: progress(), what: 'room', result: s };
  const r = await call(`/admin/catalogue/packages/${args.packageId}/hotels/${room.packageHotelId}/rooms`, {
    method: 'POST',
    body: { name: { 'en-AU': room.name.trim() }, roomType: room.roomType, minOccupancy: Number(room.min), maxOccupancy: Number(room.max), roomPoolId: s.id },
  });
  if (!okStatus(r.status)) return { ok: false, progress: progress(), what: 'room', result: r, ...(made[`room|${normalised(room.label)}`] === s.id ? { stockKept: room.label } : {}) };
  return { ok: true, progress: progress(), roomMade: true };
}

/**
 * Stock made by an earlier attempt of this page that what is wanted now no longer uses (the room type or the stock chosen
 * changed after a failure). It is never left silently: the page offers to use it or to remove it (review 19.9). Only
 * stock that the API reports unused (`usage.canDelete`, the 16.2 rule) is listed; stock that something uses is not this
 * attempt's to remove.
 */
export function orphanStock<P extends { id: string; kind: string; label: string; capacity?: number; usage?: { canDelete: boolean } }>(
  progress: StockProgress,
  pools: readonly P[],
  wanted: ReadonlyArray<{ kind: string; label: string; choice: string }>,
): P[] {
  const ids = new Set(Object.values(progress.made));
  return pools.filter((p) => ids.has(p.id)
    && p.usage?.canDelete === true
    && !wanted.some((w) => w.choice === p.id || (w.choice === MAKE_STOCK && w.kind === p.kind && normalised(w.label) === normalised(p.label))));
}

/** The same progress without a stock that was removed or handed over. */
export function forgetStock(progress: StockProgress, id: string): StockProgress {
  return { made: Object.fromEntries(Object.entries(progress.made).filter(([, v]) => v !== id)) };
}

/**
 * The safety net under every way stock can be left behind (Back, a step link, a reload, another tab): the edition's
 * stock that the API reports unused (`usage.canDelete`, the 16.2 rule), except stock that what is being typed now is
 * about to use. Shown as a notice in step 3 and step 6; never a blocker for going live (review 19.9).
 */
export function unusedStock<P extends { id: string; kind: string; label: string; usage?: { canDelete: boolean } }>(
  pools: readonly P[],
  wanted: ReadonlyArray<{ kind: string; label: string; choice: string }> = [],
): P[] {
  return pools.filter((p) => p.usage?.canDelete === true
    && !wanted.some((w) => w.choice === p.id || (w.choice === MAKE_STOCK && w.kind === p.kind && normalised(w.label) === normalised(p.label))));
}

/**
 * Whether step 3 adds a room: the first room of a hotel always; another room only when the person filled it in (its
 * places typed, or a list of places chosen together with a room type they set). A list of places picked alone in the
 * folded "another room" form adds nothing (review 19.9).
 */
export function roomWanted(r: { roomNeeded: boolean; places: string; poolChosen: boolean; typeSet: boolean }): boolean {
  return r.roomNeeded || r.places.trim() !== '' || (r.poolChosen && r.typeSet);
}
