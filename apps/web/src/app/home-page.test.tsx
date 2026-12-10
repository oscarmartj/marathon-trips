import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicImage } from '@mt/shared';
import Home from './[locale]/page';
import { HeroControls } from '@/components/home/hero-controls';
import { detail, stubCatalogue, summary } from '@/test/catalogue-fixtures';

// Task 17.5: the new home page, rendered on the server (what a visitor gets with JavaScript off). The slide buttons, the pause
// button and the alert form's behaviour run in e2e/home-page.spec.ts.

afterEach(() => vi.unstubAllGlobals());

const render = async () => renderToStaticMarkup(await Home());
const src = (kind: string, w: number, h: number) => ({ url: `/media/0190a0b0-0000-7000-8000-000000000001/${kind}-${w}.webp`, width: w, height: h });
const image = (): PublicImage => ({
  alt: 'Runners', width: 2400, height: 1600, credit: null, licenceUrl: null,
  sources: { card: [src('card', 480, 360), src('card', 960, 720)], hero: [src('hero', 960, 540), src('hero', 1600, 900)], full: [src('full', 480, 320)], og: { url: '/media/x/og-1200.jpg', width: 1200, height: 630 } },
});
const noPackages = detail({ editions: [{ year: 2027, startDate: '2027-05-01', endDate: null, dateStatus: 'confirmed', dateConfirmed: true, status: 'announced', notes: {}, packages: [] }] });
const named = (slug: string, name: string, over = {}) => summary({ slug, name: { 'en-AU': name }, ...over });

describe('hero (17.5-1)', () => {
  it('the headline is the agency line and names no destination, whichever races are featured', async () => {
    stubCatalogue({ featured: [named('polar', 'Polar Circle Marathon', { city: 'Kangerlussuaq', countryCode: 'GL' })] });
    const html = await render();
    const h1 = /<h1[^>]*>([^<]*)<\/h1>/.exec(html)![1]!;
    expect(h1).toBe('Run the world. We sort the travel.');
    expect(h1).not.toMatch(/Polar|Kangerlussuaq|Greenland/);
  });
  it('shows the first slide with no JavaScript: only slide 0 is active, and the buttons are not in the server markup', async () => {
    stubCatalogue({ featured: [named('a', 'Alpha Marathon'), named('b', 'Bravo Marathon')] });
    const html = await render();
    expect([...html.matchAll(/<div class="home-hero__slide"[^>]*>/g)].map((m) => m[0]!.includes('data-active="true"'))).toEqual([true, false]);
    expect(html).toContain('href="/races/a"');
    expect(html).not.toContain('home-hero__controls');
    expect(renderToStaticMarkup(<HeroControls labels={['A', 'B']} groupLabel="g" pauseLabel="p" playLabel="q" />)).toBe('');
  });
  it('uses each race main image (hero crop), the first loaded at once; a race with no image gets the brand artwork', async () => {
    stubCatalogue({ featured: [named('a', 'Alpha Marathon', { mainImage: image() }), named('b', 'Bravo Marathon')] });
    const html = await render();
    const slides = html.slice(html.indexOf('home-hero__slides'), html.indexOf('home-hero__content'));
    expect(slides).toMatch(/<img [^>]*\/hero-[^>]*loading="eager"/);
    expect(slides).toContain('class="art"');
  });
  it('with no featured race it is a dignified brand block: artwork, headline, buttons, no caption and no slide buttons', async () => {
    stubCatalogue();
    const html = await render();
    expect(html).toContain('class="home-hero__slide"');
    expect(html).toMatch(/<svg class="art"/);
    expect(html).not.toContain('home-hero__caption');
    expect(html).toContain('Choose your next race');
    expect(html).toContain('How it works');
  });
});

describe('search band (17.5-2)', () => {
  it('is a GET form to the race list with place, month and distance as the filters the list understands', async () => {
    stubCatalogue();
    const html = await render();
    const form = html.slice(html.indexOf('class="home-search"') - 80, html.indexOf('</form>', html.indexOf('class="home-search"')));
    expect(form).toMatch(/<form[^>]*action="\/races"[^>]*method="get"|<form[^>]*method="get"[^>]*action="\/races"/);
    for (const name of ['q', 'month', 'distance']) expect(form).toMatch(new RegExp(`name="${name}"`));
    for (const label of ['Race or place', 'Month', 'Distance']) expect(form).toContain(`>${label}</label>`);
    expect(form).toContain('<option value="12">December</option>');
    expect(form).toContain('<option value="marathon">Marathon</option>');
  });
});

