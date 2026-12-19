import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import {
  WIZARD_STEPS, addDays, defaultPackageName, distanceDefaults, firstOpenStep, goLivePlan, isIsoDate, newTripHref, nightsOf, raceProblems, reachable,
  MAKE_STOCK, forgetStock, orphanStock, roomWanted, unusedStock, placesOf, reportOf, roomDefaults, roomProblems, saveEntriesAndRoom, sameName, stayDefaults, stayProblems, stepFromNumber, todayIn, usableEditions, type EntryWant, type PricePlanInput, type RoomWant,
} from './new-trip-panel';
import { t } from './i18n-admin';

// Task 19.9: the defaults the "New trip" assistant fills in and what "Go live" still has to do.

describe('calendar dates', () => {
  it.each([
    ['2027-07-04', -2, '2027-07-02'],
    ['2027-03-01', -1, '2027-02-28'],
    ['2028-03-01', -1, '2028-02-29'],
    ['2027-01-01', -2, '2026-12-30'],
    ['2026-12-31', 1, '2027-01-01'],
    // Sydney leaves daylight saving on 4 April 2027 and starts it on 3 October 2027: calendar days do not move.
    ['2027-04-05', -2, '2027-04-03'],
    ['2027-10-03', 1, '2027-10-04'],
  ])('moves %s by %i days to %s', (from, days, to) => {
    expect(addDays(from, days)).toBe(to);
  });

  it('knows a real date from a look-alike', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2027-02-29')).toBe(false);
    expect(isIsoDate('2027-13-01')).toBe(false);
    expect(isIsoDate('4/7/2027')).toBe(false);
    expect(isIsoDate('')).toBe(false);
  });

  it('reads today in the business time zone, not in UTC', () => {
    // 15:30 UTC on 18 December is 01:30 on 19 December in Brisbane (UTC+10, no daylight saving).
    expect(todayIn(new Date('2026-12-18T15:30:00Z'))).toBe('2026-12-19');
    expect(todayIn(new Date('2026-12-18T13:59:59Z'))).toBe('2026-12-18');
    // Sydney is UTC+11 in summer: 13:00 UTC is already the next day there, not yet in Brisbane.
    expect(todayIn(new Date('2026-12-18T13:00:00Z'), 'Australia/Sydney')).toBe('2026-12-19');
    expect(todayIn(new Date('2026-12-18T13:00:00Z'), 'Australia/Brisbane')).toBe('2026-12-18');
  });
});

