import { purgeForStaff } from './media-refresh';
import type { MediaRefreshDeps } from './media-refresh';
import { PRICES_REFRESH_PATH } from './prices-refresh-path';

export { PRICES_REFRESH_PATH };

/** Who may ask for the purge: whoever can change what the "from" price depends on, or whether the race and edition are visible (19.2). */
// No deposit permission: a package's deposit cannot be cleared while it is on sale (catalogue LIVE_SALE_STATUSES), and
// only open packages have a "from" price, so a deposit change never moves one.
export const PRICES_REFRESH_PERMISSIONS = ['pricing.priceVersion.publish', 'pricing.rule.manage', 'catalogue.package.setSaleStatus', 'catalogue.race.manage'] as const;

/**
 * Task 17.4 (plan docs/plans/17.4-from-price.md, D2 and D9): the API computes each package's "from" price on every read,
 * so after the panel publishes, schedules or withdraws a price version, changes a rule, or changes a package's sale
 * status, it asks this web server to render race pages, the race list and the home page afresh. Same checks
 * as the media purge (15.2a). A failed purge only delays the change until the next regeneration (60 s).
 */
export function refreshPublicPrices(req: Request, deps: MediaRefreshDeps): Promise<Response> {
  return purgeForStaff(req, deps, PRICES_REFRESH_PERMISSIONS);
}
