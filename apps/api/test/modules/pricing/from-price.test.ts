// Task 17.4: the "from" price per package (plan docs/plans/17.4-from-price.md). Every figure is compared with the quote
// the builder would get for the same configuration at the same instant.
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FromPriceService, QuoteService } from '../../../src/modules/pricing';
import { PackagePricingReader, PublicPackagePrices } from '../../../src/modules/catalogue';
import type { PublicFromPrice } from '../../../src/modules/catalogue';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { Client, anonymous, closeCatalogue, packageBody, raceBody, setSale, slug, staffClient } from '../../support/catalogue';
import { announceEdition } from '../../support/catalogue';
import { createCode, createRule, freshCode } from '../../support/adjustments';
import { draftWith, lastOf, must, publishDraft, text } from '../../support/pricing';
import { daysFromToday, trip } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
let fromPrices: FromPriceService;
let quotes: QuoteService;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
  fromPrices = t.app.get(FromPriceService);
  quotes = t.app.get(QuoteService);
});
afterAll(async () => {
  await closeCatalogue(t);
});

type Kind = 'runner_with_entry' | 'runner_own_entry' | 'supporter';
interface ExtraSpec { unit: 'per_person' | 'per_booking'; availableTo?: 'all' | 'runners' | 'supporters'; mandatory: boolean; maxPerBooking?: number; amount: string; pool?: boolean }
interface Spec {
  /** Per-person rate by occupancy, e.g. { 1: '80000', 2: '50000' }; occupancies are the keys' range. */
  rooms: Array<Record<number, string>>;
  kinds: Kind[];
  /** runner_with_entry: one distance per amount. */
  distances?: string[];
  ownEntry?: string;
  supporter?: string;
  extras?: ExtraSpec[];
  minTravellers?: number;
  maxTravellers?: number;
  /** Shares the first room's pool across rooms (default: one pool per room). */
  sharedRoomPool?: boolean;
  open?: boolean;
}
interface Built {
  raceSlug: string;
  pkgId: string;
  roomIds: string[];
  roomPoolIds: string[];
  distanceIds: string[];
  entryPoolIds: string[];
  extraIds: string[];
  extraPoolIds: Array<string | null>;
  versionId: string;
  editionId: string;
}

const ok = async <B>(r: Promise<{ status: number; body: B }>, what: string): Promise<B> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

