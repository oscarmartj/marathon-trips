import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';
import { config } from './proxy';

// Task 22.6: the proxy sets the page Content-Security-Policy, so it may only skip what is really a file.
const runs = (url: string) => unstable_doesMiddlewareMatch({ config, url });
const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const files = (path: string): string[] =>
  existsSync(dir(path))
    ? readdirSync(dir(path), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => `${e.parentPath}/${e.name}`.slice(dir(path).replace(/\/$/, '').length))
    : [];

describe('proxy matcher', () => {
  it.each([
    '/', '/races', '/account', '/admin', '/admin/bookings',
    '/en-AU/pay/card/abc.x', '/pay/card/abc.x', '/pay/secure-fields/a.b', '/pay/embedded/stripe/a.js', '/pay/embedded/simulator/a.css',
    '/en-AU/account/bookings/MT-ABC123.a', '/account/bookings/MT-ABC123.a/cancel', '/admin/bookings/abc.js', '/admin/races/x.png',
    '/es-ES/quotes/q.txt', '/trips/requests/r.json', '/waitlist/w.ico', '/checkout/c.xml', '/races/a.webp', '/pages/a.html',
    // Looks like a listed file but is not one.
    '/en-AU/robots.txt', '/robots.txt/x', '/robotsxtxt', '/sitemapxxml', '/admin/sitemap.xml', '/pages/robots.txt', '/mediax/a.jpg', '/apix.js',
    // No such file in this application: its 404 page carries the policy too.
    '/favicon.ico', '/wp-login.php',
    // Under the build output or the API prefix but neither: Next.js answers these with its HTML 404 page.
    '/api', '/_next', '/_next/x', '/_next/x.js', '/_next/..%2fadmin/x', '/_next/image/x', '/media',
  ])('runs for the page address %s', (url) => expect(runs(url)).toBe(true));

  it.each([
    '/robots.txt', '/sitemap.xml', '/docs/api/openapi.json', '/admin/api-docs/openapi.json',
    '/media/0b0c/hero-800.webp', '/api/health', '/api/auth/staff/session', '/_next/static/chunks/a.js', '/_next/image?url=%2Fa.png&w=64&q=75',
  ])('skips %s', (url) => expect(runs(url)).toBe(false));

  it('skips every file in public/, whatever is added to it', () => {
    for (const file of files('../public')) expect(runs(file), `add ${file} to the matcher in proxy.ts`).toBe(false);
  });

  it('skips every static metadata file under src/app', () => {
    const served = files('./app').filter((f) => /\/(favicon\.ico|(icon|apple-icon|opengraph-image|twitter-image)\d*\.(ico|jpe?g|png|svg|gif)|manifest\.(json|webmanifest)|robots\.txt|sitemap\.xml)$/.test(f));
    for (const file of served) expect(runs(file.replace(/\/\([^)]*\)/g, '')), `add ${file} to the matcher in proxy.ts`).toBe(false);
  });
});
