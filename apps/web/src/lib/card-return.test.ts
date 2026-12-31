// Task 24.14: the bank sends the customer back through the web proxy after card authentication. Through the real route
// handler, with a stubbed API; the same path against the real API is in apps/api/test/platform/card-authentication-return.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, PATCH, POST, PUT } from '@/app/api/[...path]/route';

const ORIGIN = 'https://www.example.test';
const REF = `cs_${'0a'.repeat(16)}`;
const TOKEN = 'se_abcdefghijklmnop';
const BOOKING = 'MT-4YRAQQ';
const FALLBACK = '/payments/return';
type Handler = typeof GET;

const upstream = (answer: () => Response | Promise<Response>) => {
  const fetch = vi.fn().mockImplementation(async () => answer());
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const redirectTo = (location: string, status = 303, headers: Record<string, string> = {}) => upstream(() => new Response('See Other. Redirecting to somewhere', { status, headers: { location, ...headers } }));
interface Sent { ref?: string; handler?: Handler; headers?: Record<string, string>; path?: string[] }
const send = (method = 'GET', { ref = REF, handler = GET, headers = {}, path = ['payments', 'card-sessions', ref, 'authenticated'] }: Sent = {}) =>
  handler(new Request(`${ORIGIN}/api/payments/card-sessions/x/authenticated?session_token=${TOKEN}`, { method, headers }), { params: Promise.resolve({ path }) });

async function expectSafe(res: Response, to: string) {
  expect(res.status).toBe(303);
  expect(res.headers.get('location')).toBe(to);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('x-frame-options')).toBe('DENY');
  expect(res.headers.getSetCookie()).toEqual([]);
  expect(await res.text()).toBe('');
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv('WEB_ORIGIN', ORIGIN);
  log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the way back from card authentication', () => {
  it.each([
    [`${ORIGIN}/payments/return?ref=${BOOKING}`, `/payments/return?ref=${BOOKING}`],
    [`/payments/return?ref=${BOOKING}`, `/payments/return?ref=${BOOKING}`],
    [`${ORIGIN}/pay/return`, '/pay/return'],
    ['/pay/return', '/pay/return'],
    // Only what the page reads is written again.
    [`${ORIGIN}/payments/return?ref=${BOOKING}&next=https://elsewhere.example/#x`, `/payments/return?ref=${BOOKING}`],
    [`${ORIGIN}/pay/return?token=abc#x`, '/pay/return'],
  ])('%s goes on to %s', async (location, to) => {
    redirectTo(location);
    await expectSafe(await send(), to);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([301, 302, 303, 307, 308])('an API %i reaches the browser as a 303 that is never stored, whatever the API said', async (status) => {
    redirectTo('/pay/return', status, { 'cache-control': 'public, max-age=3600', 'set-cookie': 'a=1', 'referrer-policy': 'unsafe-url' });
    await expectSafe(await send(), '/pay/return');
  });

  it.each([
    'https://elsewhere.example/payments/return?ref=MT-4YRAQQ', '//elsewhere.example/pay/return', '/\\elsewhere.example/pay/return', '\\\\elsewhere.example/pay/return', '/\t/elsewhere.example/pay/return',
    'https:/\\elsewhere.example/pay/return', `${ORIGIN}@elsewhere.example/pay/return`, `${ORIGIN}.elsewhere.example/pay/return`, 'https://user:pass@www.example.test/pay/return', 'https://user@www.example.test/pay/return',
    'http://www.example.test/pay/return', `${ORIGIN}:8443/pay/return`, `blob:${ORIGIN}/pay/return`, 'javascript:alert(1)', 'data:text/html,x', 'https://', 'http://[', '',
    `${ORIGIN}/`, '/', `${ORIGIN}/account`, `${ORIGIN}/admin`, `${ORIGIN}//pay/return`, `${ORIGIN}/pay/return/x`, `${ORIGIN}/pay%2Freturn`, `${ORIGIN}/api/unsubscribe/x`,
    `${ORIGIN}/pay/return, https://elsewhere.example/`,
  ])('a Location of %j ends on the fallback page', async (location) => {
    redirectTo(location);
    await expectSafe(await send(), FALLBACK);
    expect(log.mock.calls).toEqual([['Card authentication return: fallback page shown (location_refused)']]);
  });

  it.each(['', '?ref=', '?ref=MT-1', '?ref=//elsewhere.example', '?ref=MT-4YRAQQ%0d%0aX', '?next=/admin'])('a booking page address with %j names no booking', async (query) => {
    redirectTo(`${ORIGIN}/payments/return${query}`);
    await expectSafe(await send(), FALLBACK);
  });

  it.each([200, 204, 304, 400, 404, 429, 500, 502, 503])('an API answer of %i ends on the fallback page, not on raw JSON', async (status) => {
    const cancel = vi.fn();
    const body = [204, 304].includes(status) ? null : new ReadableStream({ cancel });
    upstream(() => new Response(body, { status, headers: { 'content-type': 'application/json', location: '/pay/return', 'retry-after': '120' } }));
    await expectSafe(await send(), FALLBACK);
    expect(cancel).toHaveBeenCalledTimes(body ? 1 : 0);
    expect(log.mock.calls).toEqual([[`Card authentication return: fallback page shown (status_${status})`]]);
  });

  it('an API that cannot be reached: the fallback page, one call and no retry', async () => {
    const fetch = upstream(() => Promise.reject(new TypeError('fetch failed')));
    await expectSafe(await send(), FALLBACK);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([['Card authentication return: fallback page shown (api_unavailable)']]);
  });

  it('an API that does not answer in time: the fallback page', async () => {
    const { cardReturn } = await import('./card-return');
    const fetch = vi.fn((_url: URL, init: RequestInit) => new Promise<Response>((_ok, fail) => init.signal!.addEventListener('abort', () => fail(init.signal!.reason))));
    vi.stubGlobal('fetch', fetch);
    await expectSafe(await cardReturn(new Request(`${ORIGIN}/api/x`), REF, { timeoutMs: 5 }), FALLBACK);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([['Card authentication return: fallback page shown (timeout)']]);
  });

  it('asks the API once, with the customer address and the token, and without the session cookie or a key', async () => {
    vi.stubEnv('WEB_TRUSTED_PROXY_HOPS', '1');
    const fetch = redirectTo('/pay/return');
    await send('GET', { headers: { cookie: 'mt_customer_session=abc', authorization: `Bearer mtk_${'a'.repeat(12)}_${'B'.repeat(43)}`, 'user-agent': 'test', 'x-forwarded-for': '198.51.100.7, 203.0.113.20' } });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [URL, RequestInit & { headers: Headers }];
    expect(`${url.pathname}${url.search}`).toBe(`/payments/card-sessions/${REF}/authenticated?session_token=${TOKEN}`);
    expect([init.method, init.redirect, init.cache]).toEqual(['GET', 'manual', 'no-store']);
    expect(Object.fromEntries(init.headers.entries())).toEqual({ 'user-agent': 'test', 'x-forwarded-for': '203.0.113.20', 'x-mt-proxied': '1' });
  });

  it.each(['cs_x', `cs_${'0A'.repeat(16)}`, `${REF}0`, `x${REF}`, '..', 'a%2Fb', ''])('a reference of %j never reaches the API', async (ref) => {
    const fetch = redirectTo('/pay/return');
    await expectSafe(await send('GET', { ref }), FALLBACK);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['HEAD', GET], ['POST', POST], ['PUT', PUT], ['PATCH', PATCH], ['DELETE', DELETE]] as Array<[string, Handler]>)('a %s spends no verification: the fallback page, without calling the API', async (method, handler) => {
    const fetch = redirectTo('/pay/return');
    await expectSafe(await send(method, { handler }), FALLBACK);
    expect(fetch).not.toHaveBeenCalled();
    // Scanners send HEAD all the time; anything else would mean a bank that returns in another way.
    expect(log.mock.calls).toEqual(method === 'HEAD' ? [] : [['Card authentication return: fallback page shown (method)']]);
  });

  it('nothing it logs has the reference, the token or an address of the answer', async () => {
    redirectTo('https://elsewhere.example/secret');
    await send();
    await send('POST', { handler: POST });
    await send('GET', { ref: 'cs_x' });
    const lines = JSON.stringify(log.mock.calls);
    expect(log).toHaveBeenCalled();
    for (const word of [REF, TOKEN, 'cs_', 'elsewhere', 'secret']) expect(lines).not.toContain(word);
  });

  it.each([[['payments', 'card-sessions', REF]], [['payments', 'card-sessions', REF, 'authenticated', 'x']], [['payments', 'other', REF, 'authenticated']], [['admin', 'card-sessions', REF, 'authenticated']]])('%j is not this address: no Location is passed on', async (path) => {
    redirectTo('/pay/return');
    const res = await send('GET', { path });
    expect([res.status, res.headers.get('location')]).toEqual([303, null]);
  });
});
