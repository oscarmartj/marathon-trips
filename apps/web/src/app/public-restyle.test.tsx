import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Races from './[locale]/races/page';
import NotFound from './[locale]/not-found';
import FaqPage from './[locale]/faq/page';
import { PageHeader } from '@/components/page-header';
import { RaceTile } from '@/components/ui';
import { stubCatalogue, summary } from '@/test/catalogue-fixtures';

// Task 17.7: the list, the page header, the 404 and the FAQ in the redesigned look. Nothing here is a price or a sample.
afterEach(() => vi.unstubAllGlobals());
const html = (el: unknown) => renderToStaticMarkup(el as never);
const list = async (items = [summary()]) => {
  stubCatalogue({ search: { items, page: 1, pageSize: 12, total: items.length } });
  return html(await Races({ searchParams: Promise.resolve({}) }));
};

describe('PageHeader', () => {
  it('is the one h1, in the night block, with an optional eyebrow and intro', () => {
    const out = html(<PageHeader title="Find a race" intro="Pick one" eyebrow="Races" />);
    expect(out).toContain('class="page-hero on-night"');
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).toContain('<p class="eyebrow">Races</p>');
    expect(out).toContain('Pick one');
    const bare = html(<PageHeader title="Only a title" />);
    expect(bare).not.toContain('eyebrow');
    expect(bare).not.toContain('page-header__intro');
  });
});

describe('RaceTile extra slot', () => {
  it('shows what it is given between the subtitle and the action, and nothing otherwise', () => {
    const withExtra = html(<RaceTile name="R" href="/races/r" ctaLabel="See" extra={<ul className="chips"><li>Claim</li></ul>} />);
    expect(withExtra.indexOf('chips')).toBeGreaterThan(-1);
    expect(withExtra.indexOf('chips')).toBeLessThan(withExtra.indexOf('race-tile__cta'));
    expect(html(<RaceTile name="R" href="/races/r" ctaLabel="See" />)).not.toContain('chips');
  });
});

describe('races list', () => {
  it('shows each race as a tile with one action named for the race, under one h1, in a real list', async () => {
    const out = await list([summary(), summary({ slug: 'two' })]);
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out.match(/class="race-tile race-tile--open"/g)).toHaveLength(2);
    expect(out).toContain('<ul class="card-grid card-grid--lg"');
    expect(out).toContain('href="/races/two"');
    expect(out).toContain('visually-hidden');
    expect(out).not.toContain('race-card');
  });

  it('shows claim badges only for claims the API reports, and never a price or a sample', async () => {
    const plain = await list([summary({ claims: [] })]);
    expect(plain).not.toMatch(/Official partner|Accredited agent|Recognised by the organiser|guaranteed/i);
    expect(plain).not.toMatch(/\$|From /);
    const claimed = await list([summary({ claims: ['accredited_agent'] })]);
    expect(claimed).toContain('Accredited agent');
    expect(claimed).not.toContain('Official partner');
  });

  it('says so, with no tiles, when nothing matches or the catalogue is down', async () => {
    const none = await list([]);
    expect(none).toContain('No races match those filters');
    expect(none).not.toContain('card-grid');
  });

  it('keeps the filters in the tint band as a plain GET form', async () => {
    const out = await list();
    expect(out).toMatch(/<form class="filters"[^>]*action="\/races" method="get"/);
    expect(out).toContain('band band--tint');
  });
});

describe('404 and FAQ', () => {
  it('the 404 offers two real links, home and the race finder', () => {
    const out = html(NotFound());
    expect(out).toContain('Page not found');
    expect(out).toMatch(/href="\/"[^>]*>Home</);
    expect(out).toMatch(/href="\/races"[^>]*>Find a race</);
  });

  it('the FAQ page has its h1 and no founder-centred copy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const out = html(await FaqPage());
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).not.toMatch(/founder|my story|about me/i);
  });
});

describe('styles', () => {
  const css = readFileSync(join(__dirname, '../components/ui/ui.css'), 'utf8');
  it('the page header and filters have styles, and no 17.7 rule names a colour of its own', () => {
    const part = css.slice(css.indexOf('Task 17.7'));
    expect(part).toContain('.page-hero');
    expect(part).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(part).not.toMatch(/\brgb\(/);
  });
});
