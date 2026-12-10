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
const SHARED = ['app/[locale]/layout.tsx', 'components/site-header.tsx', 'components/site-footer.tsx', 'app/fonts.ts', 'lib/seo.ts', 'lib/site-locales.ts', 'lib/content.ts', 'lib/locales.ts', 'app/global-not-found.tsx'];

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

// Task 15.2c (criterion 6): race images and the gallery keep race pages, the list and the home page generated. The media
// components read nothing per request, and the video facade is the only client component among them.
describe('race media keeps public pages generated (15.2c-6)', () => {
  const MEDIA = ['components/media/responsive-image.tsx', 'components/media/media-placeholder.tsx', 'components/media/image-credit.tsx', 'components/media/race-gallery.tsx', 'components/media/video-facade.tsx', 'components/catalogue/race-card.tsx', 'lib/race-media.ts'];
  it.each(MEDIA)('%s uses no per-request API', (rel) => {
    const src = read(rel).replace(/^\s*(\/\/|\*).*$/gm, '');
    expect(src).not.toMatch(/force-dynamic|next\/headers|\bcookies\(|\bheaders\(\)|no-store|unstable_noStore|connection\(\)/);
  });
  it('only the video facade runs in the browser', () => {
    expect(MEDIA.filter((rel) => /^['"]use client['"]/m.test(read(rel)))).toEqual(['components/media/video-facade.tsx']);
  });
  it('the race page renders the gallery and keeps revalidate = 60', () => {
    const page = read('app/[locale]/races/[slug]/page.tsx');
    expect(page).toMatch(/<RaceGallery /);
    expect(page).toMatch(/export const revalidate = 60;/);
  });
});

// Task 15.1: the home page reads the featured races from the cache the panel purges, and stays generated.
describe('the home page refreshes after the featured races change (15.1)', () => {
  it('reads the featured list through a cache tag, never per request', () => {
    expect(read('app/[locale]/page.tsx')).toMatch(/loadHome/);
    expect(read('lib/home.ts')).toMatch(/getFeaturedRaces/);
    const catalogue = read('lib/catalogue.ts');
    expect(catalogue).toMatch(/FEATURED_RACES_TAG = 'featured-races'/);
    expect(catalogue).toMatch(/revalidate: REVALIDATE_SECONDS, \.\.\.\(tags\.length/);
  });

  it('the purge route expires that tag at once and regenerates the home page in every language', () => {
    const route = read('app/admin/(panel)/races/featured/refresh/route.ts');
    expect(route).toMatch(/revalidateTag\(FEATURED_RACES_TAG, \{ expire: 0 \}\)/);
    expect(route).toMatch(/revalidatePath\('\/\[locale\]', 'page'\)/);
    expect(route).toMatch(/POST/);
  });
});

// Task 17.5: the home page's collection links come from a tagged cache the panel purges after a collection changes, and the
// page ships only two small client components (the hero's slide buttons and the alert form).
describe('the new home page stays generated and light (17.5-5)', () => {
  it('reads the collections through a cache tag the purge route expires', () => {
    expect(read('lib/home.ts')).toMatch(/getCollections/);
    expect(read('lib/catalogue.ts')).toMatch(/RACE_COLLECTIONS_TAG = 'race-collections'/);
    expect(read('app/admin/(panel)/races/featured/refresh/route.ts')).toMatch(/revalidateTag\(RACE_COLLECTIONS_TAG, \{ expire: 0 \}\)/);
  });
  it('only the slide buttons and the alert form are client components', () => {
    const client = ['components/home/hero-controls.tsx', 'components/home/home-alert-form.tsx'];
    for (const rel of client) expect(read(rel)).toMatch(/^['"]use client['"]/m);
    for (const rel of ['components/home/hero.tsx', 'components/home/home-sections.tsx', 'components/home/search-band.tsx', 'lib/home.ts', 'app/[locale]/page.tsx']) {
      const src = read(rel);
      expect(src).not.toMatch(/^['"]use client['"]/m);
      expect(src.replace(/^\s*(\/\/|\*).*$/gm, '')).not.toMatch(/force-dynamic|next\/headers|\bcookies\(|\bheaders\(\)|no-store|unstable_noStore|connection\(\)/);
    }
  });
});

// Task 17.1 (criterion 5): the redesign's building blocks are plain server components. Fonts are CSS files bundled by the build.
describe('design foundation adds no client JavaScript (17.1-5)', () => {
  const UI = ['button', 'eyebrow', 'section-heading', 'band', 'art-placeholder', 'race-tile', 'stat-strip', 'day-card', 'card-grid', 'collection-chips'].map((f) => `components/ui/${f}.tsx`);
  it.each(UI)('%s is not a client component and uses no per-request API', (rel) => {
    const src = read(rel);
    expect(src).not.toMatch(/^['"]use client['"]/m);
    expect(src.replace(/^\s*(\/\/|\*).*$/gm, '')).not.toMatch(/force-dynamic|next\/headers|\bcookies\(|\bheaders\(\)|no-store|unstable_noStore|connection\(\)/);
  });
  it('the header and footer are server components', () => {
    for (const rel of ['components/site-header.tsx', 'components/site-footer.tsx']) expect(read(rel)).not.toMatch(/^['"]use client['"]/m);
  });
  it('the fonts come from the self-hosted packages, never from a stylesheet link or an outside host', () => {
    const fonts = read('app/fonts.ts');
    expect(fonts).toMatch(/@fontsource\/archivo-black/);
    expect(fonts).toMatch(/@fontsource-variable\/inter/);
    expect(read('app/[locale]/layout.tsx')).not.toMatch(/fonts\.googleapis|fonts\.gstatic|<link[^>]+stylesheet/);
  });
});