describe('stay defaults around race day', () => {
  it('checks in 2 nights before, out the day after, balance 60 days before check-in', () => {
    expect(stayDefaults('2027-07-04', '2026-12-19')).toEqual({ checkInDate: '2027-07-02', checkOutDate: '2027-07-05', balanceDueDate: '2027-05-03', nights: 3, balanceMovedToToday: false });
  });

  it('crosses month, year and leap-day boundaries on the calendar', () => {
    expect(stayDefaults('2027-01-01', '2026-06-01')).toMatchObject({ checkInDate: '2026-12-30', checkOutDate: '2027-01-02', balanceDueDate: '2026-10-31' });
    expect(stayDefaults('2028-03-01', '2027-06-01')).toMatchObject({ checkInDate: '2028-02-28', checkOutDate: '2028-03-02', balanceDueDate: '2027-12-30' });
    expect(stayDefaults('2028-03-02', '2027-06-01')).toMatchObject({ checkInDate: '2028-02-29' });
  });

  it('moves a balance date that would be past to today, and never after check-in', () => {
    // Check-in on 1 March 2027: 60 days before is 31 Dec 2026, one day before "today".
    expect(stayDefaults('2027-03-03', '2027-01-01')).toMatchObject({ checkInDate: '2027-03-01', balanceDueDate: '2027-01-01', balanceMovedToToday: true });
    // Exactly 60 days ahead: kept.
    expect(stayDefaults('2027-03-03', '2026-12-31')).toMatchObject({ balanceDueDate: '2026-12-31', balanceMovedToToday: false });
    // Race tomorrow: check-in was yesterday, so the balance is due on check-in (the API refuses a later date).
    expect(stayDefaults('2027-01-02', '2027-01-01')).toMatchObject({ checkInDate: '2026-12-31', balanceDueDate: '2026-12-31', balanceMovedToToday: true });
    // Race today.
    expect(stayDefaults('2027-01-01', '2027-01-01')).toMatchObject({ checkInDate: '2026-12-30', balanceDueDate: '2026-12-30' });
  });

  it('gives nothing for a date that is not a real date', () => {
    expect(stayDefaults('2027-02-30', '2026-12-19')).toBeNull();
    expect(stayDefaults('', '2026-12-19')).toBeNull();
  });

  it('names the trip after its nights, and counts nights on the calendar', () => {
    expect(defaultPackageName(3)).toBe('Race weekend, 3 nights');
    expect(defaultPackageName(1)).toBe('Race weekend, 1 night');
    expect(nightsOf('2027-04-02', '2027-04-05')).toBe(3);
    expect(nightsOf('2027-10-01', '2027-10-04')).toBe(3);
    expect(nightsOf('x', '2027-10-04')).toBeNull();
  });

  it('lists what is wrong with the stay in field order', () => {
    const good = { name: 'Race weekend, 3 nights', checkInDate: '2027-07-02', checkOutDate: '2027-07-05', balanceDueDate: '2027-05-03', types: ['supporter'] };
    expect(stayProblems(good)).toEqual([]);
    expect(stayProblems({ ...good, checkOutDate: '2027-07-02' }).map((p) => p.key)).toEqual(['checkOutBeforeCheckIn']);
    expect(stayProblems({ ...good, balanceDueDate: '2027-07-03' }).map((p) => p.key)).toEqual(['balanceAfterCheckIn']);
    expect(stayProblems({ ...good, balanceDueDate: '2027-07-02' })).toEqual([]);
    expect(stayProblems({ name: ' ', checkInDate: '', checkOutDate: '', balanceDueDate: '', types: [] }).map((p) => p.key)).toEqual(['packageName', 'checkIn', 'checkOut', 'balanceDue', 'whoCanBook']);
  });
});

describe('race, distance and room defaults', () => {
  it.each([
    ['marathon', 'Marathon', '42195'],
    ['half', 'Half marathon', '21097'],
    ['ten_k', '10 km', '10000'],
    ['five_k', '5 km', '5000'],
    ['ultra', 'Ultra', ''],
    ['other', 'Other', ''],
  ])('a %s is called %s and is %s metres by default', (kind, name, metres) => {
    expect(distanceDefaults(kind)).toEqual({ name, metres });
  });

  it.each([
    ['single', 'Single room', 1, 1],
    ['twin', 'Twin room', 1, 2],
    ['double', 'Double room', 1, 2],
    ['triple', 'Triple room', 1, 3],
    ['quad', 'Quad room', 1, 4],
    ['other', 'Other room', 1, 2],
  ])('a %s room is called %s and sleeps %i to %i', (type, name, min, max) => {
    expect(roomDefaults(type)).toEqual({ name, min, max });
  });

  const draft = { name: 'Noosa Marathon', countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceDate: '2027-11-07', summary: 'Flat and fast.', distanceKind: 'marathon', distanceName: 'Marathon', distanceMetres: '42195' };
  it('asks only for what the race still lacks', () => {
    expect(raceProblems(draft, { newRace: true, needsDate: true, needsDistance: true })).toEqual([]);
    expect(raceProblems({ ...draft, name: '', summary: '', raceDate: '' }, { newRace: false, needsDate: false, needsDistance: false })).toEqual([]);
    expect(raceProblems({ ...draft, raceDate: '2027-02-30' }, { newRace: false, needsDate: true, needsDistance: false }).map((p) => p.key)).toEqual(['raceDate']);
    expect(raceProblems({ ...draft, distanceKind: 'ultra', distanceMetres: '' }, { newRace: false, needsDate: false, needsDistance: true }).map((p) => p.key)).toEqual(['distanceMetres']);
    expect(raceProblems({ ...draft, name: ' ', city: '', timeZone: '', summary: '' }, { newRace: true, needsDate: true, needsDistance: true }).map((p) => p.key)).toEqual(['raceName', 'city', 'timeZone', 'summary']);
  });

  it('finds a name already used whatever its case, spacing or accents', () => {
    expect(sameName('Gold Coast  Marathon', 'gold coast marathon')).toBe(true);
    expect(sameName('Maratón de Sevilla', 'Maraton de Sevilla')).toBe(true);
    expect(sameName('Gold Coast Marathon', 'Gold Coast Half')).toBe(false);
  });

  it('offers only editions that can still sell, newest first', () => {
    const e = (year: number, status: string) => ({ year, status });
    expect(usableEditions([e(2026, 'completed'), e(2027, 'announced'), e(2028, 'draft'), e(2029, 'cancelled'), e(2025, 'active')])).toEqual([e(2028, 'draft'), e(2027, 'announced'), e(2025, 'active')]);
  });
});

