import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../platform/database/prisma.service';
import { MAX_QUOTE_ROOMS } from '@mt/shared';
import { NO_PUBLIC_PRICE, PackagePricingReader, stockDemand } from '../catalogue';
import type { PackageStockView, PublicFromPrice, PublicPackagePrice } from '../catalogue';
import type { PricedConfiguration } from './engine';
import { rulesForPackage } from './adjustments';
import { BUSINESS_TIME_ZONE, INTERNAL_CODES, PricingError, calendarDateIn, displayShareCeil, price } from './engine';
import type { CatalogueView, EngineRequest, ParticipationType, PriceBreakdown, RatesView, RuleInput } from './engine';
import { engineView, loadRates, versionInForce } from './rates';

/**
 * The "from" price of a package (task 17.4, plan docs/plans/17.4-from-price.md). The engine prices every minimal party
 * in identical rooms, with the version in force and the automatic rules at `now`, no promo code, no extra nights and no
 * optional extra (mandatory ones are added by the engine as in any quote); the cheapest per head that can hold its stock
 * now wins. Nothing here computes an amount: totals come from `price`, the share from `displayShareCeil`.
 */

export const RUNNER_KINDS: readonly ParticipationType[] = ['runner_with_entry', 'runner_own_entry'];
export const SUPPORTER_KINDS: readonly ParticipationType[] = ['supporter'];
const KIND_ORDER: Record<ParticipationType, number> = { runner_with_entry: 0, runner_own_entry: 1, supporter: 2 };

/**
 * Hard cap on the configurations tried for one package and one audience (code review 17.4, round 1): rooms × occupancies ×
 * kinds × distances. A real package is far below it (10 rooms × 4 × 12 distances = 480); above it the package shows no
 * from-price and the fact is logged, so a catalogue mistake cannot make a public page expensive.
 */
export const MAX_FROM_PRICE_CANDIDATES = 1000;

export interface Candidate {
  request: EngineRequest;
  roomOptionId: string;
  occupancy: number;
  rooms: number;
  travellers: number;
  participationType: ParticipationType;
  raceDistanceId: string | null;
}

/**
 * Every minimal party in identical rooms (plan, D3): each room option, each occupancy it takes (1 to 4), each kind of
 * traveller among `kinds` that the package offers (runners with an entry: each distance with an entry option), and the
 * fewest rooms of that option that reach the package's minimum of travellers; none above its maximum.
 */
export function candidates(view: CatalogueView, kinds: readonly ParticipationType[]): Candidate[] {
  const out: Candidate[] = [];
  const offered = view.participationTypes.filter((k) => kinds.includes(k));
  for (const room of view.rooms) {
    for (let k = Math.max(1, room.minOccupancy); k <= Math.min(4, room.maxOccupancy); k++) {
      let m = 1;
      while (m * k < view.minTravellers) m++;
      // A party above the package's maximum, or needing more rooms than one quote takes, cannot be booked.
      if (m * k > view.maxTravellers || m > MAX_QUOTE_ROOMS) continue;
      for (const kind of offered) {
        const distances: Array<string | null> = kind === 'runner_with_entry' ? [...view.entryDistanceIds] : [null];
        for (const d of distances) {
          const traveller = d === null ? { participationType: kind } : { participationType: kind, raceDistanceId: d };
          if (out.length >= MAX_FROM_PRICE_CANDIDATES) throw new PricingError('from_price_candidates_exceeded', 'Too many configurations to try for a from-price', { packageId: view.packageId });
          out.push({
            request: { rooms: Array.from({ length: m }, () => ({ roomOptionId: room.id, travellers: Array.from({ length: k }, () => ({ ...traveller })) })), extraNightsBefore: 0, extraNightsAfter: 0, extras: [] },
            roomOptionId: room.id, occupancy: k, rooms: m, travellers: m * k, participationType: kind, raceDistanceId: d,
          });
        }
      }
    }
  }
  return out;
}

/**
 * What an engine failure means for the from-price, in the order the quote's `pricingErrorToHttp` reads them:
 * `drop` = this configuration cannot be sold (it is the caller's shape or a price that is missing for it), try the others;
 * `fail` = the package's setup or the engine is broken (a stored rule, too many rules, an internal invariant), so the
 * package shows no from-price at all and the error is logged.
 */
