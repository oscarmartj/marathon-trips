// Task 24.7: the web proxy is the public door of the one-click unsubscribe address (List-Unsubscribe).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/[...path]/route';

const ref = `00000000-0000-4000-8000-000000000000.${'a'.repeat(64)}`;
const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });
const upstream = (status: number, headers: Record<string, string> = {}) => {
  const fetch = vi.fn().mockImplementation(async () => new Response(null, { status, headers }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe('one-click unsubscribe through the proxy', () => {
  it('a mail provider POST with no cookie, Origin or CSRF header is forwarded as it is', async () => {
    const fetch = upstream(200);
    const res = await POST(new Request(`https://www.example.test/api/unsubscribe/${ref}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' }), ctx(['unsubscribe', ref]));
    expect(res.status).toBe(200);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toMatch(new RegExp(`/unsubscribe/${ref}$`));
    expect(init.method).toBe('POST');
    expect([...(init.headers as Headers).keys()]).toEqual(['content-type']);
  });

  it('opening the address keeps the redirect to the confirmation page', async () => {
    const location = `https://www.example.test/unsubscribe#ref=${ref}`;
    upstream(303, { location });
    const res = await GET(new Request(`https://www.example.test/api/unsubscribe/${ref}`), ctx(['unsubscribe', ref]));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(location);
  });

  it('no other route passes Location on', async () => {
    for (const path of [['unsubscribe'], ['unsubscribe', ref, 'x'], ['account', 'x']]) {
      upstream(303, { location: 'https://elsewhere.example/' });
      const res = await GET(new Request(`https://www.example.test/api/${path.join('/')}`), ctx(path));
      expect(res.headers.get('location'), path.join('/')).toBeNull();
    }
  });
});