describe('resuming a trip', () => {
  const race = { distances: [{}], editions: [{ year: 2027, status: 'draft' }] };
  const done = { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' };
  it('opens the first step the records say is not done', () => {
    expect(firstOpenStep({ race: null, editionId: null, pkg: null, steps: null })).toBe('race');
    expect(firstOpenStep({ race: { distances: [], editions: race.editions }, editionId: 'e', pkg: null, steps: null })).toBe('race');
    expect(firstOpenStep({ race: { distances: [{}], editions: [{ year: 2020, status: 'completed' }] }, editionId: null, pkg: null, steps: null })).toBe('race');
    // A race named alone, even with one edition that could sell: step 1 asks which edition.
    expect(firstOpenStep({ race, editionId: null, pkg: null, steps: null })).toBe('race');
    expect(firstOpenStep({ race, editionId: 'e', pkg: null, steps: null })).toBe('stay');
    expect(firstOpenStep({ race, editionId: 'e', pkg: { id: 'p' }, steps: { ...done, entries: 'todo' } })).toBe('rooms');
    expect(firstOpenStep({ race, editionId: 'e', pkg: { id: 'p' }, steps: { ...done, hotels: 'todo' } })).toBe('rooms');
    expect(firstOpenStep({ race, editionId: 'e', pkg: { id: 'p' }, steps: { ...done, prices: 'todo' } })).toBe('prices');
    expect(firstOpenStep({ race, editionId: 'e', pkg: { id: 'p' }, steps: { ...done, deposit: 'todo' } })).toBe('prices');
    expect(firstOpenStep({ race, editionId: 'e', pkg: { id: 'p' }, steps: done })).toBe('golive');
  });

  it('lets a step open only once what it needs exists', () => {
    expect(reachable('race', { raceId: null, editionId: null, packageId: null })).toBe(true);
    expect(reachable('stay', { raceId: 'r', editionId: null, packageId: null })).toBe(false);
    expect(reachable('stay', { raceId: 'r', editionId: 'e', packageId: null })).toBe(true);
    for (const s of ['rooms', 'extras', 'prices', 'golive'] as const) {
      expect(reachable(s, { raceId: 'r', editionId: 'e', packageId: null })).toBe(false);
      expect(reachable(s, { raceId: 'r', editionId: 'e', packageId: 'p' })).toBe(true);
    }
  });

  it('writes the address of a trip, the package first, and reads a step number back', () => {
    expect(newTripHref({ package: 'p', edition: 'e', race: 'r' }, 'prices')).toBe('/admin/new-trip?package=p&step=5');
    expect(newTripHref({ edition: 'e', race: 'r' })).toBe('/admin/new-trip?edition=e');
    expect(newTripHref({ race: 'r' }, 'race')).toBe('/admin/new-trip?race=r&step=1');
    expect(newTripHref({})).toBe('/admin/new-trip');
    expect(WIZARD_STEPS).toHaveLength(6);
    expect(stepFromNumber('6')).toBe('golive');
    expect(stepFromNumber('7')).toBeNull();
    expect(stepFromNumber('1; drop')).toBeNull();
    expect(t('admin.newTrip.stepHeading', { number: 6, name: 'x' })).toBe('Step 6 of 6: x');
  });
});

// ---- Go live ----

const pkgView = (over: Partial<GoLivePackageView> = {}): GoLivePackageView => ({
  id: 'p', slug: 'weekend', name: 'Weekend', currency: 'AUD', saleStatus: 'draft', version: 3, extrasCount: 0, ready: false, canOpenNow: false,
  missing: [{ code: 'no_current_price_version', step: 'prices', message: 'Publish prices' }],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'todo', deposit: 'done', publish: 'todo' },
  pricesDraftDiffers: true, publiclyVisible: false, hiddenReason: 'raceDraft', ...over,
});
const goLiveView = (over: { race?: Partial<GoLiveView['race']>; edition?: Partial<GoLiveView['edition']> } = {}, pkg = pkgView()): GoLiveView => ({
  race: { id: 'r', slug: 'noosa', name: 'Noosa', status: 'draft', version: 1, isDemo: false, distanceCount: 1, ...over.race },
  edition: { id: 'e', year: 2027, status: 'draft', version: 1, ...over.edition },
  termsPublished: true, paymentCoverage: [], packages: [pkg], packagesTotal: 1, packageLimit: 20,
  visibility: { packages: true, pricing: true, payments: true }, can: { publishRace: true, announceEdition: true, openPackage: true },
});
const priced = (over: Partial<PricePlanInput> = {}): PricePlanInput => ({ access: true, canPublish: true, changes: 4, missing: 0, typed: 0, draft: { id: 'd', version: 2 }, replacesVersionId: null, ...over });

