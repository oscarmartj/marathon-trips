import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RacePage from './[locale]/races/[slug]/page';
import type { FromPrice, PackageSummary } from '@/lib/catalogue';
import { formatMoney } from '@/lib/builder';
import { extrasOf } from '@/lib/race-page';
import { detail, packageDetail, SLUG, stubCatalogue } from '@/test/catalogue-fixtures';

// Task 17.6: the race page body. Each section only with data; amounts only as the API's strings through the formatter.

afterEach(() => vi.unstubAllGlobals());

const render = async (locale?: string) => renderToStaticMarkup(await RacePage({ params: Promise.resolve({ ...(locale ? { locale } : {}), slug: SLUG }) }));
const from = (over: Partial<FromPrice> = {}): FromPrice => ({
  currency: 'AUD', perPersonMinor: '259900', totalMinor: '519800', travellers: 2, rooms: 1, occupancy: 2, roomOptionId: 'r1', hotelName: 'Lakeside Hotel',
  participationType: 'runner_with_entry', raceDistanceId: null, priceVersionId: 'v1', computedAt: '2027-01-01T00:00:00.000Z', ...over,
});
const withPackage = (over: Partial<PackageSummary>) => {
  const d = detail();
  d.editions[0]!.packages[0] = { ...d.editions[0]!.packages[0]!, ...over };
  return d;
};

