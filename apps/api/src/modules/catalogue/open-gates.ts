import { Injectable, Logger } from '@nestjs/common';
import type { EditionStatus } from '@mt/shared';
import type { AuditActor } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors/safe-error';
import type { Tx } from './support';

export interface GatedPackage {
  id: string;
  editionId: string;
  currency: string;
}

/** A reason a package may not open yet, or a change may not be made; the message is fixed text, `details` numbers and codes. */
export type OpenGateResult = { code: string; message: string; details?: Record<string, unknown> } | null;
export type OpenGate = (tx: Tx, pkg: GatedPackage) => Promise<OpenGateResult>;

/**
 * Extra conditions for moving a package to `open` (plan 6.1). Catalogue itself checks the deposit; pricing (2.1)
 * registers "a published, current and complete price version" here, so catalogue never imports pricing. The same
 * gates run again after any change to the options of a package on sale (plan 2.1, G1).
 */
@Injectable()
export class PackageOpenGates {
  private readonly gates = new Map<string, OpenGate>();

  register(name: string, gate: OpenGate): void {
    if (this.gates.has(name)) throw new AppError('open_gate_duplicate', `Open gate ${name} is already registered`);
    this.gates.set(name, gate);
  }

  names(): string[] {
    return [...this.gates.keys()];
  }

  /** Task 16.3: every gate's failure, in registration order (the readiness checklist lists them all). */
  async allFailures(tx: Tx, pkg: GatedPackage): Promise<Array<NonNullable<OpenGateResult>>> {
    const out: Array<NonNullable<OpenGateResult>> = [];
    for (const gate of this.gates.values()) {
      const r = await gate(tx, pkg);
      if (r) out.push(r);
    }
    return out;
  }

  async firstFailure(tx: Tx, pkg: GatedPackage): Promise<OpenGateResult> {
    for (const gate of this.gates.values()) {
      const r = await gate(tx, pkg);
      if (r) return r;
    }
    return null;
  }
}

export interface EditionStatusChange {
  editionId: string;
  from: EditionStatus;
  to: EditionStatus;
}
export type EditionStatusHook = (tx: Tx, change: EditionStatusChange) => Promise<void>;

/**
 * Task 21.4: what other modules do when an edition changes status, in its transaction and with the edition's new status
 * already written (so whoever was selling it has finished, or will see the new status). Bookings opens the staff task
 * about the bookings of a called-off edition here, so the catalogue never imports bookings. A hook takes no row lock on
 * anything a sale locks (customers, bookings, packages, stock): the edition comes after all of them.
 */
@Injectable()
export class EditionStatusHooks {
  private readonly hooks = new Map<string, EditionStatusHook>();

  register(name: string, hook: EditionStatusHook): void {
    if (this.hooks.has(name)) throw new AppError('edition_hook_duplicate', `Edition hook ${name} is already registered`);
    this.hooks.set(name, hook);
  }

  async run(tx: Tx, change: EditionStatusChange): Promise<void> {
    for (const hook of this.hooks.values()) await hook(tx, change);
  }
}

export interface EditionDatesChange {
  editionId: string;
  from: { startDate: string | null; endDate: string | null };
  to: { startDate: string | null; endDate: string | null };
}
/** The live bookings of an edition whose race day changed, by package. */
export interface EditionBookings {
  bookings: number;
  packages: Array<{ packageId: string; bookings: number }>;
}
export type EditionDatesHook = (tx: Tx, change: EditionDatesChange) => Promise<EditionBookings>;

/**
 * Task 22.1: who keeps bookings answers how many are live when the race day of an edition changes, and tells staff. The
 * change is never refused: the day of a race is the organiser's. Runs in its transaction, with the new dates written; it
 * takes no lock that a sale takes (as EditionStatusHooks).
 */
@Injectable()
export class EditionDatesHooks {
  private hook: EditionDatesHook | null = null;

  register(hook: EditionDatesHook): void {
    if (this.hook) throw new AppError('edition_dates_hook_duplicate', 'The hook for the dates of an edition is already registered');
    this.hook = hook;
  }

  async run(tx: Tx, change: EditionDatesChange): Promise<EditionBookings> {
    return this.hook ? this.hook(tx, change) : { bookings: 0, packages: [] };
  }
}

/** Something about to be removed or changed in the catalogue; ids and flags only. */
export type ChangeTarget =
  | { kind: 'room'; roomOptionId: string; packageId: string }
  | { kind: 'entry_option'; packageId: string; raceDistanceId: string }
  | { kind: 'distance'; raceDistanceId: string }
  /** An extra whose price meaning changes: per person ↔ per booking, or who must or may take it. */
  | { kind: 'extra_terms'; extraId: string; packageId: string; pricingUnitChanged: boolean; termsChanged: boolean; onSale: boolean }
  /**
   * Task 16.1a: a race catalogue entry whose price meaning changes for every package offering it (pricing unit, or who
   * a mandatory offer charges). Refused once any offer was ever priced in a published version or booked.
   */
  | { kind: 'race_extra_terms'; raceExtraId: string; pricingUnitChanged: boolean; audienceChanged: boolean; anyMandatory: boolean }
  /** Task 22.1: dates of a package that its bookings copied when they were sold; the package is locked FOR UPDATE. */
  | { kind: 'package_dates'; packageId: string; fields: PackageDateField[] };