describe('what "Go live" still has to do', () => {
  it('runs every step in order from zero, prices settling their own readiness codes', () => {
    expect(goLivePlan(goLiveView(), pkgView(), priced())).toEqual({ steps: ['prices', 'race', 'edition', 'package'], block: null, live: false });
  });

  it('leaves out what is already done, so a retry after a refusal repeats nothing', () => {
    // Prices and race went through, the edition was refused: the next plan starts at the edition.
    const after = pkgView({ missing: [], ready: true, canOpenNow: true, steps: { ...pkgView().steps, prices: 'done' }, pricesDraftDiffers: false, hiddenReason: 'editionDraft' });
    expect(goLivePlan(goLiveView({ race: { status: 'published' } }, after), after, priced({ changes: 0, draft: null })).steps).toEqual(['edition', 'package']);
    const open = pkgView({ missing: [], ready: true, canOpenNow: false, saleStatus: 'open', steps: { ...pkgView().steps, prices: 'done', publish: 'done' }, pricesDraftDiffers: false, publiclyVisible: true, hiddenReason: null });
    expect(goLivePlan(goLiveView({ race: { status: 'published' }, edition: { status: 'announced' } }, open), open, priced({ changes: 0, draft: null }))).toEqual({ steps: [], block: null, live: true });
    // An active edition is already shown.
    expect(goLivePlan(goLiveView({ race: { status: 'published' }, edition: { status: 'active' } }, open), open, priced({ changes: 0 })).steps).toEqual([]);
  });

  it('holds back when the API says a step would be refused', () => {
    expect(goLivePlan(goLiveView({ race: { isDemo: true } }), pkgView(), priced()).block).toEqual({ reason: 'demo' });
    expect(goLivePlan(goLiveView({ race: { status: 'archived' } }), pkgView(), priced()).block).toEqual({ reason: 'raceArchived' });
    expect(goLivePlan(goLiveView({ edition: { status: 'completed' } }), pkgView(), priced()).block).toEqual({ reason: 'editionClosed' });
    expect(goLivePlan(goLiveView({ edition: { status: 'cancelled' } }), pkgView(), priced()).block).toEqual({ reason: 'editionClosed' });
    expect(goLivePlan(goLiveView(), null, priced()).block).toEqual({ reason: 'noPackage' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ typed: 1 })).block).toEqual({ reason: 'pricesTyped' });
    // Task 19.fix-9: a price shown and not saved (the supporter's free price) holds it back the same way.
    // Review 19.fix-9 (code, round 2): said as shown, not as typed; typed wins when both.
    expect(goLivePlan(goLiveView(), pkgView(), priced({ shown: 1 })).block).toEqual({ reason: 'pricesShown' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ shown: 1, typed: 1 })).block).toEqual({ reason: 'pricesTyped' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ shown: 0 })).block).not.toEqual({ reason: 'pricesShown' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ shown: 0 })).block).not.toEqual({ reason: 'pricesTyped' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ missing: 2 })).block).toEqual({ reason: 'pricesMissing' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ canPublish: false })).block).toEqual({ reason: 'pricesForbidden' });
    expect(goLivePlan(goLiveView(), pkgView(), priced({ draft: null })).block).toEqual({ reason: 'pricesForbidden' });
    const noRoom = pkgView({ missing: [{ code: 'no_room', step: 'hotels', message: 'Add a room' }, { code: 'no_current_price_version', step: 'prices', message: 'Publish prices' }] });
    expect(goLivePlan(goLiveView(), noRoom, priced()).block).toEqual({ reason: 'packageMissing', items: [{ code: 'no_room', step: 'hotels', message: 'Add a room' }] });
    // Without price changes to publish, a missing price version is not settled by "Go live": it is said.
    const unpriced = pkgView({ pricesDraftDiffers: false });
    expect(goLivePlan(goLiveView(), unpriced, priced({ changes: 0, draft: null })).block).toEqual({ reason: 'packageMissing', items: unpriced.missing });
    // The API sees unpublished price changes the page has not counted (not read yet, or changed in another tab): nothing runs.
    expect(goLivePlan(goLiveView(), pkgView(), priced({ changes: 0 })).block).toEqual({ reason: 'pricesNotRead' });
  });

  it('reports each step: done, the one refused with the API message, the rest not tried', () => {
    expect(reportOf(['prices', 'race', 'edition', 'package'], 2, 'Someone else changed this edition.', null)).toEqual([
      { step: 'prices', state: 'done' }, { step: 'race', state: 'done' }, { step: 'edition', state: 'failed', message: 'Someone else changed this edition.' }, { step: 'package', state: 'notTried' },
    ]);
    expect(reportOf(['edition', 'package'], 2, null, true)).toEqual([{ step: 'edition', state: 'done' }, { step: 'package', state: 'done' }, { step: 'refresh', state: 'done' }]);
    expect(reportOf(['package'], 1, null, false).at(-1)).toEqual({ step: 'refresh', state: 'failed' });
  });
});

