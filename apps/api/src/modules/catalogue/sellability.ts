import type { EditionStatus, SaleStatus } from '@mt/shared';
import { type ApiError, conflict } from '../../platform/http/api-error';
import type { Tx } from './support';

/**
 * Task 21.4 (plan docs/plans/21.4-cancelled-edition-not-sellable.md): whether something can be sold, from the state of
 * the edition and of the package together. The only place that decides it: nothing else compares an edition's status to
 * know if it sells, and other modules never read `packages."saleStatus"` themselves (closed-edition-gates.test.ts).
 */

/** Editions that sell nothing any more: called off, or already held. */
export const CLOSED_EDITION_STATUSES: readonly EditionStatus[] = ['cancelled', 'completed'];
/** Editions nobody is asked for money for, whatever they already paid: the race will not be held. */
export const UNPAYABLE_EDITION_STATUSES: readonly EditionStatus[] = ['cancelled'];

/** A new sale can start, or a request move towards one. */
export const editionTakesSales = (edition: EditionStatus): boolean => !CLOSED_EDITION_STATUSES.includes(edition);

/**
 * A payment can start. `sold`: the booking's deposit is already in. A called-off edition takes no money at all; a finished
 * one only what a customer who travelled still owes.
 */
export const editionTakesPayment = (edition: EditionStatus, sold: boolean): boolean => editionTakesSales(edition) || (sold && !UNPAYABLE_EDITION_STATUSES.includes(edition));

/** The sale status that counts: a closed edition closes its packages, whatever their own status says. A draft stays hidden. */
export const effectiveSaleStatus = (edition: EditionStatus, sale: SaleStatus): SaleStatus => (editionTakesSales(edition) || sale === 'draft' ? sale : 'closed');

export const EDITION_CLOSED = 'edition_closed';
/** The one answer of every way in once the edition is closed. */
export const editionClosed = (): ApiError => conflict(EDITION_CLOSED, 'Bookings for this race are closed');

/** The edition's status, locked FOR SHARE until the caller commits: a change of status waits for it, or it for the change. */
async function lockEdition(tx: Tx, editionId: string): Promise<EditionStatus | null> {
  const rows = await tx.$queryRaw<Array<{ status: EditionStatus }>>`SELECT status::text AS status FROM race_editions WHERE id = ${editionId}::uuid FOR SHARE`;
  return rows[0]?.status ?? null;
}

/** Whether the edition takes sales, and it will not change before the caller commits. */
export async function lockEditionTakesSales(tx: Tx, editionId: string): Promise<boolean> {
  const status = await lockEdition(tx, editionId);
  return status !== null && editionTakesSales(status);
}

/** Whether a payment can start for a booking of this edition, and it will not change before the caller commits. */
export async function lockEditionTakesPayment(tx: Tx, editionId: string, sold: boolean): Promise<boolean> {
  const status = await lockEdition(tx, editionId);
  return status !== null && editionTakesPayment(status, sold);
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
