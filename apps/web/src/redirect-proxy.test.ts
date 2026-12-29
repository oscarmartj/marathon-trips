import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { TOKEN_PAGES } from '@mt/shared/redirects';
import { REDIRECTS_FRESH_MS, resetRedirectCache } from '@/lib/redirects';
import { loadSiteLocales } from '@/lib/site-locales';
import { proxy } from './proxy';

// Task 21.5: what the proxy does with the redirects the API hands it, hostile rows from before the rule included. The API is
// the only thing replaced here.
const OUTSIDE = 'https://elsewhere.example/collect';
const rules = (...rows: Array<[from: string, to: string, status?: number]>) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: rows.map(([fromPath, toPath, statusCode = 301]) => ({ fromPath, toPath, statusCode })) }), { status: 200 })));
const visit = async (path: string) => (await proxy(new NextRequest(`http://localhost:3000${path}`))).headers.get('location');

beforeEach(() => {
  resetRedirectCache();
  vi.mocked(loadSiteLocales).mockResolvedValue(['en-AU', 'es-ES']);
});

describe('a stored redirect never takes over a page that receives a secret', () => {
  it.each(TOKEN_PAGES)('%s', async (page) => {
    const encoded = `/%${page.charCodeAt(1).toString(16)}${page.slice(2)}`;
    // One row per way of writing the address, so whichever the visitor uses has a row that matches it exactly.
    const written = [page, page.toUpperCase(), encoded, `/es-ES${page}`, `/en-AU${page}`];
    rules(...written.map((from): [string, string] => [from, OUTSIDE]));
    for (const path of [...written, `${page}/`, `/es-ES${encoded}`, `/es-ES/es-ES${page}`, `/en-AU/en-AU${page}`]) {
      const location = await visit(`${path}?token=one-time`);
      // The only redirect allowed is the site's own, from /en-AU/x to /x.
      if (location) expect(new URL(location, 'http://localhost:3000').host, path).toBe('localhost:3000');
      expect(location ?? '', path).not.toContain('elsewhere');
    }
  });

  it('nor any other page of the application, the home page included', async () => {
    const pages = ['/', '/races', '/races/sample/build', '/races/sample/request', '/account', '/checkout/TR-1', '/quotes/Q-1', '/legal/terms', '/faq', '/waitlist/1'];
    rules(...pages.map((p): [string, string] => [p, OUTSIDE]));
    for (const p of pages) expect(await visit(p), p).toBeNull();
  });
});

describe('a redirect that leaves the site takes nothing of the visitor with it', () => {
  it('the query string stays behind, and the address has a fragment of its own, so the browser does not pass on the one it has', async () => {
    rules(['/away', 'https://elsewhere.example/x'], ['/away-query', 'https://elsewhere.example/x?a=1', 302], ['/away-root', 'https://elsewhere.example'], ['/away-fragment', 'https://elsewhere.example/x#part']);
    expect(await visit('/away?token=one-time')).toBe('https://elsewhere.example/x#top');
    expect(await visit('/es-ES/away/?token=one-time')).toBe('https://elsewhere.example/x#top');
    expect(await visit('/away-query?token=one-time')).toBe('https://elsewhere.example/x?a=1#top');
    expect(await visit('/away-root?token=one-time')).toBe('https://elsewhere.example/#top');
    expect(await visit('/away-fragment?token=one-time')).toBe('https://elsewhere.example/x#part');
  });

  it('a stored destination that is neither a path of the site nor a plain https address is ignored', async () => {
    const targets = ['//elsewhere.example', '/\\elsewhere.example', '/%5Celsewhere.example', '/.//elsewhere.example', 'http://elsewhere.example', 'javascript:alert(1)', 'https://name:word@elsewhere.example', 'https:///elsewhere.example', '/a\u0001b'];
    rules(...targets.map((to, i): [string, string] => [`/bad-${i}`, to]));
    for (const [i, to] of targets.entries()) expect(await visit(`/bad-${i}`), to).toBeNull();
  });
});

describe('how long a browser may keep a redirect', () => {
  it('no longer than the list it came from, whatever its code and wherever it leads', async () => {
    rules(...[301, 302, 307, 308].flatMap((code): Array<[string, string, number]> => [[`/in-${code}`, '/faq', code], [`/out-${code}`, OUTSIDE, code]]));
    expect(REDIRECTS_FRESH_MS).toBe(30_000);
    for (const code of [301, 302, 307, 308]) for (const from of [`/in-${code}`, `/out-${code}`, `/es-ES/in-${code}`]) {
      const res = await proxy(new NextRequest(`http://localhost:3000${from}`));
      expect([res.status, res.headers.get('cache-control')], from).toEqual([code, `max-age=${REDIRECTS_FRESH_MS / 1000}`]);
    }
  });
});

describe('redirects inside the site work as before', () => {
  it('the old address of a renamed race to the new one, keeping the language and the query string; nothing below it', async () => {
    rules(['/races/old', '/races/new'], ['/races/old/build', '/races/new']);
    expect(await visit('/races/old?utm=mail')).toBe('http://localhost:3000/races/new?utm=mail');
    expect(await visit('/es-ES/races/old')).toBe('http://localhost:3000/es-ES/races/new');
    expect(await visit('/races/old/build')).toBeNull();
  });

  it('a destination with a fragment gets the query string before it, not inside it', async () => {
    rules(['/questions', '/faq#paying'], ['/asked', '/faq?topic=1#paying'], ['/mark', '/faq#what?']);
    expect(await visit('/questions?t=1')).toBe('http://localhost:3000/faq?t=1#paying');
    expect(await visit('/questions')).toBe('http://localhost:3000/faq#paying');
    expect(await visit('/asked?t=1')).toBe('http://localhost:3000/faq?topic=1#paying');
    expect(await visit('/mark?t=1')).toBe('http://localhost:3000/faq?t=1#what?');
  });

  it('old content page to new, keeping the language and the query string', async () => {
    rules(['/pages/old', '/pages/new'], ['/temp', '/races?country=AU', 302]);
    expect(await visit('/pages/old')).toBe('http://localhost:3000/pages/new');
    expect(await visit('/es-ES/pages/old/?utm=1')).toBe('http://localhost:3000/es-ES/pages/new?utm=1');
    expect(await visit('/temp?utm=1')).toBe('http://localhost:3000/races?country=AU');
  });
});