// ---- Step 3 saved from the server's state (review 19.9, round 1) ----


/** A small stand-in for the API: pools with no unique label (as InventoryPool), one entry option per distance, rooms 1–4. */
function fakeApi(opts: { failEntryOnce?: string; loseRoomAnswerOnce?: boolean } = {}) {
  const pools: Array<{ id: string; kind: string; label: string; capacity: number }> = [];
  const entryOptions: Array<{ raceDistance: { id: string }; entryPoolId: string }> = [];
  const rooms: Array<{ name: unknown; roomType: string; roomPoolId: string }> = [];
  const posts: string[] = [];
  let n = 0;
  let failEntry = opts.failEntryOnce;
  let loseRoom = opts.loseRoomAnswerOnce ?? false;
  const call = async (path: string, init?: { method?: string; body?: unknown }) => {
    const body = (init?.body ?? {}) as Record<string, unknown>;
    if (!init?.method) {
      if (path.endsWith('/pools')) return { status: 200, body: structuredClone(pools) };
      return { status: 200, body: { entryOptions: structuredClone(entryOptions), hotels: [{ id: 'ph1', rooms: structuredClone(rooms) }] } };
    }
    posts.push(path);
    if (path.endsWith('/pools')) {
      const id = `pool-${++n}`;
      pools.push({ id, kind: String(body.kind), label: String(body.label), capacity: Number(body.capacity) });
      return { status: 201, body: { id } };
    }
    if (path.endsWith('/entry-options')) {
      if (entryOptions.some((o) => o.raceDistance.id === body.raceDistanceId)) return { status: 409, body: { code: 'entry_option_exists' } };
      if (failEntry === body.raceDistanceId) {
        failEntry = undefined;
        return { status: 500, body: { code: 'internal' } };
      }
      entryOptions.push({ raceDistance: { id: String(body.raceDistanceId) }, entryPoolId: String(body.entryPoolId) });
      return { status: 201, body: {} };
    }
    const min = Number(body.minOccupancy);
    const max = Number(body.maxOccupancy);
    if (!(min >= 1 && max <= 4 && min <= max)) return { status: 422, body: { code: 'validation_failed' } };
    rooms.push({ name: body.name, roomType: String(body.roomType), roomPoolId: String(body.roomPoolId) });
    if (loseRoom) {
      loseRoom = false;
      return { status: 502, body: {} };
    }
    return { status: 201, body: {} };
  };
  return { call: call as unknown as Parameters<typeof saveEntriesAndRoom>[0], pools, entryOptions, rooms, posts };
}
const entry = (id: string, name: string): EntryWant => ({ distanceId: id, distanceName: name, choice: MAKE_STOCK, label: `${name} entries`, places: '30' });
const room = (over: Partial<RoomWant> = {}): RoomWant => ({ packageHotelId: 'ph1', name: 'Family room', roomType: 'quad', min: '1', max: '4', choice: MAKE_STOCK, label: 'Quad rooms - Strand', places: '5', ...over });
const args = { editionId: 'e1', packageId: 'p1' };