export function classifyFailure(e: unknown): 'drop' | 'fail' {
  if (!(e instanceof PricingError)) return 'fail';
  if (INTERNAL_CODES.has(e.code)) return 'fail';
  if (e.code === 'adjustment_above_limit') return 'drop';
  if (e.details.origin === 'rule' || e.code === 'rule_cap_exceeded') return 'fail';
  return 'drop';
}

export interface PricedCandidate {
  candidate: Candidate;
  breakdown: PriceBreakdown;
  perPersonMinor: bigint;
}

/** Winner order (plan, D4): lowest share, then fewer travellers, lower occupancy, kind, distance, room. Deterministic. */
export function compareCandidates(a: PricedCandidate, b: PricedCandidate): number {
  if (a.perPersonMinor !== b.perPersonMinor) return a.perPersonMinor < b.perPersonMinor ? -1 : 1;
  const x = a.candidate;
  const y = b.candidate;
  if (x.travellers !== y.travellers) return x.travellers - y.travellers;
  if (x.occupancy !== y.occupancy) return x.occupancy - y.occupancy;
  if (x.participationType !== y.participationType) return KIND_ORDER[x.participationType] - KIND_ORDER[y.participationType];
  const dx = x.raceDistanceId ?? '';
  const dy = y.raceDistanceId ?? '';
  if (dx !== dy) return dx < dy ? -1 : 1;
  return x.roomOptionId < y.roomOptionId ? -1 : x.roomOptionId > y.roomOptionId ? 1 : 0;
}

/**
 * Prices every candidate; drops the ones that cannot be sold (each reported to `onDrop`, so the service can log what the
 * quote logs); throws when the package itself cannot be priced.
 */
export function priceCandidates(list: readonly Candidate[], view: CatalogueView, rates: RatesView, rules: readonly RuleInput[], now: Date, onDrop: (e: PricingError) => void = () => undefined): PricedCandidate[] {
  const out: PricedCandidate[] = [];
  for (const candidate of list) {
    let breakdown: PriceBreakdown;
    try {
      breakdown = price(candidate.request, view, rates, rules, null, now);
    } catch (e) {
      if (classifyFailure(e) === 'drop') {
        onDrop(e as PricingError);
        continue;
      }
      throw e;
    }
    out.push({ candidate, breakdown, perPersonMinor: displayShareCeil(breakdown.totalMinor, candidate.travellers) });
  }
  return out;
}

/** The cheapest priced candidate whose stock a booking could hold now (plan, D6), or null. */
export function pickFromPrice(priced: readonly PricedCandidate[], fits: (p: PricedCandidate) => boolean): PricedCandidate | null {
  for (const p of [...priced].sort(compareCandidates)) if (fits(p)) return p;
  return null;
}

/**
 * A booking of this configuration could be made now by one new customer: every pool holds what it needs (rooms, entries,
 * mandatory extras with a pool; demandOf) and the places are within the per-customer limit of booking requests
 * (`maxHeldPlacesPerCustomer`, too_many_places_held), when one is known.
 */
export function bookableNow(configuration: PricedConfiguration, stock: PackageStockView, maxPlaces: number | null): boolean {
  const demand = stockDemand(configuration, stock);
  if (demand === null) return false;
  if (!demand.every((d) => (stock.remaining.get(d.poolId) ?? 0) >= d.quantity)) return false;
  return maxPlaces === null || demand.reduce((n, d) => n + d.quantity, 0) <= maxPlaces;
}

export function toPublicFromPrice(p: PricedCandidate, stock: PackageStockView): PublicFromPrice {
  const c = p.candidate;
  return {
    currency: p.breakdown.currency, perPersonMinor: p.perPersonMinor.toString(), totalMinor: p.breakdown.totalMinor.toString(),
    travellers: c.travellers, rooms: c.rooms, occupancy: c.occupancy, roomOptionId: c.roomOptionId, hotelName: stock.rooms.get(c.roomOptionId)?.hotelName ?? '',
    participationType: c.participationType, raceDistanceId: c.raceDistanceId, priceVersionId: p.breakdown.priceVersionId, computedAt: p.breakdown.computedAt,
  };
}