describe('collections and tiles (17.5-3)', () => {
  it('chips: All races first, then each collection linking the list filtered by it; none when there are no collections', async () => {
    stubCatalogue({ featured: [named('a', 'Alpha Marathon')], collections: [{ slug: 'leaving-soon', name: { 'en-AU': 'Leaving soon' }, description: {}, automatic: true, raceCount: 1 }, { slug: 'big-city', name: { 'en-AU': 'Big city classics' }, description: {}, automatic: false, raceCount: 2 }] });
    const html = await render();
    expect(html).toMatch(/aria-label="Race collections"/);
    expect(html).toContain('href="/races?collection=leaving-soon"');
    expect(html).toContain('href="/races?collection=big-city"');
    expect(html.indexOf('All races')).toBeLessThan(html.indexOf('Big city classics'));
    stubCatalogue({ featured: [named('a', 'Alpha Marathon')] });
    expect(await render()).not.toContain('Race collections');
  });
  it('open races first, then coming soon with the alert link; the states and dates come from the catalogue', async () => {
    stubCatalogue({ featured: [named('soon-race', 'Soon Marathon'), named('open-race', 'Open Marathon')], details: { 'soon-race': noPackages, 'open-race': detail() } });
    const html = await render();
    const tiles = html.slice(html.indexOf('id="races"'));
    expect(tiles.indexOf('Open Marathon')).toBeLessThan(tiles.indexOf('Soon Marathon'));
    expect(tiles).toContain('Open for booking · 1 May 2027');
    expect(tiles).toContain('Coming soon · 1 May 2027');
    expect(tiles).toMatch(/href="\/races\/open-race"[^>]*>See the race/);
    expect(tiles).toMatch(/href="#alerts"[^>]*>Tell me when it opens/);
    expect(tiles).toContain('race-tile--coming-soon');
  });
  it('an unconfirmed date says so; a race with no date shows no date; a detail that cannot be read claims no state', async () => {
    const provisional = named('p', 'Provisional Marathon', { editions: [{ year: 2027, startDate: '2027-05-01', endDate: null, dateStatus: 'provisional', dateConfirmed: false, status: 'announced' }] });
    const undated = named('u', 'Undated Marathon', { editions: [] });
    stubCatalogue({ featured: [provisional, undated, named('g', 'Gone Marathon')], details: { p: detail(), u: detail(), g: null } });
    const all = await render();
    const html = all.slice(all.indexOf('id="races"'));
    expect(html).toContain('Open for booking · 1 May 2027 (date to be confirmed)');
    const article = (name: string) => html.split('<article').find((a) => a.includes(`>${name}</h3>`))!;
    expect(article('Undated Marathon')).toContain('race-tile__eyebrow">Open for booking</p>');
    expect(article('Gone Marathon')).toContain('race-tile__eyebrow">1 May 2027</p>');
    expect(article('Gone Marathon')).toContain('See the race');
  });
  it('never invents races: with none in the catalogue there is no race section, chips, alert band or sample name', async () => {
    stubCatalogue({ status: 500 });
    const html = await render();
    for (const gone of ['id="races"', 'Race collections', 'id="alerts"', 'Where will you run next?']) expect(html).not.toContain(gone);
    expect(html).not.toMatch(/Polar|Greenland|\[Race name\]|\[DATES\]/);
  });
});

describe('steps, commitments and alerts (17.5-4)', () => {
  it('shows the four steps and the four commitments, in the agency voice with no founder', async () => {
    stubCatalogue({ status: 500 });
    const html = await render();
    expect(html).toContain('You run. We handle the rest.');
    expect(html).toMatch(/<ol class="card-grid card-grid--sm">/);
    for (const n of ['01', '02', '03', '04']) expect(html).toContain(`>${n}</p>`);
    expect(html).toContain('A travel agency that thinks like a runner');
    expect(html.match(/<ul class="home-why__list">(.*?)<\/ul>/)![1]!.match(/<li>/g)).toHaveLength(4);
    expect(html).not.toMatch(/founder|Óscar|Oscar|our story/i);
  });
  it('the alert band lists only the races that are coming soon, and is left out when there are none', async () => {
    stubCatalogue({ featured: [named('soon-race', 'Soon Marathon'), named('open-race', 'Open Marathon')], details: { 'soon-race': noPackages, 'open-race': detail() } });
    const html = await render();
    const band = html.slice(html.indexOf('id="alerts"'));
    expect(band).toContain('Your race not open yet?');
    expect(band).toMatch(/<option value="soon-race"[^>]*>Soon Marathon<\/option>/);
    expect(band).not.toContain('<option value="open-race">');
    stubCatalogue({ featured: [named('open-race', 'Open Marathon')] });
    expect(await render()).not.toContain('Your race not open yet?');
  });
  it('makes no claim of official status, accreditation or guaranteed entry, and shows no price', async () => {
    stubCatalogue({ featured: [named('a', 'Alpha Marathon')] });
    const html = await render();
    expect(html).not.toMatch(/official|accredit|guarantee/i);
    expect(html).not.toMatch(/\$\s?\d|AUD\s?\d/);
  });
});
