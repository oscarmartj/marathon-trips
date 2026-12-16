import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRICES_REFRESH_PATH, refreshPublicPrices } from './prices-refresh';
import { purgeAfterAdjustment, purgeAfterSaleStatus, requestPricesRefresh } from './prices-refresh-client';

// Task 17.4: the purge after prices, rules, a sale status or a deposit change ("from" prices on the public pages).
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('next/cache', () => cache);

const ORIGIN = 'http://localhost:3000';
const request = (headers: Record<string, string>) => new Request(`${ORIGIN}${PRICES_REFRESH_PATH}`, { method: 'POST', headers });
const good = { origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc' };
const api = (res: Response | Error) => vi.fn(async () => { if (res instanceof Error) throw res; return res.clone(); }) as unknown as typeof fetch;

afterEach(() => {
  vi.unstubAllGlobals();
  cache.revalidatePath.mockReset();
  cache.revalidateTag.mockReset();
});

describe('refreshPublicPrices', () => {
  it.each([
    ['another Origin', { origin: 'https://evil.example', 'x-mt-csrf': '1', cookie: 'a=b' }, 403],
    ['no CSRF header', { origin: ORIGIN, cookie: 'a=b' }, 403],
    ['no cookie', { origin: ORIGIN, 'x-mt-csrf': '1' }, 401],
  ])('%s: refused and nothing purged', async (_n, headers, status) => {
    const revalidate = vi.fn();
    expect((await refreshPublicPrices(request(headers), { fetchFn: api(Response.json({ isOwner: true })), revalidate })).status).toBe(status);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('the API down: 503 and nothing purged', async () => {
    const revalidate = vi.fn();
    expect((await refreshPublicPrices(request(good), { fetchFn: api(new Error('down')), revalidate })).status).toBe(503);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('staff without any of the permissions: 403', async () => {
    const revalidate = vi.fn();
    const res = await refreshPublicPrices(request(good), { fetchFn: api(Response.json({ isOwner: false, permissions: ['pricing.rule.read', 'catalogue.race.read', 'catalogue.package.manage'] })), revalidate });
    expect(res.status).toBe(403);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it.each([
    ['an owner', { isOwner: true, permissions: [] }],
    ['publish prices', { permissions: ['pricing.priceVersion.publish'] }],
    ['manage rules', { permissions: ['pricing.rule.manage'] }],
    ['set a sale status', { permissions: ['catalogue.package.setSaleStatus'] }],
    ['publish a race or announce an edition (19.2)', { permissions: ['catalogue.race.manage'] }],
  ])('%s: 200 and purged once', async (_n, body) => {
    const revalidate = vi.fn();
    const res = await refreshPublicPrices(request(good), { fetchFn: api(Response.json(body)), revalidate });
    expect(res.status).toBe(200);
    expect(revalidate).toHaveBeenCalledTimes(1);
  });
});

describe('POST /admin/pricing/refresh (route)', () => {
  it('purges race pages, the race list, the featured list and the home page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ isOwner: false, permissions: ['pricing.priceVersion.publish'] })));
    const { POST } = await import('@/app/admin/(panel)/pricing/refresh/route');
    const res = await POST(request(good));
    expect(res.status).toBe(200);
    expect(cache.revalidatePath.mock.calls).toEqual([['/[locale]/races/[slug]', 'page'], ['/[locale]/races', 'page'], ['/[locale]', 'page']]);
    expect(cache.revalidateTag.mock.calls).toEqual([['featured-races', { expire: 0 }]]);
  });
});

describe('requestPricesRefresh (client)', () => {
  it('posts with the CSRF header and reports success', async () => {
    const fetchFn = vi.fn(async () => Response.json({ ok: true }));
    expect(await requestPricesRefresh(fetchFn as unknown as typeof fetch)).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(PRICES_REFRESH_PATH, expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-MT-CSRF': '1' }) }));
  });

  it.each([
    ['a refusal', async () => Response.json({ ok: false }, { status: 403 })],
    ['a network error', async () => { throw new Error('offline'); }],
  ])('never throws on %s', async (_n, impl) => {
    expect(await requestPricesRefresh(vi.fn(impl) as unknown as typeof fetch)).toBe(false);
  });
});

describe('panel hooks (rules, promo codes, sale status)', () => {
  it('saving, archiving or switching a rule purges; a promo code never does', () => {
    const refresh = vi.fn(async () => true);
    purgeAfterAdjustment('rule', refresh);
    purgeAfterAdjustment('promo', refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([[200, 1], [204, 1], [409, 0], [422, 0], [0, 0]])('a sale status answer %i purges %i time(s)', (status, times) => {
    const refresh = vi.fn(async () => true);
    purgeAfterSaleStatus(status, refresh);
    expect(refresh).toHaveBeenCalledTimes(times);
  });
});
