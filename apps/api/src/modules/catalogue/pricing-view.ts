import { Injectable } from '@nestjs/common';
import type { EditionStatus, SaleStatus } from '@mt/shared';
import { demandOf } from './inventory.service';
import type { DemandConfiguration } from './inventory.service';
import { effectiveSaleStatus, editionTakesSales } from './sellability';
import { fromDate } from './support';
import type { Tx } from './support';
import { packageVisibility } from './transitions';

/** What pricing needs to know about a package (plan 2.1, section 9). Read-only; amounts are bigint. */
export interface PackagePricingView {
  packageId: string;
  editionId: string;
  raceId: string;
  currency: string;
  /** Whether it can be sold (task 21.4): `closed` when its edition is called off or finished, whatever the package itself says. */
  saleStatus: SaleStatus;
  /** Its edition is called off or finished: a refusal says so with `edition_closed`. */
  editionClosed: boolean;
  /** The public website may show it: race published and not demo, edition not draft, package not draft (plan 6.1). */
  publiclyVisible: boolean;
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
  minTravellers: number;
  maxTravellers: number;
  maxExtraNightsBefore: number;
  maxExtraNightsAfter: number;
  deposit: { mode: 'per_person' | 'per_booking'; amountMinor: bigint } | { mode: 'percent'; bps: number } | null;
  rooms: Array<{ id: string; minOccupancy: number; maxOccupancy: number }>;
  participationTypes: Array<'runner_with_entry' | 'runner_own_entry' | 'supporter'>;
  entryDistanceIds: string[];
  /** Every distance of the race, offered or not (a rate may price one before it is offered). */
  raceDistanceIds: string[];
  extras: Array<{ id: string; pricingUnit: 'per_person' | 'per_booking'; availableTo: 'all' | 'runners' | 'supporters'; mandatory: boolean; maxPerBooking: number | null }>;
}

/**
 * Where every part of a package takes its places from and how many places each pool has left (task 17.4), read in one
 * statement so the from-price checks any number of configurations against one consistent view, in memory.
 */
export interface PackageStockView {
  rooms: ReadonlyMap<string, { poolId: string; hotelName: string }>;
  entries: ReadonlyMap<string, string>;
  extras: ReadonlyMap<string, string | null>;
  remaining: ReadonlyMap<string, number>;
}

/**
 * The places a booking of this configuration would hold, pool by pool (the same demand bookings hold: demandOf), or null
 * when a part of it is not in the package.
 */
export function stockDemand(configuration: DemandConfiguration, stock: PackageStockView): Array<{ poolId: string; quantity: number }> | null {
  return demandOf(configuration, (kind, ref) =>
    kind === 'room' ? stock.rooms.get(ref)?.poolId : kind === 'entry' ? stock.entries.get(ref) : stock.extras.get(ref));
}