type Tx = Prisma.TransactionClient;

/**
 * Limits other modules own that decide whether a configuration can be booked (code review 17.4, round 1). Bookings
 * registers its per-customer limit of held places at start-up, so pricing never imports bookings. None registered: no
 * limit is applied.
 */
@Injectable()
export class FromPriceLimits {
  private maxPlacesReader: (() => Promise<number>) | null = null;

  registerMaxHeldPlaces(reader: () => Promise<number>): void {
    if (this.maxPlacesReader) throw new PricingError('from_price_limit_duplicate', 'A held-places limit is already registered');
    this.maxPlacesReader = reader;
  }

  maxHeldPlaces(): Promise<number | null> {
    return this.maxPlacesReader ? this.maxPlacesReader() : Promise.resolve(null);
  }
}

@Injectable()
export class FromPriceService {
  private readonly logger = new Logger('Pricing');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PackagePricingReader) private readonly catalogue: PackagePricingReader,
    @Inject(FromPriceLimits) private readonly limits: FromPriceLimits,
  ) {}

  /** The from-prices of these packages, in one read-only snapshot, at the server clock (or `now` in tests). */
  async forPackages(packageIds: readonly string[], now: Date = new Date()): Promise<Map<string, PublicPackagePrice>> {
    const maxPlaces = await this.limits.maxHeldPlaces();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const out = new Map<string, PublicPackagePrice>();
      for (const id of packageIds) out.set(id, await this.forPackageIn(tx, id, now, maxPlaces));
      return out;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /**
   * One package. Its reads are fixed whatever the number of configurations (plan, review point 5): the catalogue view,
   * the version in force, its rates, the rules, and one stock statement; everything else is in memory. Never throws: a
   * package that cannot be priced has no from-price, and why is logged with ids and codes only.
   */
  async forPackageIn(tx: Tx, packageId: string, now: Date, maxPlaces: number | null = null): Promise<PublicPackagePrice> {
    try {
      const view = await this.catalogue.load(tx, packageId);
      if (!view || !view.publiclyVisible || view.saleStatus !== 'open' || !view.deposit) return NO_PUBLIC_PRICE;
      // Departed (the booking request's own test, package_departed): nothing closes an open package by itself.
      if (view.checkInDate <= calendarDateIn(now, BUSINESS_TIME_ZONE)) return NO_PUBLIC_PRICE;
      const version = await versionInForce(tx, packageId, now);
      if (!version) return NO_PUBLIC_PRICE;
      const rates = await loadRates(tx, version.id, version.currency);
      const rules = await rulesForPackage(tx, view.packageId, view.editionId);
      const stock = await this.catalogue.stockView(tx, packageId);
      const engine = engineView(view);
      const logged = new Set<string>();
      // A rule line above the limit is logged like the quote logs it (quote.service), once per rule; the candidate is dropped.
      const onDrop = (e: PricingError) => {
        const key = `${e.code}:${String(e.details.id ?? '')}`;
        if (e.code !== 'adjustment_above_limit' || logged.has(key)) return;
        logged.add(key);
        this.logger.error(`from-price configuration error for package ${packageId}: ${e.code} ${String(e.details.origin ?? '')} ${String(e.details.id ?? '')}`);
      };
      const best = (kinds: readonly ParticipationType[]) => {
        const winner = pickFromPrice(priceCandidates(candidates(engine, kinds), engine, rates, rules, now, onDrop), (p) => bookableNow(p.breakdown.configuration, stock, maxPlaces));
        return winner ? toPublicFromPrice(winner, stock) : null;
      };
      return { fromPrice: best(RUNNER_KINDS), supporterFromPrice: view.participationTypes.includes('supporter') ? best(SUPPORTER_KINDS) : null };
    } catch (e) {
      const code = e instanceof PricingError ? `${e.code} ${String(e.details.origin ?? '')} ${String(e.details.id ?? '')}` : e instanceof Error ? e.name : 'unknown';
      this.logger.error(`from-price unavailable for package ${packageId}: ${code}`);
      return NO_PUBLIC_PRICE;
    }
  }
}
