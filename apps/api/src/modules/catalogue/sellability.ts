import type { SaleStatus } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { type ApiError, conflict } from '../../platform/http/api-error';
import type { Tx } from './support';

/**
 * Task 21.4 (plan docs/plans/21.4-cancelled-edition-not-sellable.md): whether something can be sold, from the state of
 * the edition and of the package together. The only place that decides it: nothing else looks at an edition to know if it
 * sells, and other modules never read a package's own sale status to decide it (test/conventions/sale-gates.test.ts).
 */

/** What the rule reads of an edition. */
export interface EditionSaleFacts {
  status: string;
  /** Set when it is called off, kept while it is a draft again, cleared when it is announced again (migration 0054). */
  cancelledAt: Date | null;
}
/** The same facts, for a Prisma `select`. */
export const EDITION_SALE_SELECT = { status: true, cancelledAt: true } as const satisfies Prisma.RaceEditionSelect;

/** The race will not be held: called off, and not announced again since. */
export const editionCalledOff = (e: EditionSaleFacts): boolean => e.status === 'cancelled' || e.cancelledAt !== null;

/**
 * A new sale can start, or a request move towards one. Not for an edition that was called off or already held. A draft that
 * was never called off is hidden by its visibility, and what was in progress for it goes on, as before this rule.
 */
export const editionTakesSales = (e: EditionSaleFacts): boolean => !editionCalledOff(e) && e.status !== 'completed';

/**
 * A payment can start. `sold`: the booking's deposit is already in. A called-off edition takes no money at all; a finished
 * one only what a customer who travelled still owes.
 */
export const editionTakesPayment = (e: EditionSaleFacts, sold: boolean): boolean => editionTakesSales(e) || (sold && !editionCalledOff(e));

/** The sale status that counts: a closed edition closes its packages, whatever their own status says. A draft stays hidden. */
export const effectiveSaleStatus = (e: EditionSaleFacts, sale: SaleStatus): SaleStatus => (editionTakesSales(e) || sale === 'draft' ? sale : 'closed');

/** `editionTakesSales` as a filter, for counts (the CHECK of 0054 keeps `cancelledAt` true to the status). */
export const SELLING_EDITION = { cancelledAt: null, status: { not: 'completed' } } as const satisfies Prisma.RaceEditionWhereInput;

export const EDITION_CLOSED = 'edition_closed';
/** The one answer of every way in once the edition is closed. */
export const editionClosed = (): ApiError => conflict(EDITION_CLOSED, 'Bookings for this race are closed');

/** The edition's facts, locked FOR SHARE until the caller commits: a change of status waits for it, or it for the change. */
async function lockEdition(tx: Tx, editionId: string): Promise<EditionSaleFacts | null> {
  const rows = await tx.$queryRaw<EditionSaleFacts[]>`SELECT status::text AS status, "cancelledAt" FROM race_editions WHERE id = ${editionId}::uuid FOR SHARE`;
  return rows[0] ?? null;
}

/** Whether the edition takes sales, and it will not change before the caller commits. */
export async function lockEditionTakesSales(tx: Tx, editionId: string): Promise<boolean> {
  const e = await lockEdition(tx, editionId);
  return e !== null && editionTakesSales(e);
}

/** Whether a payment can start for a booking of this edition, and it will not change before the caller commits. */
export async function lockEditionTakesPayment(tx: Tx, editionId: string, sold: boolean): Promise<boolean> {
  const e = await lockEdition(tx, editionId);
  return e !== null && editionTakesPayment(e, sold);
}

/** Whether the race was called off, and when: neither will change before the caller commits. */
export async function lockEditionCalledOff(tx: Tx, editionId: string): Promise<{ calledOff: boolean; cancelledAt: Date | null }> {
  const e = await lockEdition(tx, editionId);
  return { calledOff: e !== null && editionCalledOff(e), cancelledAt: e?.cancelledAt ?? null };
}

/** 409 `edition_closed` unless the edition takes sales; it stays that way until the caller commits. */
export async function assertEditionTakesSales(tx: Tx, editionId: string): Promise<void> {
  if (!(await lockEditionTakesSales(tx, editionId))) throw editionClosed();
}

/** 409 `edition_closed` when the race of a booking already sold will not be held; it stays that way until the caller commits. */
export async function assertEditionNotCancelled(tx: Tx, editionId: string): Promise<void> {
  if (!(await lockEditionTakesPayment(tx, editionId, true))) throw editionClosed();
}

/**
 * The package and its edition, shared in that order until the caller commits, for anything that sells. Null when the
 * package does not exist or was deleted. 409 `edition_closed` when its edition is closed; a draft package is left to the
 * caller, which answers as if it did not exist.
 */
export async function lockForSale(tx: Tx, packageId: string): Promise<{ editionId: string; saleStatus: SaleStatus } | null> {
  const rows = await tx.$queryRaw<Array<{ editionId: string; saleStatus: SaleStatus }>>`
    SELECT "editionId"::text AS "editionId", "saleStatus"::text AS "saleStatus" FROM packages WHERE id = ${packageId}::uuid AND "deletedAt" IS NULL FOR SHARE`;
  const p = rows[0];
  if (!p) return null;
  if (p.saleStatus !== 'draft') await assertEditionTakesSales(tx, p.editionId);
  return p;
}

/** Task 24.2: whether the package is open for sale right now, for a notice that says so and may be sent late. */
export async function packageIsOpen(tx: Tx, packageId: string): Promise<boolean> {
  const p = await tx.package.findUnique({ where: { id: packageId }, select: { saleStatus: true, deletedAt: true, edition: { select: EDITION_SALE_SELECT } } });
  return !!p && !p.deletedAt && effectiveSaleStatus(p.edition, p.saleStatus as SaleStatus) === 'open';
}
