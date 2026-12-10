// Task 17.4: the pure parts of the from-price (plan docs/plans/17.4-from-price.md): which configurations are tried, how
// an engine failure is classified, the winner order and the display share.
import { describe, expect, it } from 'vitest';
import { MAX_FROM_PRICE_CANDIDATES, RUNNER_KINDS, SUPPORTER_KINDS, bookableNow, candidates, classifyFailure, pickFromPrice, priceCandidates } from '../../../src/modules/pricing/from-price';
import type { PackageStockView } from '../../../src/modules/catalogue';
import { PricingError, displayShareCeil, price } from '../../../src/modules/pricing/engine';
import { NOW, RATES, VIEW, rule } from './engine/fixture';

describe('candidates: minimal parties in identical rooms', () => {
  it('each room, each occupancy it takes, each offered kind among the asked ones, each distance for runners with an entry', () => {
    const list = candidates(VIEW, RUNNER_KINDS);
    // Occupancies: single 1, double 1–2, triple 3, quad 2–4 = 7; kinds: with entry × 2 distances + own entry = 3.
    expect(list).toHaveLength(21);
    expect(list.every((c) => c.participationType !== 'supporter' && c.rooms === 1 && c.travellers === c.occupancy)).toBe(true);
    expect(list.every((c) => c.request.extras.length === 0 && c.request.extraNightsBefore === 0 && c.request.extraNightsAfter === 0)).toBe(true);
    const own = list.find((c) => c.participationType === 'runner_own_entry')!;
    expect(own.request.rooms[0]!.travellers[0]).toEqual({ participationType: 'runner_own_entry' });
    expect(candidates(VIEW, SUPPORTER_KINDS)).toHaveLength(7);
  });

  it('a kind the package does not offer is never tried', () => {
    expect(candidates({ ...VIEW, participationTypes: ['supporter'] }, RUNNER_KINDS)).toEqual([]);
  });

  it('the fewest rooms that reach the minimum, never above the maximum; occupancies above 4 are not tried', () => {
    const view = { ...VIEW, minTravellers: 3, maxTravellers: 4, rooms: [{ id: 'double', minOccupancy: 1, maxOccupancy: 2 }, { id: 'dorm', minOccupancy: 3, maxOccupancy: 6 }], participationTypes: ['runner_own_entry' as const] };
    const shape = candidates(view, RUNNER_KINDS).map((c) => [c.roomOptionId, c.occupancy, c.rooms, c.travellers]);
    // double × 1: 3 rooms (3 people); double × 2: 2 rooms (4); dorm 3 and 4: one room; dorm 5, 6 not tried.
    expect(shape).toEqual([['double', 1, 3, 3], ['double', 2, 2, 4], ['dorm', 3, 1, 3], ['dorm', 4, 1, 4]]);
  });
});