/** The catalogue's read-only door for pricing, so pricing never reads catalogue tables itself (plan 3.1). */
@Injectable()
export class PackagePricingReader {
  /** The package as it is inside `tx`, or null if it does not exist or is deleted. */
  async load(tx: Tx, packageId: string): Promise<PackagePricingView | null> {
    const p = await tx.package.findFirst({
      where: { id: packageId, deletedAt: null, edition: { race: { deletedAt: null } } },
      include: {
        edition: { select: { id: true, status: true, raceId: true, race: { select: { status: true, isDemo: true, distances: { select: { id: true }, orderBy: { id: 'asc' } } } } } },
        participationOptions: { where: { enabled: true }, orderBy: { type: 'asc' } },
        entryOptions: { orderBy: { raceDistanceId: 'asc' } },
        hotels: { include: { rooms: { orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' } },
        extras: { where: { deletedAt: null }, orderBy: { id: 'asc' } },
      },
    });
    if (!p) return null;
    const deposit: PackagePricingView['deposit'] =
      p.depositMode === null ? null
        : p.depositMode === 'percent' ? { mode: 'percent', bps: p.depositBps! }
          : { mode: p.depositMode, amountMinor: p.depositAmountMinor! };
    return {
      packageId: p.id,
      editionId: p.editionId,
      raceId: p.edition.raceId,
      currency: p.currency,
      saleStatus: effectiveSaleStatus(p.edition.status as EditionStatus, p.saleStatus as SaleStatus),
      editionClosed: !editionTakesSales(p.edition.status as EditionStatus),
      publiclyVisible: packageVisibility({ raceStatus: p.edition.race.status, isDemo: p.edition.race.isDemo, editionStatus: p.edition.status, saleStatus: p.saleStatus }).visible,
      checkInDate: fromDate(p.checkInDate)!,
      checkOutDate: fromDate(p.checkOutDate)!,
      balanceDueDate: fromDate(p.balanceDueDate)!,
      minTravellers: p.minTravellers,
      maxTravellers: p.maxTravellers,
      maxExtraNightsBefore: p.maxExtraNightsBefore,
      maxExtraNightsAfter: p.maxExtraNightsAfter,
      deposit,
      rooms: p.hotels.flatMap((h) => h.rooms.map((r) => ({ id: r.id, minOccupancy: r.minOccupancy, maxOccupancy: r.maxOccupancy }))),
      participationTypes: p.participationOptions.map((o) => o.type),
      entryDistanceIds: p.entryOptions.map((e) => e.raceDistanceId),
      raceDistanceIds: p.edition.race.distances.map((d) => d.id),
      extras: p.extras.map((e) => ({ id: e.id, pricingUnit: e.pricingUnit, availableTo: e.availableTo, mandatory: e.mandatory, maxPerBooking: e.maxPerBooking })),
    };
  }

  /** Task 17.4: the package's rooms (with their hotel's name), entry options and live extras, their pools and what each pool has left. One statement. */
  async stockView(tx: Tx, packageId: string): Promise<PackageStockView> {
    const rows = await tx.$queryRaw<Array<{ kind: 'room' | 'entry' | 'extra'; ref: string; poolId: string | null; remaining: number | null; hotelName: string | null }>>`
      SELECT 'room' AS kind, r.id::text AS ref, r."roomPoolId"::text AS "poolId", (p.capacity - p.consumed)::int AS remaining, ho.name AS "hotelName"
        FROM room_options r JOIN package_hotels h ON h.id = r."packageHotelId" JOIN hotels ho ON ho.id = h."hotelId" JOIN inventory_pools p ON p.id = r."roomPoolId"
       WHERE h."packageId" = ${packageId}::uuid
      UNION ALL
      SELECT 'entry', e."raceDistanceId"::text, e."entryPoolId"::text, (p.capacity - p.consumed)::int, NULL
        FROM package_entry_options e JOIN inventory_pools p ON p.id = e."entryPoolId"
       WHERE e."packageId" = ${packageId}::uuid
      UNION ALL
      SELECT 'extra', x.id::text, x."poolId"::text, (p.capacity - p.consumed)::int, NULL
        FROM extras x LEFT JOIN inventory_pools p ON p.id = x."poolId"
       WHERE x."packageId" = ${packageId}::uuid AND x."deletedAt" IS NULL`;
    const rooms = new Map<string, { poolId: string; hotelName: string }>();
    const entries = new Map<string, string>();
    const extras = new Map<string, string | null>();
    const remaining = new Map<string, number>();
    for (const r of rows) {
      if (r.poolId !== null && r.remaining !== null) remaining.set(r.poolId, r.remaining);
      if (r.kind === 'room') rooms.set(r.ref, { poolId: r.poolId!, hotelName: r.hotelName ?? '' });
      else if (r.kind === 'entry') entries.set(r.ref, r.poolId!);
      else extras.set(r.ref, r.poolId);
    }
    return { rooms, entries, extras, remaining };
  }

  /** The currencies of the edition's packages that are not deleted, or null if the edition does not exist (plan 2.2, section 3). */
  async editionCurrencies(tx: Tx, editionId: string): Promise<string[] | null> {
    const e = await tx.raceEdition.findFirst({
      where: { id: editionId, race: { deletedAt: null } },
      select: { packages: { where: { deletedAt: null }, select: { currency: true } } },
    });
    return e ? [...new Set(e.packages.map((p) => p.currency))].sort() : null;
  }
}
