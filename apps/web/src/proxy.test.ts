import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { loadSiteLocales } from '@/lib/site-locales';
import { resetRedirectCache } from '@/lib/redirects';
import { LOCALE_OFF_PATH, proxy } from './proxy';

// Task 12.1 (criterion d): the proxy follows the languages switched on in the panel. The loader is the test stand-in from
// src/test/admin-messages.ts; each case says what it answers.
const served = (locales: Array<'en-AU' | 'es-ES'>) => vi.mocked(loadSiteLocales).mockResolvedValue(locales);
const get = (path: string, cookie?: string) => proxy(new NextRequest(new URL(path, 'http://localhost:3000'), { headers: cookie ? { cookie } : {} }));
const rewrittenTo = (res: Response) => {
  const to = res.headers.get('x-middleware-rewrite');
  return to ? new URL(to).pathname : null;
};

beforeEach(() => {
  resetRedirectCache();
  // No redirects from the content manager in these cases.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })));
});

describe('proxy and the language switch', () => {
  it('asks the loader for a list at most 30 seconds old', async () => {
    served(['en-AU']);
    await get('/races');
    expect(loadSiteLocales).toHaveBeenLastCalledWith({ maxAgeMs: 30_000 });
  });

  it('off: /es-ES/... is the 404 page, never stored by a shared cache, and the Spanish cookie is ignored', async () => {
    served(['en-AU']);
    for (const path of ['/es-ES', '/es-ES/', '/es-ES/races', '/es-ES/legal/terms']) {
      const res = await get(path, 'mt_locale=es-ES');
      expect(rewrittenTo(res), path).toBe(LOCALE_OFF_PATH);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
      expect(res.headers.get('set-cookie'), path).toBeNull();
    }
    const plain = await get('/races', 'mt_locale=es-ES');
    expect(rewrittenTo(plain)).toBe('/en-AU/races');
    expect(plain.headers.get('vary') ?? '').not.toContain('Cookie');
  });

  it('on: /es-ES/... is served at its own address and the cookie is honoured, with Vary: Cookie', async () => {
    served(['en-AU', 'es-ES']);
    const res = await get('/es-ES/races');
    expect(rewrittenTo(res)).toBe('/es-ES/races');
    expect(res.headers.get('vary')).toContain('Cookie');
    expect(rewrittenTo(await get('/races', 'mt_locale=es-ES'))).toBe('/es-ES/races');
  });

  it('the 404 address matches no page', () => {
    expect(LOCALE_OFF_PATH).toBe('/en-AU/_locale-not-served');
  });
});