describe('limits of what can be booked', () => {
  it('no party needs more rooms than one quote takes (MAX_QUOTE_ROOMS = 20)', () => {
    const view = { ...VIEW, minTravellers: 21, maxTravellers: 21, rooms: [{ id: 'single', minOccupancy: 1, maxOccupancy: 1 }, { id: 'double', minOccupancy: 2, maxOccupancy: 2 }], participationTypes: ['runner_own_entry' as const] };
    expect(candidates(view, RUNNER_KINDS).map((c) => [c.roomOptionId, c.rooms])).toEqual([]);
    const twenty = { ...view, minTravellers: 20, maxTravellers: 21 };
    expect(candidates(twenty, RUNNER_KINDS).map((c) => [c.roomOptionId, c.rooms])).toEqual([['single', 20], ['double', 10]]);
  });

  it('above the hard cap of configurations the package fails (null and logged by the service)', () => {
    const many = { ...VIEW, rooms: Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, minOccupancy: 1, maxOccupancy: 4 })), entryDistanceIds: Array.from({ length: 3 }, (_, i) => `d${i}`) };
    expect(() => candidates(many, RUNNER_KINDS)).toThrow(expect.objectContaining({ code: 'from_price_candidates_exceeded' }));
    expect(MAX_FROM_PRICE_CANDIDATES).toBe(1000);
  });

  const stock = (remaining: Record<string, number>): PackageStockView => ({
    rooms: new Map([['double', { poolId: 'rooms', hotelName: 'H' }]]), entries: new Map([['marathon', 'entries']]), extras: new Map([['transfer', null]]), remaining: new Map(Object.entries(remaining)),
  });
  const config = (travellers: number) => ({ packageId: 'pkg', extraNightsBefore: 0, extraNightsAfter: 0, extras: [{ extraId: 'transfer', travellerSlots: [], quantity: 1 }], rooms: [{ roomOptionId: 'double', occupancy: travellers, travellers: Array.from({ length: travellers }, (_, i) => ({ slot: i + 1, participationType: 'runner_with_entry' as const, raceDistanceId: 'marathon' })) }] });

  it.each<[string, Record<string, number>, number | null, boolean]>([
    ['enough of everything, no limit', { rooms: 1, entries: 2 }, null, true],
    ['places within the limit (1 room + 2 entries = 3)', { rooms: 1, entries: 2 }, 3, true],
    ['places above the limit', { rooms: 1, entries: 2 }, 2, false],
    ['an entry pool short by one', { rooms: 1, entries: 1 }, null, false],
    ['the room pool empty', { rooms: 0, entries: 5 }, null, false],
  ])('bookableNow: %s', (_n, remaining, max, want) => expect(bookableNow(config(2), stock(remaining), max)).toBe(want));

  it('bookableNow: a part no longer in the package is not bookable', () => {
    expect(bookableNow({ ...config(1), extras: [{ extraId: 'gone', travellerSlots: [], quantity: 1 }] }, stock({ rooms: 5, entries: 5 }), null)).toBe(false);
  });
});

describe('classifyFailure, in the order of the quote (pricingErrorToHttp)', () => {
  it.each<[string, unknown, 'drop' | 'fail']>([
    ['occupancy out of range', new PricingError('occupancy_out_of_range', 'x'), 'drop'],
    ['travellers out of range', new PricingError('travellers_out_of_range', 'x'), 'drop'],
    ['extra quantity', new PricingError('extra_quantity_invalid', 'x'), 'drop'],
    ['rate missing', new PricingError('rate_missing', 'x'), 'drop'],
    ['line above the limit from a rule', new PricingError('adjustment_above_limit', 'x', { origin: 'rule', id: 'r' }), 'drop'],
    ['a stored rule the engine refuses', new PricingError('rule_invalid', 'x', { origin: 'rule', id: 'r' }), 'fail'],
    ['a rule in another currency', new PricingError('currency_mismatch', 'x', { origin: 'rule', id: 'r' }), 'fail'],
    ['too many rules', new PricingError('rule_cap_exceeded', 'x', { origin: 'rule' }), 'fail'],
    ['internal: total inconsistent', new PricingError('total_inconsistent', 'x'), 'fail'],
    ['internal: rounding', new PricingError('rounding_invalid', 'x'), 'fail'],
    ['not a pricing error', new TypeError('x'), 'fail'],
  ])('%s → %s', (_n, e, want) => expect(classifyFailure(e)).toBe(want));
});