describe('saving entries and a room, and trying again', () => {
  it('checks what the API would refuse before sending anything', () => {
    expect(roomProblems(room(), false)).toEqual([]);
    expect(roomProblems(room({ max: '5' }), false).map((p) => p.key)).toEqual(['occupancyRange']);
    expect(roomProblems(room({ min: '0' }), false).map((p) => p.key)).toEqual(['occupancyRange']);
    expect(roomProblems(room({ min: '3', max: '2' }), false).map((p) => p.key)).toEqual(['occupancyOrder']);
    expect(roomProblems(room({ name: ' ', places: '' }), false).map((p) => p.key)).toEqual(['roomName', 'roomPlaces']);
    expect(roomProblems(room({ places: '' }), true)).toEqual([]);
    expect(roomProblems(room({ name: 'x'.repeat(101) }), false).map((p) => p.key)).toEqual(['roomName']);
    expect([placesOf('0'), placesOf('100000'), placesOf('100001'), placesOf('1.5'), placesOf('-1'), placesOf('')]).toEqual([0, 100000, null, null, null, null]);
  });

  it('a room refused by the API and then sent again makes its stock once', async () => {
    const api = fakeApi();
    const first = await saveEntriesAndRoom(api.call, { ...args, entries: [], room: room({ max: '5' }), progress: { made: {} } });
    expect(first).toMatchObject({ ok: false, what: 'room', stockKept: 'Quad rooms - Strand' });
    const again = await saveEntriesAndRoom(api.call, { ...args, entries: [], room: room(), progress: first.progress });
    expect(again).toMatchObject({ ok: true, roomMade: true });
    expect(api.pools.filter((p) => p.label === 'Quad rooms - Strand')).toHaveLength(1);
    expect(api.rooms).toHaveLength(1);
    // Even without this attempt's memory (a reload), the stock of that label is found and used.
    const third = await saveEntriesAndRoom(api.call, { ...args, entries: [], room: room({ name: 'Second family room' }), progress: { made: {} } });
    expect(third.ok).toBe(true);
    expect(api.pools.filter((p) => p.label === 'Quad rooms - Strand')).toHaveLength(1);
  });

  it('two distances, the second refused once: the retry leaves no stray stock and posts nothing twice', async () => {
    const api = fakeApi({ failEntryOnce: 'd2' });
    const wants = [entry('d1', 'Marathon'), entry('d2', 'Half marathon')];
    const first = await saveEntriesAndRoom(api.call, { ...args, entries: wants, room: null, progress: { made: {} } });
    expect(first).toMatchObject({ ok: false, what: 'entry', name: 'Half marathon', stockKept: 'Half marathon entries' });
    const again = await saveEntriesAndRoom(api.call, { ...args, entries: wants, room: null, progress: first.progress });
    expect(again.ok).toBe(true);
    expect(api.pools.map((p) => p.label).sort()).toEqual(['Half marathon entries', 'Marathon entries']);
    expect(api.entryOptions.map((o) => o.raceDistance.id).sort()).toEqual(['d1', 'd2']);
    expect(api.posts.filter((p) => p.endsWith('/entry-options'))).toHaveLength(3);
    // Each entry option uses its own stock.
    expect(new Set(api.entryOptions.map((o) => o.entryPoolId)).size).toBe(2);
  });

  it('a room whose answer was lost is not sent again', async () => {
    const api = fakeApi({ loseRoomAnswerOnce: true });
    const first = await saveEntriesAndRoom(api.call, { ...args, entries: [], room: room(), progress: { made: {} } });
    expect(first.ok).toBe(false);
    const again = await saveEntriesAndRoom(api.call, { ...args, entries: [], room: room(), progress: first.progress });
    expect(again).toMatchObject({ ok: true, roomMade: true });
    expect(api.rooms).toHaveLength(1);
    expect(api.pools).toHaveLength(1);
  });

  it('places that are not a whole number from 0 to 100,000 make nothing', async () => {
    const api = fakeApi();
    const out = await saveEntriesAndRoom(api.call, { ...args, entries: [{ ...entry('d1', 'Marathon'), places: '1e3' }], room: null, progress: { made: {} } });
    expect(out).toMatchObject({ ok: false, what: 'entry', result: { body: { code: 'places_invalid' } } });
    expect(api.posts).toEqual([]);
  });
});

