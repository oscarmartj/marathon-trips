import { PRICES_REFRESH_PATH } from './prices-refresh-path';

/**
 * Task 17.4: asks this web server to render the public pages that show "from" prices afresh, best effort. Never throws;
 * false when it could not (the pages then catch up at their next regeneration).
 */
export async function requestPricesRefresh(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(PRICES_REFRESH_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'X-MT-CSRF': '1', Accept: 'application/json' } });
    return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/** After a rule or a promo code was saved, archived or switched: only rules change "from" prices (codes never apply). */
export function purgeAfterAdjustment(audience: 'rule' | 'promo', refresh: () => Promise<boolean> = requestPricesRefresh): void {
  if (audience === 'rule') void refresh();
}

/** After the panel asked for a sale status change: purge only when the API accepted it. */
export function purgeAfterSaleStatus(status: number, refresh: () => Promise<boolean> = requestPricesRefresh): void {
  if (status >= 200 && status < 300) void refresh();
}
