import { beforeEach, describe, expect, it, vi } from 'vitest';

// Task 12.1 (criterion f): the purge route. Uses the real loader (the shared stand-in is for other test files).
vi.unmock('@/lib/site-locales');
const { refreshSiteLocales, REFRESH_PATH } = await import('./site-locales-refresh');
const { forgetSiteLocales, loadSiteLocales } = await import('./site-locales');

const ORIGIN = 'http://localhost:3000';
const request = (headers: Record<string, string>) => new Request(`${ORIGIN}${REFRESH_PATH}`, { method: 'POST', headers });
const good = { origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc' };
const session = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status });
const site = (locales: string[]) => new Response(JSON.stringify({ defaultLocale: 'en-AU', locales }), { status: 200 });

/** A fake API: the session route and the public languages route. */
function api(opts: { session?: Response | Error; site?: Response | Error }) {
  return vi.fn(async (url: string) => {
    const r = url.endsWith('/auth/staff/session') ? opts.session : opts.site;
    if (!r || r instanceof Error) throw r ?? new Error('down');
    return r.clone();
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

beforeEach(() => {
  forgetSiteLocales();
  delete process.env.ENABLED_LOCALES;
  delete process.env.WEB_ORIGIN;
});

describe('POST /admin/settings/languages/refresh', () => {
  it.each([
    ['no Origin', { 'x-mt-csrf': '1', cookie: 'a=b' }],
    ['another Origin', { origin: 'https://evil.example', 'x-mt-csrf': '1', cookie: 'a=b' }],
    ['no CSRF header', { origin: ORIGIN, cookie: 'a=b' }],
  ])('%s: 403 and nothing purged', async (_name, headers) => {
    const revalidate = vi.fn();
    const fetchFn = api({});
    const res = await refreshSiteLocales(request(headers), { fetchFn, revalidate });
    expect(res.status).toBe(403);
    expect(revalidate).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('without a session cookie, or with one the API refuses: 401 and nothing purged', async () => {
    const revalidate = vi.fn();
    expect((await refreshSiteLocales(request({ origin: ORIGIN, 'x-mt-csrf': '1' }), { fetchFn: api({}), revalidate })).status).toBe(401);
    expect((await refreshSiteLocales(request(good), { fetchFn: api({ session: session({ code: 'unauthorised' }, 401) }), revalidate })).status).toBe(401);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('staff without the switch permission: 403 and nothing purged', async () => {
    const revalidate = vi.fn();
    const res = await refreshSiteLocales(request(good), { fetchFn: api({ session: session({ isOwner: false, permissions: ['content.content.read'] }) }), revalidate });
    expect(res.status).toBe(403);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('API down while checking the session: 503 and nothing purged', async () => {
    const revalidate = vi.fn();
    expect((await refreshSiteLocales(request(good), { fetchFn: api({ session: new Error('down') }), revalidate })).status).toBe(503);
    expect((await refreshSiteLocales(request(good), { fetchFn: api({ session: session({}, 502) }), revalidate })).status).toBe(503);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('allowed: the shared list is read again at once (the proxy sees it on its next request) and the pages are purged', async () => {
    const revalidate = vi.fn();
    // The proxy had read "off" a moment ago.
    expect(await loadSiteLocales({ fetchFn: api({ site: site(['en-AU']) }), env: undefined })).toEqual(['en-AU']);
    const fetchFn = api({ session: session({ isOwner: false, permissions: ['content.locale.manage'] }), site: site(['en-AU', 'es-ES']) });
    const res = await refreshSiteLocales(request(good), { fetchFn, revalidate });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, locales: ['en-AU', 'es-ES'] });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(revalidate).toHaveBeenCalledTimes(1);
    // Within the proxy's 30 seconds, without any new read.
    const proxyFetch = api({});
    expect(await loadSiteLocales({ fetchFn: proxyFetch, env: undefined })).toEqual(['en-AU', 'es-ES']);
    expect(proxyFetch).not.toHaveBeenCalled();
  });

  it('allowed but the API cannot give the new list: 503 ok:false (the panel says "up to a minute"), old list kept, pages still purged', async () => {
    const revalidate = vi.fn();
    await loadSiteLocales({ fetchFn: api({ site: site(['en-AU', 'es-ES']) }), env: undefined });
    const res = await refreshSiteLocales(request(good), { fetchFn: api({ session: session({ isOwner: true, permissions: [] }), site: new Error('down') }), revalidate });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, code: 'api_unavailable', locales: ['en-AU', 'es-ES'] });
    expect(revalidate).toHaveBeenCalledTimes(1);
  });

  it('a pinned server answers its pin', async () => {
    process.env.ENABLED_LOCALES = 'es-ES';
    const res = await refreshSiteLocales(request(good), { fetchFn: api({ session: session({ isOwner: true }) }), revalidate: vi.fn() });
    expect(await res.json()).toEqual({ ok: true, locales: ['en-AU', 'es-ES'] });
    delete process.env.ENABLED_LOCALES;
  });
});