describe('sections only with data (17.6-2)', () => {
  it('a race with nothing but its basics has no figures, no know-before-you-go, no days and no gallery', async () => {
    stubCatalogue({ pkg: packageDetail({ extras: [] }) });
    const html = await render();
    expect(html).toContain('<h1 id="race-title"');
    for (const absent of ['stat-strip', 'Know before you go', 'id="days"', 'gallery-heading', 'Make it more than a race', 'Deposit', 'From ']) expect(html).not.toContain(absent);
    expect(html).not.toContain('See the days');
  });

  it('shows the figures, know-before-you-go and itinerary the API returns, in their order', async () => {
    const d = detail({
      challengeFacts: [{ value: { 'en-AU': '42.2 km' }, label: { 'en-AU': 'Marathon, Saturday' } }, { value: { 'en-AU': 'Ice + gravel' }, label: { 'en-AU': 'Spikes are mandatory' } }],
      knowBeforeYouGo: [{ 'en-AU': 'Gels are not sold here.' }, { 'en-AU': 'Bring spikes.' }],
    });
    d.editions[0]!.itinerary = [
      { date: '2027-10-29', dayNumber: null, title: { 'en-AU': 'Walk the ice' }, text: { 'en-AU': 'Route inspection.' }, raceDay: false },
      { date: '2027-10-30', dayNumber: null, title: { 'en-AU': 'Marathon' }, text: {}, raceDay: true },
      { date: null, dayNumber: 5, title: { 'en-AU': 'Fly out' }, text: {}, raceDay: false },
    ];
    stubCatalogue({ race: d });
    const html = await render();
    expect(html).toContain('42.2 km');
    expect(html).toContain('Ice + gravel');
    expect(html.indexOf('Gels are not sold here.')).toBeLessThan(html.indexOf('Bring spikes.'));
    expect(html).toContain('Know before you go');
    expect(html).toContain('id="days"');
    expect(html).toContain('See the days');
    expect(html.indexOf('Walk the ice')).toBeLessThan(html.indexOf('Fly out'));
    expect(html).toContain('Fri, 29 Oct');
    expect(html).toContain('Day 5');
    // Race day is said in words as well as shown dark.
    expect(html).toMatch(/day-card--race[^]*Sat, 30 Oct · Race day/);
    expect(html.match(/day-card--race/g)).toHaveLength(1);
  });

  it('the accent colour tints the page through --tone; none or an unknown key leaves the brand lime', async () => {
    stubCatalogue({ race: detail({ accent: 'sky' }) });
    expect(await render()).toContain('style="--tone:#7fd6ff"');
    stubCatalogue({ race: detail({ accent: null }) });
    expect(await render()).not.toContain('--tone');
    stubCatalogue({ race: detail({ accent: 'hotpink' }) });
    expect(await render()).not.toContain('--tone');
  });

  it('uses the guide image in the header when there is no main image, and the brand artwork when there is neither', async () => {
    stubCatalogue();
    expect(await render()).toMatch(/class="race-hero__media"><svg class="art"/);
    stubCatalogue({ content: { guides: { [SLUG]: { raceSlug: SLUG, locale: 'en-AU', course: '', climate: '', entry: '', travelTips: '', seoTitle: '', seoDescription: '', publishedAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-02T00:00:00.000Z', heroMedia: { src: '/m/lake.jpg', altText: 'Lake course', decorative: false, width: 800, height: 600 } as never } } } });
    expect(await render()).toMatch(/class="race-hero__media"><img[^>]*alt="Lake course"/);
  });
});

describe('packages (17.6-3): "from" price, deposit and status', () => {
  it('shows "From $X per person" from the API string and says what it corresponds to', async () => {
    stubCatalogue({ race: withPackage({ fromPrice: from() }), pkg: packageDetail({ deposit: { mode: 'per_person', amountMinor: '30000' } }) });
    const html = await render();
    expect(html).toContain(`From ${formatMoney('259900', 'AUD')} per person`);
    expect(html).toContain('Based on two people sharing a room, staying at Lakeside Hotel.');
    expect(html).toContain(`Deposit ${formatMoney('30000', 'AUD')} per person`);
    expect(html).toContain('Open for booking');
    expect(html).not.toContain('For runners who already have a race entry');
  });

  it('puts the amount through the formatter untouched: odd and very large strings are never turned into numbers', async () => {
    for (const minor of ['1', '5', '100', '9007199254740993', '123456789012345678901']) {
      stubCatalogue({ race: withPackage({ fromPrice: from({ perPersonMinor: minor }) }) });
      expect(await render()).toContain(`From ${formatMoney(minor, 'AUD')} per person`);
    }
    expect(formatMoney('9007199254740993', 'AUD')).toContain('90,071,992,547,409.93');
    // A string that is not digits shows no price at all rather than a wrong one.
    stubCatalogue({ race: withPackage({ fromPrice: from({ perPersonMinor: '12.5e3' }) }) });
    expect(await render()).not.toContain('From ');
  });

  it.each([[1, 'a single room'], [2, 'two people sharing a room'], [3, 'three people sharing a room'], [4, 'four people sharing a room']])('occupancy %i reads "%s"', async (occupancy, words) => {
    stubCatalogue({ race: withPackage({ fromPrice: from({ occupancy }) }) });
    expect(await render()).toContain(`Based on ${words}, staying at Lakeside Hotel.`);
  });

  it('says so for a minimum group and for a runner with their own entry; supporters are shown apart', async () => {
    stubCatalogue({ race: withPackage({ fromPrice: from({ rooms: 2, travellers: 4, occupancy: 2, participationType: 'runner_own_entry' }), supporterFromPrice: from({ perPersonMinor: '180000', participationType: 'supporter' }) }) });
    const html = await render();
    expect(html).toContain('Minimum group: 4 travellers in 2 rooms.');
    expect(html).toContain('For runners who already have a race entry.');
    expect(html).toContain(`Supporters from ${formatMoney('180000', 'AUD')} per person`);
  });

  it('shows no "from" price when the API sends none (closed, coming soon, nothing to advertise)', async () => {
    stubCatalogue({ race: withPackage({ saleStatus: 'coming_soon' }) });
    const html = await render();
    expect(html).not.toMatch(/From \$|per person/);
    expect(html).toContain('Coming soon');
  });

  it('describes a percentage and a per-booking deposit; a failed package read only drops the deposit line', async () => {
    stubCatalogue({ pkg: packageDetail({ deposit: { mode: 'percent', bps: 1250 } }) });
    expect(await render()).toContain('Deposit 12.5% of the total');
    stubCatalogue({ pkg: packageDetail({ deposit: { mode: 'per_booking', amountMinor: '50000' } }) });
    expect(await render()).toContain(`Deposit ${formatMoney('50000', 'AUD')} per booking`);
    stubCatalogue({ pkg: null });
    const html = await render();
    expect(html).toContain('Classic weekend');
    expect(html).not.toContain('Deposit');
  });

  it('does nothing arithmetic with money: the page code has no operators on amounts', async () => {
    const { readFileSync } = await import('node:fs');
    const files = ['lib/race-page.ts', 'components/race/race-sections.tsx', 'app/[locale]/races/[slug]/page.tsx'].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
    for (const src of files) expect(src).not.toMatch(/(Minor|amount|price)\w*\s*[-+*/%]\s*\w|Number\(|parseFloat|parseInt|BigInt|toFixed/i);
  });
});

describe('extras (17.6-2)', () => {
  it('lists the excursions and experiences once each, with their descriptions, and leaves out mandatory ones, transfers and meals', () => {
    const base = packageDetail().extras[0]!;
    const a = { ...base, id: 'a', kind: 'excursion', name: { 'en-AU': 'Glacier tour' }, description: { 'en-AU': 'A day on the ice.' } };
    const items = extrasOf([
      { extras: [a, { ...a, id: 'a2' }, { ...base, id: 'b', kind: 'experience', name: { 'en-AU': 'Northern Lights' }, description: {} }, { ...base, id: 'c', kind: 'transfer', name: { 'en-AU': 'Airport transfer' } }, { ...base, id: 'd', kind: 'excursion', mandatory: true, name: { 'en-AU': 'Included tour' } }, { ...base, id: 'e', kind: 'meal', name: { 'en-AU': 'Pasta party' } }] },
      { extras: [{ ...a, id: 'a3' }] },
      null,
    ]);
    expect(items.map((i) => [i.name, i.description])).toEqual([['Glacier tour', 'A day on the ice.'], ['Northern Lights', '']]);
  });

  it('renders the section with names and descriptions and no price', async () => {
    stubCatalogue({ pkg: packageDetail({ extras: [{ ...packageDetail().extras[0]!, name: { 'en-AU': 'Glacier tour' }, description: { 'en-AU': 'A day on the ice.' } }] }) });
    const html = await render();
    expect(html).toContain('Make it more than a race');
    expect(html).toContain('Glacier tour');
    expect(html).toContain('A day on the ice.');
    expect(html).not.toMatch(/\$\s?\d/);
  });
});

describe('alert, final band and claims', () => {
  it('keeps the alert form on id alert-heading while nothing is open, and the buttons point to it', async () => {
    stubCatalogue({ race: withPackage({ saleStatus: 'coming_soon' }) });
    const html = await render();
    expect(html).toContain('id="alert-heading"');
    expect(html).toContain('href="#alert-heading"');
    expect(html).toContain('Be first to know when Sample Marathon opens.');
    expect(html).not.toContain('href="#packages">Build your trip');
  });

  it('with a package open: no alert form, "Build your trip" goes to the packages', async () => {
    stubCatalogue();
    const html = await render();
    expect(html).not.toContain('alert-heading');
    expect(html).toContain('href="#packages">Build your trip');
    expect(html).toContain('Ready to run Sample Marathon?');
  });

  it('adds no accreditation or guarantee wording of its own', async () => {
    stubCatalogue({ race: detail({ accent: 'amber', challengeFacts: [{ value: { 'en-AU': '42.2 km' }, label: { 'en-AU': 'Marathon' } }], knowBeforeYouGo: [{ 'en-AU': 'Bring spikes.' }] }) });
    expect(await render()).not.toMatch(/official|accredit|guarantee/i);
  });

  it('in es-ES the new copy is Spanish', async () => {
    stubCatalogue({ race: withPackage({ fromPrice: from() }) });
    const html = await render('es-ES');
    expect(html).toContain('Desde ');
    expect(html).toContain('por persona');
    expect(html).toContain('Elige tu reto');
    expect(html).not.toContain('Choose your challenge');
  });
});
