import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Task 12.1, criterion (i): reading the language switch at render time must not turn the public pages into pages rendered
// per request. These are the incrementally generated public pages and the shared pieces every one of them renders.
const SRC = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

const ISR_PAGES = [
  'app/[locale]/page.tsx',
  'app/[locale]/about/page.tsx',
  'app/[locale]/contact/page.tsx',
  'app/[locale]/faq/page.tsx',
  'app/[locale]/races/page.tsx',
  'app/[locale]/races/[slug]/page.tsx',
  'app/[locale]/races/[slug]/opengraph-image.tsx',
  'app/[locale]/pages/[slug]/page.tsx',
  'app/[locale]/legal/terms/page.tsx',
  'app/[locale]/legal/privacy/page.tsx',
  'app/[locale]/legal/complaints/page.tsx',
];
const SHARED = ['app/[locale]/layout.tsx', 'components/site-header.tsx', 'lib/seo.ts', 'lib/site-locales.ts', 'lib/content.ts', 'lib/locales.ts', 'app/global-not-found.tsx'];

describe('public pages stay incrementally generated (12.1 i)', () => {
  it.each(ISR_PAGES)('%s keeps revalidate = 60 and is not forced to render per request', (rel) => {
    const src = read(rel);
    expect(src).toMatch(/export const revalidate = 60;/);
    expect(src).not.toMatch(/force-dynamic|force-no-store/);
  });

  it.each(SHARED)('%s uses no per-request API (cookies, headers, no-store, force-dynamic)', (rel) => {
    const src = read(rel).replace(/^\s*(\/\/|\*).*$/gm, '');
    expect(src).not.toMatch(/force-dynamic|next\/headers|\bcookies\(|\bheaders\(\)|no-store|unstable_noStore|connection\(\)/);
  });

  it('the layout keeps building languages on first request', () => {
    const src = read('app/[locale]/layout.tsx');
    expect(src).toMatch(/export const dynamicParams = true;/);
    expect(src).toMatch(/export async function generateStaticParams/);
  });
});
