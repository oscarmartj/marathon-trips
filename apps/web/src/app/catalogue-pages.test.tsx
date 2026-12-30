import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Races from './[locale]/races/page';
import RacePage from './[locale]/races/[slug]/page';
import Home from './[locale]/page';
import ConfirmPage from './[locale]/alerts/confirm/page';
import UnsubscribePage from './[locale]/alerts/unsubscribe/page';
import { detail, SLUG, stubCatalogue, summary } from '@/test/catalogue-fixtures';

afterEach(() => vi.unstubAllGlobals());

const races = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await Races({ searchParams: Promise.resolve(sp) }));
const race = async () => renderToStaticMarkup(await RacePage({ params: Promise.resolve({ slug: SLUG }) }));

describe('race finder', () => {
  it('passes combined filters to the API and keeps them selected in the form', async () => {
    const calls = stubCatalogue();
    const html = await races({ distance: 'half', month: '5', country: 'nz', type: 'road', q: 'rotorua', year: '2027' });
    const search = calls.find((c) => c.includes('q=rotorua'))!;
    for (const part of ['distance=half', 'month=5', 'country=NZ', 'type=road', 'year=2027']) expect(search).toContain(part);
    expect(html).toMatch(/<option value="half" selected/);
    expect(html).toMatch(/<option value="5" selected/);
    expect(html).toMatch(/<option value="NZ" selected/);
    expect(html).toMatch(/name="q"[^>]*value="rotorua"/);
  });

  it('is a plain GET form that works without JavaScript', async () => {
    stubCatalogue();
    expect(await races()).toMatch(/<form[^>]*action="\/races"[^>]*method="get"/);
  });

  it('shows a message when nothing matches and when the catalogue is down', async () => {
    stubCatalogue({ search: { items: [], page: 1, pageSize: 12, total: 0 } });
    expect(await races({ month: '2' })).toContain('No races match those filters');
    stubCatalogue({ status: 500 });
    expect(await races()).toContain('cannot be loaded right now');
  });

  it('links to the next page and keeps the filters', async () => {
    stubCatalogue({ search: { items: [summary()], page: 1, pageSize: 12, total: 30 } });
    expect(await races({ distance: 'half' })).toContain('href="/races?distance=half&amp;page=2"');
  });

  it('shows an unconfirmed date visibly on the card', async () => {
    const provisional = summary({ editions: [{ year: 2027, startDate: '2027-05-01', endDate: null, dateStatus: 'provisional', dateConfirmed: false, status: 'announced' }] });
    stubCatalogue({ search: { items: [provisional], page: 1, pageSize: 12, total: 1 } });
    expect(await races()).toContain('Date not yet confirmed');
    stubCatalogue();
    expect(await races()).not.toContain('Date not yet confirmed');
  });
});

