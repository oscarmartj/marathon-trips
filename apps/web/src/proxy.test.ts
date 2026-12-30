import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { loadSiteLocales } from '@/lib/site-locales';
import { resetRedirectCache } from '@/lib/redirects';
import { NOT_FOUND_POLICY } from '@/lib/csp';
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

// Task 23.10: a form the browser submitted by itself never reaches a page.
describe('proxy and a form sent before the scripts loaded', () => {
  const post = (path: string, headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' }) =>
    proxy(new NextRequest(new URL(path, 'http://localhost:3000'), { method: 'POST', headers, body: headers['content-type'] ? 'typed=marker' : undefined }));

  it.each([
    ['/admin/sign-in', '/form-not-sent/en-AU'], ['/account/sign-in', '/form-not-sent/en-AU'], ['/', '/form-not-sent/en-AU'],
    ['/admin/bookings/abc.js', '/form-not-sent/en-AU'], ['/no-such-page', '/form-not-sent/en-AU'], ['/es-ES/account/sign-in', '/form-not-sent/es-ES'],
    // Where a payment gateway sends the customer back: another text, because they may have paid. The other payment pages are ours.
    ['/pay/return', '/form-not-sent/en-AU/payment'], ['/payments/return', '/form-not-sent/en-AU/payment'], ['/payments/return/', '/form-not-sent/en-AU/payment'],
    ['/es-ES/pay/return', '/form-not-sent/es-ES/payment'], ['/es-ES/payments/return', '/form-not-sent/es-ES/payment'],
    ['/pay', '/form-not-sent/en-AU'], ['/pay/card/cs_1', '/form-not-sent/en-AU'], ['/pay/returned', '/form-not-sent/en-AU'],
  ])('%s is answered by %s', async (path, to) => {
    served(['en-AU', 'es-ES']);
    const res = await post(`${path}?ref=marker`);
    const rewrite = new URL(res.headers.get('x-middleware-rewrite')!);
    expect([rewrite.origin, rewrite.pathname, rewrite.search]).toEqual(['http://localhost:3000', to, '']);
    expect(res.headers.get('content-security-policy')).toBe(NOT_FOUND_POLICY);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('is the same for a form with files', async () => {
    expect(rewrittenTo(await post('/admin/bookings', { 'content-type': 'multipart/form-data; boundary=x' }))).toBe('/form-not-sent/en-AU');
  });

  it.each(['/admin/pricing/refresh', '/admin/races/featured/refresh', '/admin/races/media/refresh', '/admin/settings/languages/refresh'])('the panel\'s own call to %s goes through', async (path) => {
    const res = await post(path, {});
    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(rewrittenTo(res)).toBeNull();
  });

  it('leaves the addresses that are not pages alone, and every page load', async () => {
    served(['en-AU']);
    for (const path of ['/api', '/_next/x']) expect(rewrittenTo(await post(path)), path).toBeNull();
    expect(rewrittenTo(await get('/account/sign-in'))).toBe('/en-AU/account/sign-in');
  });
});