/** The dates of a package that a booking copies. */
export type PackageDateField = 'checkInDate' | 'checkOutDate' | 'balanceDueDate';
export type ChangeGuard = (tx: Tx, target: ChangeTarget) => Promise<OpenGateResult>;

/**
 * Checks other modules register before the catalogue removes a room, an entry option or a distance, or changes how an
 * extra is priced (plan 2.1, G1 and code review round 1): pricing refuses while rates depend on it, so the answer is a
 * clear 409, never a foreign-key error and never a price that changes without a new price version.
 */
@Injectable()
export class CatalogueChangeGuards {
  private readonly guards = new Map<string, ChangeGuard>();

  register(name: string, guard: ChangeGuard): void {
    if (this.guards.has(name)) throw new AppError('change_guard_duplicate', `Change guard ${name} is already registered`);
    this.guards.set(name, guard);
  }

  async firstFailure(tx: Tx, target: ChangeTarget): Promise<OpenGateResult> {
    for (const guard of this.guards.values()) {
      const r = await guard(tx, target);
      if (r) return r;
    }
    return null;
  }
}

/** What a hook of another module needs to copy its own data when a package is duplicated (task 16.4). */
export interface PackageCopy {
  actor: AuditActor & { id: string };
  sourcePackageId: string;
  newPackageId: string;
  currency: string;
  /** Source room option id to the copy's room option id. */
  roomIds: ReadonlyMap<string, string>;
  /** Source extra id to the copy's extra id. */
  extraIds: ReadonlyMap<string, string>;
  reason?: string;
  /** False when the caller may not manage prices: the copy then has no price draft. */
  withPrices: boolean;
}
export type PackageCopyHook = (tx: Tx, copy: PackageCopy) => Promise<Record<string, string | null> | void>;

/**
 * Other modules copy what they keep per package (pricing: the price version, as a new draft) in the same transaction as
 * the duplicate, so a failure undoes the whole copy. Each hook may return ids that the audit entry of the copy records.
 */
@Injectable()
export class PackageCopyHooks {
  private readonly hooks = new Map<string, PackageCopyHook>();

  register(name: string, hook: PackageCopyHook): void {
    if (this.hooks.has(name)) throw new AppError('package_copy_hook_duplicate', `Package copy hook ${name} is already registered`);
    this.hooks.set(name, hook);
  }

  async run(tx: Tx, copy: PackageCopy): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {};
    for (const hook of this.hooks.values()) Object.assign(out, (await hook(tx, copy)) ?? {});
    return out;
  }
}

/**
 * The "from" price of a package as the public race page shows it (task 17.4): computed by pricing's engine, amounts in
 * minor units as strings of digits. `perPersonMinor` is the display share rounded up, so it times `travellers` is never
 * below `totalMinor`, the quote's total for that configuration.
 */
export interface PublicFromPrice {
  currency: string;
  perPersonMinor: string;
  totalMinor: string;
  travellers: number;
  rooms: number;
  occupancy: number;
  roomOptionId: string;
  hotelName: string;
  participationType: 'runner_with_entry' | 'runner_own_entry' | 'supporter';
  raceDistanceId: string | null;
  priceVersionId: string;
  computedAt: string;
}

export interface PublicPackagePrice {
  /** Among the runner kinds the package offers; null when there is none to sell. */
  fromPrice: PublicFromPrice | null;
  /** Supporters only, when the package takes them. */
  supporterFromPrice: PublicFromPrice | null;
}

export type PublicPackagePricesProvider = (packageIds: readonly string[]) => Promise<ReadonlyMap<string, PublicPackagePrice>>;

export const NO_PUBLIC_PRICE: PublicPackagePrice = Object.freeze({ fromPrice: null, supporterFromPrice: null });

/**
 * Pricing registers the provider of "from" prices at start-up (task 17.4), so the public catalogue shows them without
 * importing pricing. With no provider, or for a package it leaves out, a package has no "from" price.
 */
@Injectable()
export class PublicPackagePrices {
  private provider: PublicPackagePricesProvider | null = null;

  register(provider: PublicPackagePricesProvider): void {
    if (this.provider) throw new AppError('public_prices_duplicate', 'A provider of public prices is already registered');
    this.provider = provider;
  }

  private readonly logger = new Logger('Catalogue');

  /**
   * Never throws (code review 17.4, round 1): if the provider fails as a whole (its transaction times out, the pool is
   * exhausted, the commit fails), the race page still answers, with no "from" price, and the failure is logged.
   */
  async forPackages(packageIds: readonly string[]): Promise<ReadonlyMap<string, PublicPackagePrice>> {
    if (!this.provider || packageIds.length === 0) return new Map();
    try {
      return await this.provider(packageIds);
    } catch (e) {
      this.logger.error(`public prices unavailable for ${packageIds.length} package(s): ${e instanceof Error ? e.name : 'unknown'}`);
      return new Map();
    }
  }
}
