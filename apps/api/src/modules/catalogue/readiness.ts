import { Inject, Injectable } from '@nestjs/common';
import type { EditionStatus, PackageSetupStep, ReadinessItem, ReadinessStepState, SaleStatus } from '@mt/shared';
import { PackageOpenGates, type GatedPackage, type OpenGateResult } from './open-gates';
import { EDITION_CLOSED, editionTakesSales } from './sellability';
import { LIVE_SALE_STATUSES } from './transitions';
import type { Tx } from './support';

/**
 * Task 16.3 (plan docs/plans/16.3-package-setup-steps.md): what a package lacks before it can open for booking. The same
 * rule answers GET /admin/catalogue/packages/:id/readiness and guards the move to `open`, so the checklist the panel shows
 * and what the API enforces cannot diverge.
 */

/** What the rule reads about a package: ids, flags and capacities only, never an amount. */
export interface ReadinessFacts {
  saleStatus: SaleStatus;
  isDemo: boolean;
  /** Task 21.4: its edition is called off or finished. */
  editionClosed: boolean;
  hasDeposit: boolean;
  participationTypes: string[];
  /** Capacity of each entry option's stock. */
  entryCapacities: number[];
  /** Capacity of each room's stock (every room of every hotel). */
  roomCapacities: number[];
}

export interface Readiness {
  ready: boolean;
  missing: ReadinessItem[];
  steps: Record<PackageSetupStep, ReadinessStepState>;
}

const item = (code: string, step: PackageSetupStep, message: string): ReadinessItem => ({ code, step, message });

/**
 * The rule itself, pure. Items come in evaluation order, which is also the code the open transition answers with: the
 * deposit and the pricing gates first, as before this task, then what 16.3 adds. "Stock with capacity" means at least one
 * usable pool, so one sold-out room type never blocks reopening.
 */
export function evaluateReadiness(facts: ReadinessFacts, gateFailures: ReadonlyArray<NonNullable<OpenGateResult>>): Readiness {
  const missing: ReadinessItem[] = [];
  if (facts.editionClosed) missing.push(item(EDITION_CLOSED, 'publish', 'Bookings for this race are closed'));
  if (facts.isDemo) missing.push(item('demo_cannot_be_published', 'publish', 'Demo data cannot be published'));
  if (!facts.hasDeposit) missing.push(item('deposit_not_configured', 'deposit', 'Set the deposit before opening the package'));
  for (const g of gateFailures) missing.push(item(g.code, 'prices', g.message));
  if (facts.participationTypes.length === 0) missing.push(item('no_participation', 'details', 'Choose who can book this package'));
  const entriesOffered = facts.participationTypes.includes('runner_with_entry');
  if (entriesOffered) {
    if (facts.entryCapacities.length === 0) missing.push(item('entries_missing', 'entries', 'Add a race entry: the package offers runners with their entry included'));
    else if (!facts.entryCapacities.some((c) => c > 0)) missing.push(item('entry_stock_empty', 'entries', 'Give the race entries some stock'));
  }
  if (facts.roomCapacities.length === 0) missing.push(item('no_room', 'hotels', 'Add a hotel with at least one room'));
  else if (!facts.roomCapacities.some((c) => c > 0)) missing.push(item('room_stock_empty', 'hotels', 'Give the rooms some stock'));

  const lacks = (step: PackageSetupStep) => missing.some((m) => m.step === step);
  const done = (step: PackageSetupStep): ReadinessStepState => (lacks(step) ? 'todo' : 'done');
  return {
    ready: missing.length === 0,
    missing,
    steps: {
      details: done('details'),
      entries: entriesOffered ? done('entries') : 'not_needed',
      hotels: done('hotels'),
      extras: 'optional',
      prices: done('prices'),
      deposit: done('deposit'),
      publish: LIVE_SALE_STATUSES.includes(facts.saleStatus) && !facts.editionClosed ? 'done' : 'todo',
    },
  };
}

/**
 * Reads the facts in the caller's transaction. Pools are read FOR SHARE, so a capacity change waits for an opening. Task 19.5:
 * the go-live checklist only shows the result, so it reads with `lock: false` (no row lock, nothing waits for it); the open
 * gate keeps the default.
 */
export async function loadReadinessFacts(tx: Tx, packageId: string, opts: { lock?: boolean } = {}): Promise<(ReadinessFacts & GatedPackage) | null> {
  const p = await tx.package.findFirst({
    where: { id: packageId, deletedAt: null, edition: { race: { deletedAt: null } } },
    select: {
      id: true, editionId: true, currency: true, saleStatus: true, depositMode: true,
      edition: { select: { status: true, race: { select: { isDemo: true } } } },
      participationOptions: { where: { enabled: true }, select: { type: true }, orderBy: { type: 'asc' } },
      entryOptions: { select: { entryPoolId: true } },
      hotels: { select: { rooms: { select: { roomPoolId: true } } } },
    },
  });
  if (!p) return null;
  const entryPools = p.entryOptions.map((o) => o.entryPoolId);
  const roomPools = p.hotels.flatMap((h) => h.rooms.map((r) => r.roomPoolId));
  const ids = [...new Set([...entryPools, ...roomPools])];
  const rows = ids.length === 0 ? []
    : opts.lock === false
      ? await tx.$queryRaw<Array<{ id: string; capacity: number }>>`SELECT id::text AS id, capacity FROM inventory_pools WHERE id = ANY(${ids}::uuid[]) ORDER BY id`
      : await tx.$queryRaw<Array<{ id: string; capacity: number }>>`SELECT id::text AS id, capacity FROM inventory_pools WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
  const capacity = new Map(rows.map((r) => [r.id, Number(r.capacity)]));
  return {
    id: p.id, editionId: p.editionId, currency: p.currency,
    saleStatus: p.saleStatus as SaleStatus,
    isDemo: p.edition.race.isDemo,
    editionClosed: !editionTakesSales(p.edition.status as EditionStatus),
    hasDeposit: p.depositMode !== null,
    participationTypes: p.participationOptions.map((o) => o.type),
    entryCapacities: entryPools.map((id) => capacity.get(id) ?? 0),
    roomCapacities: roomPools.map((id) => capacity.get(id) ?? 0),
  };
}

/** The readiness of a package in the caller's transaction, or null when the package is gone. */
@Injectable()
export class PackageReadiness {
  constructor(@Inject(PackageOpenGates) private readonly gates: PackageOpenGates) {}

  async check(tx: Tx, packageId: string): Promise<(Readiness & { saleStatus: SaleStatus }) | null> {
    const facts = await loadReadinessFacts(tx, packageId);
    if (!facts) return null;
    const failures = await this.gates.allFailures(tx, { id: facts.id, editionId: facts.editionId, currency: facts.currency });
    return { ...evaluateReadiness(facts, failures), saleStatus: facts.saleStatus };
  }

  /**
   * Task 19.5: the same rule, for display only. No row lock is taken (the pools are read without FOR SHARE) and no
   * transaction is needed, so stock holds and openings never wait for the checklist. Opening still goes through `check`.
   */
  async peek(db: Tx, packageId: string): Promise<(Readiness & { saleStatus: SaleStatus }) | null> {
    const facts = await loadReadinessFacts(db, packageId, { lock: false });
    if (!facts) return null;
    const failures = await this.gates.allFailures(db, { id: facts.id, editionId: facts.editionId, currency: facts.currency });
    return { ...evaluateReadiness(facts, failures), saleStatus: facts.saleStatus };
  }
}
