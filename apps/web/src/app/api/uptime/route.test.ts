import { afterEach, describe, expect, it, vi } from 'vitest';
import { configHeadersFor } from '@/test/next-headers';
import { GET as containerHealth } from '../health/route';
import { GET } from './route';

// Task 24.6: the one public address an outside watcher asks. The API is replaced at `fetch`.
const api = (answer: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(answer));
const json = (status: number, body: unknown) => () => Promise.resolve(Response.json(body, { status }));
const up = { status: 'ok', appEnv: 'production', database: 'up' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('GET /api/uptime', () => {
  it('answers 200 while the API and its database answer, cached by nobody', async () => {
    api(json(200, up));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toContain("script-src 'none'");
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(String(url)).toMatch(/\/health$/);
    expect(init).toMatchObject({ cache: 'no-store' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['the database is down', json(503, { status: 'degraded', appEnv: 'production', database: 'down' })],
    ['the API answers 200 but not ok', json(200, { status: 'degraded', appEnv: 'production', database: 'down' })],
    ['the API answers something else', () => Promise.resolve(new Response('<html>', { status: 200 }))],
    ['the API cannot be reached', () => Promise.reject(new TypeError('fetch failed: connect ECONNREFUSED api:4000'))],
  ])('answers 503 and says nothing more when %s', async (_name, answer) => {
    api(answer);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"status":"unavailable"}');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('gives up on an API that never answers, in seconds', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')));
    })));
    expect((await GET()).status).toBe(503);
  }, 6_000);

  it('gets the page security headers from next.config.mjs', async () => {
    const h = await configHeadersFor('/api/uptime');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(h['cross-origin-opener-policy']).toBe('same-origin');
    expect(h['permissions-policy']).toMatch(/camera=\(\)/);
  });
});

describe('GET /api/health', () => {
  it('stays "the web process is up": it does not ask the API', async () => {
    api(() => Promise.reject(new Error('not expected')));
    expect((await containerHealth()).status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });
});
