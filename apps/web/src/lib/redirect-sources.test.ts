import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOKEN_PAGES, isReservedRedirectSource } from '@mt/shared/redirects';
import { findRedirect } from './redirects';

// Task 21.5: no address the application serves can be the source of a redirect. The routes are read from the files that make
// them, so a new page fails here until `APP_SEGMENTS` (packages/shared/src/redirects.ts) covers it; nobody has to remember.
const APP = join(__dirname, '..', 'app');
/** Files that make an address in the App Router: pages, route handlers and metadata files. */
const PAGE = /^(page|route)\.(tsx?|jsx?)$/;
const METADATA: Record<string, string> = { robots: 'robots.txt', sitemap: 'sitemap.xml', manifest: 'manifest.webmanifest', favicon: 'favicon.ico', 'opengraph-image': 'opengraph-image', 'twitter-image': 'twitter-image', icon: 'icon', 'apple-icon': 'apple-icon' };

/** `[locale]/races/[slug]` -> `/races/[slug]`: the language, groups and slots are not part of the address as a redirect sees it. */
const address = (dir: string[], last?: string): string => `/${[...dir.filter((d) => d !== '[locale]' && !/^\(.*\)$/.test(d) && !d.startsWith('@')), ...(last ? [last] : [])].join('/')}`;
const routes = [...new Set(readdirSync(APP, { recursive: true, encoding: 'utf8' }).flatMap((file) => {
  const parts = file.split(sep);
  const name = parts.pop()!;
  if (PAGE.test(name)) return [address(parts)];
  const metadata = /\.(test|spec)\./.test(name) ? undefined : METADATA[name.replace(/\.[a-z]+$/, '')];
  return metadata ? [address(parts, metadata)] : [];
}))].sort();

/**
 * The routes that may be redirected from: the pages staff write and the races, whose old slugs need to lead to the new ones.
 * The API refuses the address of a race that exists, and the web is not given a redirect a public race has taken over.
 */
const RENAMED = ['/pages/[slug]', '/races/[slug]'];

const example = (route: string) => route.replace(/\[+(\.\.\.)?[^\]]+\]+/g, 'sample-1');
const encodeAll = (p: string) => p.replace(/[^/]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
const variants = (p: string) => [
  p, `${p}/`, `/${p}`, p.toUpperCase(), encodeAll(p), encodeAll(p).replaceAll('%', '%25'), `${encodeAll(p).toUpperCase()}/`,
  ...['en-AU', 'es-ES', 'ES-es', 'es-ES/en-AU'].flatMap((l) => [`/${l}${p}`, `/${l}${p}/`, `/${l}${encodeAll(p)}`]),
];
const redirectable = (p: string) => !isReservedRedirectSource(p) || findRedirect([{ fromPath: p, toPath: '/somewhere-else', statusCode: 301 }], p) !== null;

describe('the addresses the application serves', () => {
  it('are found: the reading of the route files works', () => {
    expect(routes.length).toBeGreaterThan(80);
    expect(routes).toEqual(expect.arrayContaining(['/', '/account/sign-in/verify', '/races/[slug]/opengraph-image', '/admin/enrol', '/api/[...path]', '/robots.txt', ...RENAMED, ...TOKEN_PAGES]));
  });

  it.each(routes.filter((r) => !RENAMED.includes(r)))('%s cannot be redirected from, however it is written', (route) => {
    for (const p of variants(example(route))) expect(redirectable(p), p).toBe(false);
  });

  it('nor can the addresses the web server or the framework answers without a page', async () => {
    const config = (await import('../../next.config.mjs' as string)) as Record<'mediaRewrites' | 'apiDocsRewrites', () => Array<{ source: string }>>;
    const rewrites = [...config.mediaRewrites(), ...config.apiDocsRewrites()].map((r) => r.source.replace(/:path\*/, 'a/b'));
    expect(rewrites.length).toBeGreaterThan(2);
    for (const p of [...rewrites, '/health', '/_next/static/chunks/a', '/_next/image', '/favicon.ico', '/.well-known/x', '/any/file.css']) for (const v of variants(p)) expect(redirectable(v), v).toBe(false);
  });

  it('only a content page and a race can: the old address leads to the new one', () => {
    for (const route of RENAMED) expect(redirectable(example(route)), route).toBe(true);
    expect(findRedirect([{ fromPath: '/pages/old', toPath: '/pages/new', statusCode: 301 }], '/pages/old/')).toEqual({ location: '/pages/new', status: 301 });
  });
});