/** A published race and announced edition with one package built from `spec`, priced and (unless open: false) open. */
async function world(spec: Spec): Promise<Built> {
  const race = await ok(admin.post('/admin/catalogue/races', raceBody()), 'race');
  const edition = await ok(admin.post(`/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' }), 'edition');
  const pool = async (kind: string, capacity = 60) => (await ok(admin.post(`/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} ${slug('p')}`, capacity, lowStockThreshold: 1 }), 'pool')).id as string;
  const pkg = await ok(admin.post(`/admin/catalogue/editions/${edition.id}/packages`, packageBody({ minTravellers: spec.minTravellers ?? 1, maxTravellers: spec.maxTravellers ?? 4 })), 'package');
  const distanceIds: string[] = [];
  const entryPoolIds: string[] = [];
  for (const [i] of (spec.distances ?? ['30000']).entries()) {
    const d = await ok(admin.post(`/admin/catalogue/races/${race.id}/distances`, { kind: i === 0 ? 'marathon' : 'half', distanceMetres: i === 0 ? 42195 : 21097 - i, name: text(`Distance ${i}`) }), 'distance');
    const p = await pool('entry');
    await ok(admin.post(`/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: d.id, entryPoolId: p }), 'entry option');
    distanceIds.push(d.id);
    entryPoolIds.push(p);
  }
  const hotel = await ok(admin.post('/admin/catalogue/hotels', { name: 'Riverside Hotel', address: '1 Main Street', city: 'Brisbane', countryCode: 'AU', starRating: 4 }), 'hotel');
  const linked = await ok(admin.post(`/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id }), 'link hotel');
  const roomPoolIds: string[] = [];
  for (const [i, r] of spec.rooms.entries()) {
    const occ = Object.keys(r).map(Number);
    const p = spec.sharedRoomPool && i > 0 ? roomPoolIds[0]! : await pool('room');
    roomPoolIds.push(p);
    await ok(admin.post(`/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text(`Room ${i}`), minOccupancy: Math.min(...occ), maxOccupancy: Math.max(...occ), roomPoolId: p }), 'room');
  }
  const extraPoolIds: Array<string | null> = [];
  for (const [i, x] of (spec.extras ?? []).entries()) {
    const p = x.pool ? await pool('extra') : null;
    extraPoolIds.push(p);
    await ok(admin.post(`/admin/catalogue/packages/${pkg.id}/extras`, { kind: 'excursion', name: text(`Extra ${i}`), pricingUnit: x.unit, availableTo: x.availableTo ?? 'all', mandatory: x.mandatory, maxPerBooking: x.maxPerBooking ?? (x.unit === 'per_booking' ? 1 : null), poolId: p }), 'extra');
  }
  await ok(admin.put(`/admin/catalogue/packages/${pkg.id}/participation`, { types: spec.kinds }), 'participation');
  const full = await ok(admin.get(`/admin/catalogue/packages/${pkg.id}`), 'get package');
  const roomIds = (full.hotels[0].rooms as Array<{ id: string; name: Record<string, string> }>).sort((a, b) => a.name['en-AU']!.localeCompare(b.name['en-AU']!)).map((r) => r.id);
  const extraIds = (full.extras as Array<{ id: string; name: Record<string, string> }>).sort((a, b) => a.name['en-AU']!.localeCompare(b.name['en-AU']!)).map((x) => x.id);
  const rates = {
    roomRates: spec.rooms.flatMap((r, i) => Object.entries(r).map(([o, amount]) => ({ roomOptionId: roomIds[i]!, occupancy: Number(o), pricePerPersonMinor: amount, extraNightPerPersonMinor: '0' }))),
    participationRates: [
      ...(spec.kinds.includes('runner_with_entry') ? (spec.distances ?? ['30000']).map((amount, i) => ({ participationType: 'runner_with_entry', raceDistanceId: distanceIds[i]!, amountPerPersonMinor: amount })) : []),
      ...(spec.kinds.includes('runner_own_entry') ? [{ participationType: 'runner_own_entry', raceDistanceId: null, amountPerPersonMinor: spec.ownEntry ?? '5000' }] : []),
      ...(spec.kinds.includes('supporter') ? [{ participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: spec.supporter ?? '2500' }] : []),
    ],
    extraRates: (spec.extras ?? []).map((x, i) => ({ extraId: extraIds[i]!, amountMinor: x.amount })),
  };
  const d = await draftWith(admin, pkg.id, rates);
  await must(publishDraft(admin, pkg.id, d), 'publish');
  await ok(admin.post(`/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version }), 'publish race');
  await ok(announceEdition(admin, edition.id), 'announce');
  if (spec.open !== false) await ok(setSale(admin, pkg.id, 'open'), 'open');
  return { raceSlug: race.slug, pkgId: pkg.id, roomIds, roomPoolIds, distanceIds, entryPoolIds, extraIds, extraPoolIds, versionId: d.id, editionId: edition.id };
}

const requestFor = (pkgId: string, fp: PublicFromPrice) => {
  const traveller = fp.raceDistanceId ? { participationType: fp.participationType, raceDistanceId: fp.raceDistanceId } : { participationType: fp.participationType };
  return { packageId: pkgId, rooms: Array.from({ length: fp.rooms }, () => ({ roomOptionId: fp.roomOptionId, travellers: Array.from({ length: fp.occupancy }, () => ({ ...traveller })) })), extraNightsBefore: 0, extraNightsAfter: 0, extras: [] };
};

const quoteOf = (pkgId: string, fp: PublicFromPrice, now: Date) => t.prisma.$transaction((tx) => quotes.priceIn(tx, requestFor(pkgId, fp) as never, { audience: 'public', now }));

/** The from-prices at `now`, each checked against the quote of its configuration and the rounding invariant. */
async function priced(pkgId: string, now = new Date()) {
  const r = (await fromPrices.forPackages([pkgId], now)).get(pkgId)!;
  for (const fp of [r.fromPrice, r.supporterFromPrice]) {
    if (!fp) continue;
    const q = await quoteOf(pkgId, fp, now);
    expect(BigInt(fp.totalMinor)).toBe(q.totalMinor);
    expect(fp.priceVersionId).toBe(q.priceVersionId);
    const per = BigInt(fp.perPersonMinor);
    const n = BigInt(fp.travellers);
    expect(per * n >= q.totalMinor).toBe(true);
    expect(per * n - q.totalMinor < n).toBe(true);
  }
  return r;
}

const sql = (q: string, ...params: unknown[]) => t.prisma.$executeRawUnsafe(q, ...params);
const soldOut = (poolId: string) => sql('UPDATE inventory_pools SET consumed = capacity WHERE id = $1::uuid', poolId);
const pick = (fp: PublicFromPrice | null) => fp && { perPersonMinor: fp.perPersonMinor, totalMinor: fp.totalMinor, travellers: fp.travellers, rooms: fp.rooms, occupancy: fp.occupancy, participationType: fp.participationType };

describe('which configuration is the from-price', () => {
  it.each<{ name: string; rooms: Array<Record<number, string>>; want: { occupancy: number; totalMinor: string; perPersonMinor: string } }>([
    { name: 'quad share', rooms: [{ 1: '90000', 2: '55000', 3: '42000', 4: '35000' }], want: { occupancy: 4, totalMinor: '260000', perPersonMinor: '65000' } },
    { name: 'single cheapest per person', rooms: [{ 1: '10000', 2: '55000' }], want: { occupancy: 1, totalMinor: '40000', perPersonMinor: '40000' } },
    { name: 'triple share', rooms: [{ 1: '90000', 2: '55000', 3: '20000', 4: '35000' }], want: { occupancy: 3, totalMinor: '150000', perPersonMinor: '50000' } },
    { name: 'twin share across two room options', rooms: [{ 1: '90000' }, { 2: '41000', 3: '45000' }], want: { occupancy: 2, totalMinor: '142000', perPersonMinor: '71000' } },
  ])('occupancy 1 to 4: $name', async ({ rooms, want }) => {
    const w = await world({ rooms, kinds: ['runner_with_entry'] });
    const r = await priced(w.pkgId);
    expect(r.fromPrice).toMatchObject({ ...want, rooms: 1, travellers: want.occupancy, participationType: 'runner_with_entry', raceDistanceId: w.distanceIds[0], currency: 'AUD', hotelName: 'Riverside Hotel', priceVersionId: w.versionId });
    expect(r.supporterFromPrice).toBeNull();
  });

  it('supporters never headline: fromPrice is the cheapest runner kind, supporterFromPrice is apart', async () => {
    const w = await world({ rooms: [{ 1: '50000', 2: '40000' }], kinds: ['runner_with_entry', 'runner_own_entry', 'supporter'], distances: ['30000'], ownEntry: '5000', supporter: '1000' });
    const r = await priced(w.pkgId);
    expect(pick(r.fromPrice)).toEqual({ perPersonMinor: '45000', totalMinor: '90000', travellers: 2, rooms: 1, occupancy: 2, participationType: 'runner_own_entry' });
    expect(r.fromPrice!.raceDistanceId).toBeNull();
    expect(pick(r.supporterFromPrice)).toEqual({ perPersonMinor: '41000', totalMinor: '82000', travellers: 2, rooms: 1, occupancy: 2, participationType: 'supporter' });
  });

  it('runner with an entry takes its cheapest distance; a kind the package does not offer is never used', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_with_entry'], distances: ['30000', '12000'] });
    const r = await priced(w.pkgId);
    expect(r.fromPrice).toMatchObject({ raceDistanceId: w.distanceIds[1], perPersonMinor: '52000', participationType: 'runner_with_entry' });
    expect(r.supporterFromPrice).toBeNull();
  });

  it('a package with supporters only has no fromPrice, only supporterFromPrice', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['supporter'], supporter: '2000' });
    const r = await priced(w.pkgId);
    expect(r.fromPrice).toBeNull();
    expect(r.supporterFromPrice).toMatchObject({ participationType: 'supporter', perPersonMinor: '42000' });
  });

  it('equal shares resolve the same way every time (fewer travellers first)', async () => {
    const w = await world({ rooms: [{ 1: '40000', 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    for (let i = 0; i < 3; i++) expect(pick((await priced(w.pkgId)).fromPrice)).toMatchObject({ occupancy: 1, travellers: 1, perPersonMinor: '40000' });
  });

  it('a party one customer cannot request is skipped: 10 twin travellers hold 15 places (> 12), three triples hold 12', async () => {
    const w = await world({ rooms: [{ 2: '10000' }, { 3: '20000' }], kinds: ['runner_with_entry'], distances: ['30000'], minTravellers: 9, maxTravellers: 12 });
    expect(pick((await priced(w.pkgId)).fromPrice)).toEqual({ perPersonMinor: '50000', totalMinor: '450000', travellers: 9, rooms: 3, occupancy: 3, participationType: 'runner_with_entry' });
  });

  it('13 singles (13 places > 12) and 21 singles (more rooms than a quote takes): null', async () => {
    const a = await world({ rooms: [{ 1: '10000' }], kinds: ['runner_own_entry'], ownEntry: '0', minTravellers: 13, maxTravellers: 13 });
    expect((await priced(a.pkgId)).fromPrice).toBeNull();
    const b = await world({ rooms: [{ 1: '10000' }], kinds: ['runner_own_entry'], ownEntry: '0', minTravellers: 21, maxTravellers: 21 });
    expect((await priced(b.pkgId)).fromPrice).toBeNull();
  });

  it('minimum of travellers: two single rooms; a party above the maximum is skipped', async () => {
    const a = await world({ rooms: [{ 1: '30000', 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0', minTravellers: 2 });
    expect(pick((await priced(a.pkgId)).fromPrice)).toEqual({ perPersonMinor: '30000', totalMinor: '60000', travellers: 2, rooms: 2, occupancy: 1, participationType: 'runner_own_entry' });
    // min 3, max 3: two twins would be 4 people, so only three singles remain.
    const b = await world({ rooms: [{ 1: '50000', 2: '10000' }], kinds: ['runner_own_entry'], ownEntry: '0', minTravellers: 3, maxTravellers: 3 });
    expect(pick((await priced(b.pkgId)).fromPrice)).toEqual({ perPersonMinor: '50000', totalMinor: '150000', travellers: 3, rooms: 3, occupancy: 1, participationType: 'runner_own_entry' });
  });
});

describe('mandatory and optional extras', () => {
  it('a mandatory per-person extra counts for everyone; optional extras never count', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0', extras: [{ unit: 'per_person', mandatory: true, amount: '3000' }, { unit: 'per_person', mandatory: false, amount: '99000' }] });
    expect(pick((await priced(w.pkgId)).fromPrice)).toMatchObject({ perPersonMinor: '43000', totalMinor: '86000' });
  });

  it('a mandatory per-booking extra for runners only: shared by the runners, not paid by supporters', async () => {
    const w = await world({ rooms: [{ 1: '40000', 2: '40000', 3: '40000' }], kinds: ['runner_own_entry', 'supporter'], ownEntry: '0', supporter: '0', extras: [{ unit: 'per_booking', availableTo: 'runners', mandatory: true, amount: '10000' }] });
    const r = await priced(w.pkgId);
    // Three runners share 100.00: 120 000 + 10 000 = 130 000, 43 333.33… rounded up to 43 334.
    expect(pick(r.fromPrice)).toEqual({ perPersonMinor: '43334', totalMinor: '130000', travellers: 3, rooms: 1, occupancy: 3, participationType: 'runner_own_entry' });
    expect(pick(r.supporterFromPrice)).toMatchObject({ perPersonMinor: '40000', totalMinor: '40000', travellers: 1 });
  });

  it('a mandatory per-person extra limited per booking drops the parties it cannot cover', async () => {
    const w = await world({ rooms: [{ 1: '90000', 2: '60000', 3: '30000', 4: '20000' }], kinds: ['runner_own_entry'], ownEntry: '0', extras: [{ unit: 'per_person', mandatory: true, maxPerBooking: 2, amount: '1000' }] });
    expect(pick((await priced(w.pkgId)).fromPrice)).toMatchObject({ occupancy: 2, perPersonMinor: '61000' });
  });
});

describe('rules and promo codes', () => {
  const base = () => world({ rooms: [{ 1: '60000', 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
  const pkgRule = (pkgId: string, over: Record<string, unknown>) => createRule(admin, { scopeType: 'package', packageId: pkgId, ...over });

  it('a usable promo code is never applied', async () => {
    const w = await base();
    const code = freshCode('FP');
    await createCode(admin, code, { scopeType: 'package', packageId: w.pkgId, valueBps: 5000 });
    const r = await priced(w.pkgId);
    expect(r.fromPrice).toMatchObject({ totalMinor: '80000', perPersonMinor: '40000' });
    const withCode = await t.prisma.$transaction((tx) => quotes.priceIn(tx, { ...requestFor(w.pkgId, r.fromPrice!), promoCode: code } as never, { audience: 'public', now: new Date() }));
    expect(withCode.promo.status).toBe('applied');
    expect(withCode.totalMinor < 80000n).toBe(true);
  });

  it('early bird at Brisbane midnight: applies through 23:59:59.999 of its date, not from 00:00', async () => {
    const w = await base();
    await pkgRule(w.pkgId, { kind: 'early_bird', direction: 'discount', effectMode: 'percent', valueBps: 1000, appliesTo: 'subtotal', conditions: { bookedOnOrBefore: daysFromToday(11) } });
    const last = await priced(w.pkgId, new Date(`${daysFromToday(11)}T13:59:59.999Z`));
    const after = await priced(w.pkgId, new Date(`${daysFromToday(11)}T14:00:00.000Z`));
    expect([last.fromPrice!.totalMinor, after.fromPrice!.totalMinor]).toEqual(['72000', '80000']);
  });

  it('late supplement on the day maxDaysBeforeCheckIn switches (30 days before check-in)', async () => {
    const w = await base();
    await pkgRule(w.pkgId, { kind: 'late_supplement', direction: 'surcharge', effectMode: 'fixed', valueBps: null, valueMinor: '5000', currency: 'AUD', per: 'person', appliesTo: 'subtotal', conditions: { maxDaysBeforeCheckIn: 30 } });
    const before = await priced(w.pkgId, new Date(`${daysFromToday(139)}T13:59:59.999Z`));
    const on = await priced(w.pkgId, new Date(`${daysFromToday(139)}T14:00:00.000Z`));
    expect([before.fromPrice!.perPersonMinor, on.fromPrice!.perPersonMinor]).toEqual(['40000', '45000']);
  });

  it('a rule counts from its validFrom instant and stops at its validTo instant', async () => {
    const w = await base();
    const from = new Date(`${daysFromToday(33)}T00:00:00.000Z`);
    const to = new Date(`${daysFromToday(61)}T00:00:00.000Z`);
    await pkgRule(w.pkgId, { kind: 'custom', direction: 'discount', effectMode: 'fixed', valueBps: null, valueMinor: '1000', currency: 'AUD', per: 'person', appliesTo: 'accommodation', validFrom: from.toISOString(), validTo: to.toISOString() });
    const at = async (ms: number) => (await priced(w.pkgId, new Date(ms))).fromPrice!.perPersonMinor;
    expect([await at(from.getTime() - 1), await at(from.getTime()), await at(to.getTime() - 1), await at(to.getTime())]).toEqual(['40000', '39000', '39000', '40000']);
  });

  it('an occupancy supplement applies only to its occupancy and can move the winner', async () => {
    const w = await base();
    await pkgRule(w.pkgId, { kind: 'occupancy_supplement', direction: 'surcharge', effectMode: 'fixed', valueBps: null, valueMinor: '25000', currency: 'AUD', per: 'person', appliesTo: 'accommodation', conditions: { occupancies: [2] } });
    expect(pick((await priced(w.pkgId)).fromPrice)).toMatchObject({ occupancy: 1, perPersonMinor: '60000' });
  });

  it('a group discount for 3 or more does not lower a twin room figure', async () => {
    const w = await base();
    await pkgRule(w.pkgId, { kind: 'group_discount', direction: 'discount', effectMode: 'percent', valueBps: 5000, appliesTo: 'subtotal', conditions: { minTravellers: 3 } });
    expect(pick((await priced(w.pkgId)).fromPrice)).toMatchObject({ occupancy: 2, perPersonMinor: '40000' });
  });

  it('two non-stackable discounts behave as in the quote', async () => {
    const w = await base();
    await pkgRule(w.pkgId, { kind: 'custom', direction: 'discount', effectMode: 'percent', valueBps: 1000, appliesTo: 'subtotal', priority: 1, stackable: false });
    await pkgRule(w.pkgId, { kind: 'custom', direction: 'discount', effectMode: 'percent', valueBps: 2000, appliesTo: 'subtotal', priority: 2, stackable: false });
    expect((await priced(w.pkgId)).fromPrice!.totalMinor).toBe('72000');
  });
});

describe('price versions', () => {
  it('no version in force yet: null; a scheduled version is used from its validFrom, not 1 ms before', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const first = await t.prisma.priceVersion.findUniqueOrThrow({ where: { id: w.versionId } });
    expect((await priced(w.pkgId, new Date(first.validFrom!.getTime() - 1))).fromPrice).toBeNull();
    const startsAt = new Date(Date.now() + 3_600_000);
    const d = await draftWith(admin, w.pkgId, { roomRates: [{ roomOptionId: w.roomIds[0]!, occupancy: 2, pricePerPersonMinor: '45000', extraNightPerPersonMinor: '0' }], participationRates: [{ participationType: 'runner_own_entry', raceDistanceId: null, amountPerPersonMinor: '0' }], extraRates: [] });
    await must(admin.post(`/admin/pricing/price-versions/${d.id}/publish`, { version: d.version, replacesVersionId: await lastOf(admin, w.pkgId), validFrom: startsAt.toISOString() }), 'schedule');
    const before = await priced(w.pkgId, new Date(startsAt.getTime() - 1));
    const at = await priced(w.pkgId, startsAt);
    expect([before.fromPrice!.priceVersionId, before.fromPrice!.perPersonMinor, at.fromPrice!.priceVersionId, at.fromPrice!.perPersonMinor]).toEqual([w.versionId, '40000', d.id, '45000']);
  });
});

describe('stock', () => {
  it('a sold-out room is skipped for the next candidate; every room sold out → null', async () => {
    const w = await world({ rooms: [{ 2: '40000' }, { 2: '50000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    expect((await priced(w.pkgId)).fromPrice!.roomOptionId).toBe(w.roomIds[0]);
    await soldOut(w.roomPoolIds[0]!);
    expect((await priced(w.pkgId)).fromPrice).toMatchObject({ roomOptionId: w.roomIds[1], perPersonMinor: '50000' });
    await soldOut(w.roomPoolIds[1]!);
    expect((await priced(w.pkgId)).fromPrice).toBeNull();
  });

  it('a shared pool with one room left cannot hold two rooms', async () => {
    const w = await world({ rooms: [{ 1: '20000' }], kinds: ['runner_own_entry'], ownEntry: '0', minTravellers: 2 });
    await sql('UPDATE inventory_pools SET consumed = capacity - 1 WHERE id = $1::uuid', w.roomPoolIds[0]);
    expect((await priced(w.pkgId)).fromPrice).toBeNull();
  });

  it('the cheapest distance sold out: the next distance', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_with_entry'], distances: ['30000', '12000'] });
    await soldOut(w.entryPoolIds[1]!);
    expect((await priced(w.pkgId)).fromPrice).toMatchObject({ raceDistanceId: w.distanceIds[0], perPersonMinor: '70000' });
  });

  it('a mandatory extra whose pool is sold out: nothing can be booked → null', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0', extras: [{ unit: 'per_person', mandatory: true, amount: '1000', pool: true }] });
    expect((await priced(w.pkgId)).fromPrice).not.toBeNull();
    await soldOut(w.extraPoolIds[0]!);
    expect((await priced(w.pkgId)).fromPrice).toBeNull();
  });
});

describe('packages that show no from-price', () => {
  it('a demo race or a draft edition is not listed at all', async () => {
    // isDemo is fixed at creation (the demo seed's way) and the database never lets a demo race be published.
    const demo = await t.prisma.race.create({ data: { slug: slug('demo'), name: { 'en-AU': 'Demo' }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'Demo' }, isDemo: true } });
    expect((await anonymous(t).get(`/catalogue/races/${demo.slug}`)).status).toBe(404);
    await expect(sql(`UPDATE races SET status = 'published' WHERE id = $1::uuid`, demo.id)).rejects.toThrow();
    const b = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    await sql(`UPDATE race_editions SET status = 'draft' WHERE id = $1::uuid`, b.editionId);
    const page = await ok(anonymous(t).get(`/catalogue/races/${b.raceSlug}`), 'race');
    expect(page.editions).toEqual([]);
  });

  it('catalogue nulls a price the provider returns for a package its own read did not see open', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    await ok(setSale(admin, w.pkgId, 'closed'), 'closed');
    const real = (await fromPrices.forPackages([w.pkgId])).get(w.pkgId);
    expect(real).toEqual({ fromPrice: null, supporterFromPrice: null });
    const fake = { currency: 'AUD', perPersonMinor: '1', totalMinor: '2', travellers: 2, rooms: 1, occupancy: 2, roomOptionId: w.roomIds[0]!, hotelName: 'x', participationType: 'runner_own_entry' as const, raceDistanceId: null, priceVersionId: w.versionId, computedAt: new Date().toISOString() };
    const spy = vi.spyOn(t.app.get(PublicPackagePrices), 'forPackages').mockResolvedValue(new Map([[w.pkgId, { fromPrice: fake, supporterFromPrice: fake }]]));
    try {
      const page = await ok(anonymous(t).get(`/catalogue/races/${w.raceSlug}`), 'race');
      expect(page.editions[0].packages[0]).toMatchObject({ saleStatus: 'closed', fromPrice: null, supporterFromPrice: null });
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['waitlist', 'sold_out', 'closed'])('%s → null, through the race page too', async (status) => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry', 'supporter'], ownEntry: '0' });
    await ok(setSale(admin, w.pkgId, status), status);
    expect(await priced(w.pkgId)).toEqual({ fromPrice: null, supporterFromPrice: null });
    const page = await ok(anonymous(t).get(`/catalogue/races/${w.raceSlug}`), 'race');
    expect(page.editions[0].packages[0]).toMatchObject({ saleStatus: status, fromPrice: null, supporterFromPrice: null });
  });

  it('coming soon → null', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0', open: false });
    await ok(setSale(admin, w.pkgId, 'coming_soon'), 'coming soon');
    expect(await priced(w.pkgId)).toEqual({ fromPrice: null, supporterFromPrice: null });
  });

  it('departed: null from check-in day 00:00 in Brisbane, priced 1 ms before', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    expect((await priced(w.pkgId, new Date(`${daysFromToday(169)}T13:59:59.999Z`))).fromPrice).not.toBeNull();
    expect((await priced(w.pkgId, new Date(`${daysFromToday(169)}T14:00:00.000Z`))).fromPrice).toBeNull();
  });

  it('a past edition left open shows no from-price on its race page', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    await sql(`UPDATE packages SET "checkInDate" = CURRENT_DATE - 3, "checkOutDate" = CURRENT_DATE - 1, "balanceDueDate" = CURRENT_DATE - 30 WHERE id = $1::uuid`, w.pkgId);
    const page = await ok(anonymous(t).get(`/catalogue/races/${w.raceSlug}`), 'race');
    expect(page.editions[0].packages[0]).toMatchObject({ saleStatus: 'open', fromPrice: null, supporterFromPrice: null });
  });

  it('no deposit → null', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    await sql(`UPDATE packages SET "depositMode" = NULL, "depositAmountMinor" = NULL, "depositBps" = NULL WHERE id = $1::uuid`, w.pkgId);
    expect((await priced(w.pkgId)).fromPrice).toBeNull();
  });
});

describe('failures', () => {
  it('a stored rule the engine refuses: that package is null and logged with ids only; the race page still answers', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const rule = await createRule(admin, { scopeType: 'package', packageId: w.pkgId, kind: 'custom', appliesTo: 'subtotal' });
    await sql(`UPDATE price_rules SET conditions = '{"occupancies":[9]}'::jsonb WHERE id = $1::uuid`, rule.id);
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      expect(await priced(w.pkgId)).toEqual({ fromPrice: null, supporterFromPrice: null });
      expect(log).toHaveBeenCalledWith(`from-price unavailable for package ${w.pkgId}: rule_invalid rule ${rule.id}`);
      const page = await anonymous(t).get(`/catalogue/races/${w.raceSlug}`);
      expect(page.status).toBe(200);
      expect(page.body.editions[0].packages[0].fromPrice).toBeNull();
    } finally {
      log.mockRestore();
    }
  });

  it('a rule line above the limit drops the candidate (no from-price here) and is logged like the quote logs it', async () => {
    const w = await world({ rooms: [{ 1: '30000000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const rule = await createRule(admin, { scopeType: 'package', packageId: w.pkgId, kind: 'custom', direction: 'surcharge', valueBps: 100000, appliesTo: 'subtotal' });
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      expect((await priced(w.pkgId)).fromPrice).toBeNull();
      expect(log).toHaveBeenCalledWith(`from-price configuration error for package ${w.pkgId}: adjustment_above_limit rule ${rule.id}`);
    } finally {
      log.mockRestore();
    }
  });

  it('the provider failing as a whole (its transaction): the race page answers 200 without from prices, logged', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const spy = vi.spyOn(fromPrices, 'forPackages').mockRejectedValue(new Error('pool exhausted'));
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const page = await anonymous(t).get(`/catalogue/races/${w.raceSlug}`);
      expect(page.status).toBe(200);
      expect(page.body.editions[0].packages[0]).toMatchObject({ saleStatus: 'open', fromPrice: null, supporterFromPrice: null });
      expect(log).toHaveBeenCalledWith('public prices unavailable for 1 package(s): Error');
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });

  it('a package above the cap of configurations: null and logged, nothing priced', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const reader = t.app.get(PackagePricingReader);
    const real = reader.load.bind(reader);
    // 300 room options taking 1 to 4 people: 1200 configurations for runners, above MAX_FROM_PRICE_CANDIDATES (1000).
    const spy = vi.spyOn(reader, 'load').mockImplementation(async (tx, id) => {
      const v = await real(tx, id);
      return v && { ...v, rooms: Array.from({ length: 300 }, (_, i) => ({ id: `${w.roomIds[0]}-${i}`, minOccupancy: 1, maxOccupancy: 4 })) };
    });
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      expect((await fromPrices.forPackages([w.pkgId])).get(w.pkgId)).toEqual({ fromPrice: null, supporterFromPrice: null });
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`from-price unavailable for package ${w.pkgId}: from_price_candidates_exceeded`));
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });

  it('too many rules (rule_cap_exceeded): null and logged', async () => {
    const w = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const rule = await createRule(admin, { scopeType: 'package', packageId: w.pkgId, kind: 'custom', appliesTo: 'subtotal', valueBps: 0 });
    const cols = (await t.prisma.$queryRawUnsafe<Array<{ c: string }>>(`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'price_rules' AND column_name <> 'id'`)).map((r) => `"${r.c}"`).join(', ');
    await sql(`INSERT INTO price_rules (id, ${cols}) SELECT gen_random_uuid(), ${cols} FROM price_rules, generate_series(1, 150) WHERE id = $1::uuid`, rule.id);
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      expect((await priced(w.pkgId)).fromPrice).toBeNull();
      expect(log).toHaveBeenCalledWith(`from-price unavailable for package ${w.pkgId}: rule_cap_exceeded rule `);
    } finally {
      log.mockRestore();
      await sql(`UPDATE price_rules SET "archivedAt" = now() WHERE "packageId" = $1::uuid`, w.pkgId);
    }
  });

  it('an unexpected error: null and logged, other packages of the call still priced', async () => {
    const a = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const b = await world({ rooms: [{ 2: '30000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const reader = (fromPrices as unknown as { catalogue: { stockView: (tx: unknown, id: string) => Promise<unknown> } }).catalogue;
    const real = reader.stockView.bind(reader);
    const spy = vi.spyOn(reader, 'stockView').mockImplementation(async (tx, id) => {
      if (id === a.pkgId) throw new TypeError('boom');
      return real(tx, id);
    });
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const r = await fromPrices.forPackages([a.pkgId, b.pkgId]);
      expect(r.get(a.pkgId)).toEqual({ fromPrice: null, supporterFromPrice: null });
      expect(r.get(b.pkgId)!.fromPrice).toMatchObject({ perPersonMinor: '30000' });
      expect(log).toHaveBeenCalledWith(`from-price unavailable for package ${a.pkgId}: TypeError`);
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });
});

describe('cost', () => {
  /** Counts every call that reaches the database through the transaction client. */
  const counting = (tx: object) => {
    let calls = 0;
    const counted = (obj: object, fn: (...a: unknown[]) => unknown) => (...args: unknown[]) => {
      calls++;
      return fn.apply(obj, args);
    };
    const delegate = (d: object) => new Proxy(d, { get: (obj, prop) => { const v = Reflect.get(obj, prop); return typeof v === 'function' ? counted(obj, v as never) : v; } });
    const proxy = new Proxy(tx, {
      get(obj, prop) {
        const v = Reflect.get(obj, prop);
        if (typeof v === 'function') return counted(obj, v as never);
        if (typeof prop === 'string' && !prop.startsWith('_') && !prop.startsWith('$') && v && typeof v === 'object') return delegate(v as object);
        return v;
      },
    });
    return { tx: proxy, calls: () => calls };
  };

  it('the reads per package do not depend on the number of configurations', async () => {
    const small = await world({ rooms: [{ 2: '40000' }], kinds: ['runner_own_entry'], ownEntry: '0' });
    const big = await world({ rooms: [{ 1: '10000', 2: '11000', 3: '12000', 4: '13000' }, { 1: '20000', 2: '21000' }, { 1: '30000', 2: '31000', 3: '32000' }], kinds: ['runner_with_entry', 'supporter'], distances: ['1000', '2000', '3000'] });
    await soldOut(big.roomPoolIds[0]!);
    await soldOut(big.roomPoolIds[1]!);
    const count = async (pkgId: string) => t.prisma.$transaction(async (tx) => {
      const c = counting(tx);
      const r = await fromPrices.forPackageIn(c.tx as never, pkgId, new Date());
      return { calls: c.calls(), r };
    });
    const s = await count(small.pkgId);
    const b = await count(big.pkgId);
    expect(s.r.fromPrice).not.toBeNull();
    expect(b.r.fromPrice).toMatchObject({ roomOptionId: big.roomIds[2] });
    expect(b.calls).toBe(s.calls);
    expect(s.calls).toBeLessThanOrEqual(8);
  });
});

describe('public race page', () => {
  it('each package carries fromPrice and supporterFromPrice, amounts as strings; the public quote of that configuration has the same total', async () => {
    const w = await world({ rooms: [{ 1: '60000', 2: '40000' }], kinds: ['runner_with_entry', 'supporter'], distances: ['30000'], supporter: '2500' });
    const page = await ok(anonymous(t).get(`/catalogue/races/${w.raceSlug}`), 'race');
    const p = page.editions[0].packages[0];
    expect(Object.keys(p.fromPrice).sort()).toEqual(['computedAt', 'currency', 'hotelName', 'occupancy', 'participationType', 'perPersonMinor', 'priceVersionId', 'raceDistanceId', 'roomOptionId', 'rooms', 'totalMinor', 'travellers']);
    expect(p.fromPrice).toMatchObject({ perPersonMinor: '70000', totalMinor: '140000', occupancy: 2, participationType: 'runner_with_entry' });
    expect(p.supporterFromPrice).toMatchObject({ perPersonMinor: '42500', totalMinor: '85000', participationType: 'supporter' });
    const q = await t.http().post('/pricing/quotes').set(STATE_HEADERS).send(requestFor(w.pkgId, p.fromPrice));
    expect(q.status).toBe(200);
    expect(q.body.totalMinor).toBe(p.fromPrice.totalMinor);
  });
});

describe('race page limit per visitor', () => {
  it('visitor requests through the web proxy are limited per address; the web server\'s own reads are not', async () => {
    const path = `/catalogue/races/${slug('no-such-race')}`;
    for (let i = 0; i < 70; i++) expect((await t.http().get(path)).status).toBe(404);
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await t.http().get(path).set('x-mt-proxied', '1')).status);
    expect(statuses.slice(0, 60).every((s) => s === 404)).toBe(true);
    expect(statuses[60]).toBe(429);
    expect((await t.http().get(path)).status).toBe(404);
  });
});
