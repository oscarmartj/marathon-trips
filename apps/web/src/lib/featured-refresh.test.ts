import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURED_REFRESH_PATH, refreshFeaturedRaces } from './featured-refresh';

// Task 15.1: the purge route for the home page after the featured races change.
const ORIGIN = 'http://localhost:3000';
const request = (headers: Record<string, string>) => new Request(`${ORIGIN}${FEATURED_REFRESH_PATH}`, { method: 'POST', headers });
const good = { origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc' };
const session = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status });
const api = (res: Response | Error) => vi.fn(async () => { if (res instanceof Error) throw res; return res.clone(); }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

beforeEach(() => {
  delete process.env.WEB_ORIGIN;
});

describe('POST /admin/races/featured/refresh', () => {
  it.each([
    ['no Origin', { 'x-mt-csrf': '1', cookie: 'a=b' }],
    ['another Origin', { origin: 'https://evil.example', 'x-mt-csrf': '1', cookie: 'a=b' }],
    ['no CSRF header', { origin: ORIGIN, cookie: 'a=b' }],
  ])('%s: 403 and nothing purged', async (_n, headers) => {
    const revalidate = vi.fn();
    const fetchFn = api(session({}));
    expect((await refreshFeaturedRaces(request(headers), { fetchFn, revalidate })).status).toBe(403);
    expect(revalidate).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('without a cookie, or with one the API refuses: 401 and nothing purged', async () => {
    const revalidate = vi.fn();
    expect((await refreshFeaturedRaces(request({ origin: ORIGIN, 'x-mt-csrf': '1' }), { fetchFn: api(session({})), revalidate })).status).toBe(401);
    expect((await refreshFeaturedRaces(request(good), { fetchFn: api(session({}, 401)), revalidate })).status).toBe(401);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('staff without the race permission: 403 and nothing purged', async () => {
    const revalidate = vi.fn();
    const res = await refreshFeaturedRaces(request(good), { fetchFn: api(session({ isOwner: false, permissions: ['catalogue.race.read'] })), revalidate });
    expect(res.status).toBe(403);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it.each([
    ['the API is down', new Error('down')],
    ['the API answers 500', session({}, 500)],
  ])('%s: 503 and nothing purged', async (_n, res) => {
    const revalidate = vi.fn();
    expect((await refreshFeaturedRaces(request(good), { fetchFn: api(res), revalidate })).status).toBe(503);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it.each([
    ['an owner', { isOwner: true, permissions: [] }],
    ['staff with the race permission', { isOwner: false, permissions: ['catalogue.race.manage'] }],
  ])('%s: 200 and the home page is purged once', async (_n, body) => {
    const revalidate = vi.fn();
    const res = await refreshFeaturedRaces(request(good), { fetchFn: api(session(body)), revalidate });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(revalidate).toHaveBeenCalledTimes(1);
  });
});