describe('race page', () => {
  it('shows the guide, distances, editions and packages from the API', async () => {
    stubCatalogue();
    const html = await race();
    for (const text of ['A fast, flat road course', 'Marathon', 'Half marathon', '2027 edition', 'Classic weekend', 'Open for booking', 'Rotorua, New Zealand']) expect(html).toContain(text);
    expect(html).toContain('href="/races/sample-marathon/build?edition=2027&amp;package=classic"');
  });

  it('shows an unconfirmed date visibly', async () => {
    const d = detail();
    d.editions[0] = { ...d.editions[0]!, dateStatus: 'provisional', dateConfirmed: false };
    stubCatalogue({ race: d });
    expect(await race()).toContain('Date not yet confirmed');
  });

  it('shows no guaranteed-entry, partner or accreditation claim unless the API says so', async () => {
    stubCatalogue();
    expect(await race()).not.toMatch(/guaranteed entry|official partner|accredited/i);
    const d = detail({ claims: ['official_partner'] });
    d.editions[0]!.packages[0]!.guaranteedEntry = true;
    stubCatalogue({ race: d });
    const html = await race();
    expect(html).toContain('Guaranteed entry');
    expect(html).toContain('Official partner');
  });

  it('does not offer to build a package that is not open for booking', async () => {
    const d = detail();
    d.editions[0]!.packages[0]!.saleStatus = 'closed';
    stubCatalogue({ race: d });
    const html = await race();
    expect(html).toContain('Closed');
    expect(html).not.toContain('/build');
  });

  it('offers the waiting list, not a booking, for a package that is full (task 6.5)', async () => {
    for (const [status, label] of [['sold_out', 'Sold out'], ['waitlist', 'Waitlist only']] as const) {
      const d = detail();
      d.editions[0]!.packages[0]!.saleStatus = status;
      stubCatalogue({ race: d });
      const html = await race();
      expect(html).toContain(label);
      expect(html).toContain('Join the waiting list');
      expect(html).not.toContain('Build this package');
    }
  });

  it('says so when an edition has no packages on sale', async () => {
    const d = detail();
    d.editions[0]!.packages = [];
    stubCatalogue({ race: d });
    expect(await race()).toContain('No packages are on sale');
  });

  it('returns not found for an unknown race', async () => {
    stubCatalogue({ race: null });
    await expect(race()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  });
});

describe('opening alerts', () => {
  it('offers the alert form when no package is open, and not when one is', async () => {
    const closed = detail();
    closed.editions[0]!.packages[0]!.saleStatus = 'coming_soon';
    stubCatalogue({ race: closed });
    const html = await race();
    expect(html).toContain('Be first to know when packages open');
    expect(html).toMatch(/<input[^>]*type="email"[^>]*required/);
    expect(html).toContain('Alert me');
    stubCatalogue();
    expect(await race()).not.toContain('Alert me');
  });

  it('offers the alert form for a race with no editions yet', async () => {
    const d = detail();
    d.editions = [];
    stubCatalogue({ race: d });
    expect(await race()).toContain('Alert me');
  });

  it('has confirm and unsubscribe pages that start in a neutral state and stay out of search results', async () => {
    const confirm = renderToStaticMarkup(await ConfirmPage());
    expect(confirm).toContain('Confirm your alert');
    expect(confirm).not.toContain('Confirm my alert'); // the button appears only once a token is found in the link
    const unsubscribe = renderToStaticMarkup(await UnsubscribePage());
    expect(unsubscribe).toContain('Unsubscribe from alerts');
    // Nothing happens on opening: the button appears only once the link has been read in the browser (task 22.6).
    expect(unsubscribe).not.toContain('Unsubscribing');
    expect(unsubscribe).toContain('<noscript>');
  });
});

describe('home page', () => {
  it('lists featured races and still renders when the catalogue is down', async () => {
    stubCatalogue();
    expect(renderToStaticMarkup(await Home())).toContain('Sample Marathon');
    stubCatalogue({ status: 500 });
    const html = renderToStaticMarkup(await Home());
    expect(html).toContain('Choose your next race');
    expect(html).not.toContain('Featured races');
  });
});

describe('home page featured races (15.1)', () => {
  const named = (slug: string, name: string) => summary({ slug, name: { 'en-AU': name } });
  const at = (html: string, text: string) => html.indexOf(text);

  it('shows the races the owner picked, in their order, under the featured heading', async () => {
    stubCatalogue({ featured: [named('b-race', 'Bravo Marathon'), named('a-race', 'Alpha Marathon')], search: { items: [named('z-race', 'Zulu Marathon')], page: 1, pageSize: 12, total: 1 } });
    const html = renderToStaticMarkup(await Home());
    expect(html).toContain('Featured races');
    expect(at(html, 'Bravo Marathon')).toBeGreaterThan(-1);
    expect(at(html, 'Bravo Marathon')).toBeLessThan(at(html, 'Alpha Marathon'));
    expect(html).not.toContain('Zulu Marathon');
    expect(html).not.toContain('Pick your challenge');
  });

  it.each([
    ['nothing is featured', []],
    ['the featured list cannot be read', 'down' as const],
  ])('falls back to the upcoming races when %s', async (_n, featured) => {
    stubCatalogue({ featured, search: { items: [named('z-race', 'Zulu Marathon')], page: 1, pageSize: 12, total: 1 } });
    const html = renderToStaticMarkup(await Home());
    expect(html).toContain('Pick your challenge');
    expect(html).toContain('Zulu Marathon');
    expect(html).not.toContain('Featured races');
  });

  it('asks the API for the featured list with a cache tag the panel can purge', async () => {
    const fetchSpy = stubCatalogue({ featured: [named('a-race', 'Alpha Marathon')] });
    await Home();
    expect(fetchSpy.some((u) => u.endsWith('/catalogue/featured-races'))).toBe(true);
    const mock = (globalThis.fetch as unknown as { mock: { calls: Array<[string, { next?: { tags?: string[]; revalidate?: number } }]> } }).mock.calls;
    const call = mock.find(([u]) => String(u).endsWith('/catalogue/featured-races'))!;
    expect(call[1].next).toEqual({ revalidate: 60, tags: ['featured-races'] });
  });
});

describe('no prices in the browser', () => {
  it('renders no price on the catalogue pages (prices belong to the pricing service)', async () => {
    stubCatalogue();
    expect(await race()).not.toMatch(/\$\s?\d|AUD\s?\d/);
    expect(await races()).not.toMatch(/\$\s?\d|AUD\s?\d/);
  });
});