describe('stock left by a failed attempt', () => {
  const pools = [
    { id: 'quad', kind: 'room', label: 'Quad rooms - Strand', capacity: 6, usage: { canDelete: true } },
    { id: 'used', kind: 'room', label: 'Twin rooms - Strand', capacity: 4, usage: { canDelete: false } },
    { id: 'other', kind: 'room', label: 'Double rooms - Strand', capacity: 9, usage: { canDelete: true } },
  ];
  const made = { made: { 'room|quad rooms - strand': 'quad', 'room|twin rooms - strand': 'used' } };
  it('is offered when the room type changed after the failure, and only if this attempt made it and nothing uses it', () => {
    expect(orphanStock(made, pools, [{ kind: 'room', label: 'Triple rooms - Strand', choice: MAKE_STOCK }]).map((p) => p.id)).toEqual(['quad']);
    // Stock this page did not make is never offered for removal, even when unused.
    expect(orphanStock({ made: {} }, pools, [{ kind: 'room', label: 'Triple rooms - Strand', choice: MAKE_STOCK }])).toEqual([]);
  });
  it('is not offered while it is still what will be used: same label, or chosen by id', () => {
    expect(orphanStock(made, pools, [{ kind: 'room', label: 'quad rooms -  strand', choice: MAKE_STOCK }])).toEqual([]);
    expect(orphanStock(made, pools, [{ kind: 'room', label: 'Triple rooms - Strand', choice: 'quad' }])).toEqual([]);
  });
  it('is forgotten once removed or handed over', () => {
    expect(forgetStock(made, 'quad')).toEqual({ made: { 'room|twin rooms - strand': 'used' } });
    expect(orphanStock(forgetStock(made, 'quad'), pools, [{ kind: 'room', label: 'Triple rooms - Strand', choice: MAKE_STOCK }])).toEqual([]);
  });
});

describe('the safety net: stock of the edition that nothing uses', () => {
  const pools = [
    { id: 'a', kind: 'room', label: 'Quad rooms - Strand', usage: { canDelete: true } },
    { id: 'b', kind: 'room', label: 'Double rooms - Strand', usage: { canDelete: false } },
    { id: 'c', kind: 'entry', label: 'Marathon entries', usage: { canDelete: true } },
    { id: 'd', kind: 'room', label: 'No usage read' },
  ];
  it('lists every unused stock, whoever made it, and never one in use or whose use is unknown', () => {
    expect(unusedStock(pools).map((p) => p.id)).toEqual(['a', 'c']);
  });
  it('leaves out what is about to be used by what is being typed', () => {
    expect(unusedStock(pools, [{ kind: 'entry', label: 'marathon  entries', choice: MAKE_STOCK }]).map((p) => p.id)).toEqual(['a']);
    expect(unusedStock(pools, [{ kind: 'room', label: 'Triple rooms - Strand', choice: 'a' }]).map((p) => p.id)).toEqual(['c']);
    // Same label but another kind is not the same stock.
    expect(unusedStock(pools, [{ kind: 'entry', label: 'Quad rooms - Strand', choice: MAKE_STOCK }]).map((p) => p.id)).toEqual(['a', 'c']);
  });
});

describe('when step 3 adds a room', () => {
  it.each([
    [{ roomNeeded: true, places: '', poolChosen: false, typeSet: false }, true],
    [{ roomNeeded: false, places: '6', poolChosen: false, typeSet: false }, true],
    [{ roomNeeded: false, places: ' ', poolChosen: false, typeSet: false }, false],
    // A list of places picked alone in the folded form: nothing.
    [{ roomNeeded: false, places: '', poolChosen: true, typeSet: false }, false],
    [{ roomNeeded: false, places: '', poolChosen: false, typeSet: true }, false],
    [{ roomNeeded: false, places: '', poolChosen: true, typeSet: true }, true],
  ])('%o → %s', (input, out) => {
    expect(roomWanted(input)).toBe(out);
  });
});
