// Task 16.2: the rules the panel uses to pick or offer stock for a room or a distance's entries. Pure, so they are tested without a browser.
import { t } from '@/lib/i18n-admin';

/** The select value that means "create the stock in this step". Never a real id (ids are UUIDs). */
export const CREATE_POOL = '__create__';

export interface PoolLike {
  id: string;
  kind: string;
  label: string;
}

/** What the API says uses a pool (`usage` on the pool list). */
export interface PoolUsageView {
  references: Record<string, number>;
  heldOrReleased: number;
  movements: number;
  canDelete: boolean;
  canChangeKind: boolean;
}

/** The names the panel gives stock it creates ('Rooms - <hotel>', '<distance> entries'); the wording is in the panel's messages. */
export const roomPoolLabel = (hotelName: string): string => t('admin.catalogue.pools.roomStockName', { hotel: hotelName });
export const entryPoolLabel = (distanceName: string): string => t('admin.catalogue.pools.entryStockName', { distance: distanceName });

/** Case, spacing and dash style do not matter ("Rooms – Old Camp" is "Rooms - Old Camp"). */
export const normaliseLabel = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** The pool of this kind with exactly this label, ignoring case and dash style; undefined when there is none. */
export function findPool<P extends PoolLike>(pools: readonly P[] | null | undefined, kind: string, label: string): P | undefined {
  const want = normaliseLabel(label);
  return (pools ?? []).find((p) => p.kind === kind && normaliseLabel(p.label) === want);
}

/**
 * The stock to preselect: the hotel's or distance's own when it exists, otherwise "create it" (never the first pool of the
 * kind, which put rooms of one hotel into another hotel's stock).
 */
export function defaultPoolChoice<P extends PoolLike>(pools: readonly P[] | null | undefined, kind: string, label: string): string {
  return findPool(pools, kind, label)?.id ?? CREATE_POOL;
}

export const referenceCount = (usage: PoolUsageView): number => Object.values(usage.references).reduce((a, b) => a + b, 0);

/** Why a pool cannot be deleted or change kind, or null when it can. A pool that packages or suppliers refer to is "in use"; otherwise the recorded holds, releases or capacity changes are the reason. */
export function lockReason(usage: PoolUsageView | undefined, action: 'delete' | 'kind'): 'in_use' | 'movements' | null {
  if (!usage) return null;
  if (action === 'delete' ? usage.canDelete : usage.canChangeKind) return null;
  return referenceCount(usage) > 0 ? 'in_use' : 'movements';
}

/** How many package, supplier or booking records use the pool. */

/**
 * What to say when the list of places could not be read: a list that was read earlier is still used, so say it may be out of
 * date; with no list at all, say it could not be read (new places can still be added).
 */
export function poolsErrorKey(loaded: boolean, error: string | null): string | null {
  if (error === null) return null;
  return loaded ? 'admin.catalogue.packages.editor.stockStale' : 'admin.catalogue.packages.editor.stockUnavailable';
}