describe('priceCandidates and pickFromPrice', () => {
  it('each figure is the engine total of its configuration; the cheapest share wins', () => {
    const priced = priceCandidates(candidates(VIEW, RUNNER_KINDS), VIEW, RATES, [], NOW);
    for (const p of priced) expect(p.breakdown.totalMinor).toBe(price(p.candidate.request, VIEW, RATES, [], null, NOW).totalMinor);
    const best = pickFromPrice(priced, () => true)!;
    // Quad for four with their own entry: 4 × (35 000 + 5 000) + mandatory transfer 5 000 = 165 000; 41 250 each.
    expect([best.candidate.roomOptionId, best.candidate.occupancy, best.candidate.participationType, best.breakdown.totalMinor, best.perPersonMinor]).toEqual(['quad', 4, 'runner_own_entry', 165_000n, 41_250n]);
  });

  it('a candidate the engine refuses for its own shape (a missing rate) is dropped, the others stay', () => {
    const rates = { ...RATES, roomRates: RATES.roomRates.filter((r) => !(r.roomOptionId === 'quad' && r.occupancy === 4)) };
    const priced = priceCandidates(candidates(VIEW, RUNNER_KINDS), VIEW, rates, [], NOW);
    expect(priced).toHaveLength(18);
    expect(priced.some((p) => p.candidate.roomOptionId === 'quad' && p.candidate.occupancy === 4)).toBe(false);
  });

  it('dropped candidates are reported, so the service can log a rule line above the limit', () => {
    const rates = { ...RATES, roomRates: RATES.roomRates.map((r) => ({ ...r, pricePerPersonMinor: 30_000_000n })) };
    const huge = rule({ direction: 'surcharge', valueBps: 100_000, appliesTo: 'subtotal' });
    const drops: string[] = [];
    const priced = priceCandidates(candidates(VIEW, RUNNER_KINDS), VIEW, rates, [huge], NOW, (e) => drops.push(e.code));
    expect(priced).toEqual([]);
    expect(new Set(drops)).toEqual(new Set(['adjustment_above_limit']));
  });

  it('a stored rule the engine refuses makes the whole package fail', () => {
    const bad = rule({ conditions: { occupancies: [9] } });
    expect(() => priceCandidates(candidates(VIEW, RUNNER_KINDS), VIEW, RATES, [bad], NOW)).toThrow(PricingError);
  });

  it('the winner is the cheapest that fits; none fits → null', () => {
    const priced = priceCandidates(candidates(VIEW, RUNNER_KINDS), VIEW, RATES, [], NOW);
    const noQuad = pickFromPrice(priced, (p) => p.candidate.roomOptionId !== 'quad')!;
    expect([noQuad.candidate.roomOptionId, noQuad.candidate.participationType]).toEqual(['triple', 'runner_own_entry']);
    expect(pickFromPrice(priced, () => false)).toBeNull();
  });

  it('ties: fewer travellers, then lower occupancy, then kind, distance and room', () => {
    const view = { ...VIEW, extras: [], rooms: [{ id: 'b', minOccupancy: 1, maxOccupancy: 2 }, { id: 'a', minOccupancy: 1, maxOccupancy: 1 }], participationTypes: ['runner_with_entry' as const, 'runner_own_entry' as const] };
    const flat = (id: string, o: number) => ({ roomOptionId: id, occupancy: o, pricePerPersonMinor: 10_000n, extraNightPerPersonMinor: 1n, currency: 'AUD' });
    const rates = { ...RATES, roomRates: [flat('a', 1), flat('b', 1), flat('b', 2)], participationRates: RATES.participationRates.map((r) => ({ ...r, amountPerPersonMinor: 0n })), extraRates: [] };
    const best = pickFromPrice(priceCandidates(candidates(view, RUNNER_KINDS), view, rates, [], NOW), () => true)!;
    expect([best.candidate.roomOptionId, best.candidate.occupancy, best.candidate.participationType, best.candidate.raceDistanceId]).toEqual(['a', 1, 'runner_with_entry', 'half']);
  });
});

describe('displayShareCeil (display only)', () => {
  it('share × travellers is never below the total and less than one minor unit per traveller above it', () => {
    let seed = 17;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648);
    for (let i = 0; i < 2000; i++) {
      const total = BigInt(next()) * BigInt(next() % 1000);
      const n = (next() % 8) + 1;
      const share = displayShareCeil(total, n);
      expect(share * BigInt(n) >= total).toBe(true);
      expect(share * BigInt(n) - total < BigInt(n)).toBe(true);
    }
  });

  it.each<[bigint, number, bigint]>([[10_000n, 3, 3_334n], [10_001n, 2, 5_001n], [9_999n, 3, 3_333n], [0n, 4, 0n], [130_000n, 3, 43_334n]])('%s / %i → %s', (total, n, want) => expect(displayShareCeil(total, n)).toBe(want));

  it.each<[string, () => unknown]>([['no travellers', () => displayShareCeil(1n, 0)], ['fractional travellers', () => displayShareCeil(1n, 1.5)], ['negative total', () => displayShareCeil(-1n, 1)]])('%s is refused', (_n, f) => expect(f).toThrow(PricingError));
});
