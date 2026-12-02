import { beforeEach, describe, expect, it, vi } from 'vitest';

// Task 12.1: the loader itself (every other test file gets a stand-in from src/test/admin-messages.ts).
const real = await vi.importActual<typeof import('./site-locales')>('./site-locales');
const { loadSiteLocales, resetSiteLocales, forgetSiteLocales, cleanLocales, pinnedLocales, PROXY_MAX_AGE_MS, RETRY_MS } = real;

const answer = (locales: unknown, status = 200) => new Response(JSON.stringify({ defaultLocale: 'en-AU', locales }), { status, headers: { 'content-type': 'application/json' } });
const api = (...replies: Array<Response | Error>) => {
  const fn = vi.fn(async () => {
    const r = replies.length > 1 ? replies.shift()! : replies[0]!;
    if (r instanceof Error) throw r;
    return r.clone();
  });
  return fn as unknown as typeof fetch & typeof fn;
};
const T0 = 1_000_000;
const load = (fetchFn: typeof fetch, now: number, maxAgeMs = PROXY_MAX_AGE_MS) => loadSiteLocales({ fetchFn, now, env: undefined, maxAgeMs });

beforeEach(() => forgetSiteLocales());

describe('site languages loader', () => {
  it('never read and the API down: en-AU only (fails towards off)', async () => {
    expect(await load(api(new Error('down')), T0)).toEqual(['en-AU']);
    expect(await load(api(answer(['en-AU', 'es-ES'], 503)), T0 + RETRY_MS)).toEqual(['en-AU']);
  });

  it('keeps a list for 30 seconds in the proxy, then reads it again', async () => {
    const fetchFn = api(answer(['en-AU', 'es-ES']), answer(['en-AU']));
    expect(await load(fetchFn, T0)).toEqual(['en-AU', 'es-ES']);
    expect(await load(fetchFn, T0 + PROXY_MAX_AGE_MS - 1)).toEqual(['en-AU', 'es-ES']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await load(fetchFn, T0 + PROXY_MAX_AGE_MS)).toEqual(['en-AU']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('asks the right address with a timeout and no cache option (no Data Cache, no per-request rendering)', async () => {
    const fetchFn = api(answer(['en-AU']));
    await load(fetchFn, T0);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit & { next?: unknown }];
    expect(url).toMatch(/\/content\/site$/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init).not.toHaveProperty('cache');
    expect(init).not.toHaveProperty('next');
  });

  it('after a failure keeps the last list and does not ask again for 10 seconds', async () => {
    const fetchFn = api(answer(['en-AU', 'es-ES']), new Error('down'), answer(['en-AU']));
    await load(fetchFn, T0);
    expect(await load(fetchFn, T0 + PROXY_MAX_AGE_MS)).toEqual(['en-AU', 'es-ES']);
    expect(await load(fetchFn, T0 + PROXY_MAX_AGE_MS + RETRY_MS - 1)).toEqual(['en-AU', 'es-ES']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(await load(fetchFn, T0 + PROXY_MAX_AGE_MS + RETRY_MS)).toEqual(['en-AU']);
  });

  it('renders read live (maxAgeMs 0): every call asks the API', async () => {
    const fetchFn = api(answer(['en-AU']), answer(['en-AU', 'es-ES']));
    expect(await load(fetchFn, T0, 0)).toEqual(['en-AU']);
    expect(await load(fetchFn, T0, 0)).toEqual(['en-AU', 'es-ES']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('callers at the same moment share one request', async () => {
    let release!: (r: Response) => void;
    const fetchFn = vi.fn(() => new Promise<Response>((r) => { release = r; })) as unknown as typeof fetch;
    const all = Promise.all([load(fetchFn, T0), load(fetchFn, T0), load(fetchFn, T0, 0)]);
    release(answer(['en-AU', 'es-ES']));
    expect(await all).toEqual([['en-AU', 'es-ES'], ['en-AU', 'es-ES'], ['en-AU', 'es-ES']]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('reset makes the next call read the API, and keeps the last list if that read fails', async () => {
    const fetchFn = api(answer(['en-AU', 'es-ES']), new Error('down'));
    await load(fetchFn, T0);
    resetSiteLocales();
    expect(await load(fetchFn, T0 + 1)).toEqual(['en-AU', 'es-ES']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('cleans what the API says: only registered tags, each once, en-AU always first', () => {
    for (const [body, expected] of [
      [{ locales: ['es-ES'] }, ['en-AU', 'es-ES']],
      [{ locales: ['es-ES', 'fr-FR', 'es-ES', 'en-AU'] }, ['en-AU', 'es-ES']],
      [{ locales: 'es-ES' }, ['en-AU']],
      [{ locales: [1, null] }, ['en-AU']],
      [null, ['en-AU']],
      ['es-ES', ['en-AU']],
    ] as const) expect(cleanLocales(body), JSON.stringify(body)).toEqual(expected);
  });

  it('a body that is not JSON counts as a failure: en-AU only when nothing was read before', async () => {
    const bad = new Response('<html>', { status: 200 });
    expect(await load(api(bad), T0)).toEqual(['en-AU']);
  });

  it('the ENABLED_LOCALES pin wins and nothing is fetched; a blank pin counts as unset', async () => {
    const fetchFn = api(answer(['en-AU']));
    expect(await loadSiteLocales({ fetchFn, now: T0, env: 'es-ES' })).toEqual(['en-AU', 'es-ES']);
    expect(await loadSiteLocales({ fetchFn, now: T0, env: 'en-AU' })).toEqual(['en-AU']);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(pinnedLocales('  ')).toBeNull();
    expect(pinnedLocales('')).toBeNull();
    expect(await loadSiteLocales({ fetchFn, now: T0, env: ' ' })).toEqual(['en-AU']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('keeps one store per process on globalThis, shared by the proxy and the pages', async () => {
    await load(api(answer(['en-AU', 'es-ES'])), T0);
    const store = (globalThis as unknown as Record<symbol, { locales: string[] } | undefined>)[Symbol.for('mt.siteLocales')];
    expect(store?.locales).toEqual(['en-AU', 'es-ES']);
  });
});
