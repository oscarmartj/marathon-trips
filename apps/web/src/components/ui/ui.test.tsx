import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { setRequestLocale } from '@/lib/locale-server';
import { ArtPlaceholder, Band, Button, CardGrid, CollectionChips, DayCard, Eyebrow, RaceTile, SectionHeading, StatStrip, pillClass } from '.';

const html = (el: unknown) => renderToStaticMarkup(el as never);
const here = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const css = here('ui.css');
const globals = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

describe('Button', () => {
  it('renders each variant as a link with its pill classes', () => {
    for (const v of ['lime', 'dark', 'outline-light', 'outline-dark'] as const) {
      const out = html(<Button href="/races" variant={v}>Go</Button>);
      expect(out).toContain(`class="pill pill--${v}"`);
      expect(out).toContain('href="/races"');
    }
    expect(html(<Button href="/races" size="lg">Go</Button>)).toContain('pill pill--lime pill--lg');
  });

  it('puts site paths in the request language, leaves in-page and outside addresses alone, and marks outside links', () => {
    setRequestLocale('es-ES');
    expect(html(<Button href="/races">Go</Button>)).toContain('href="/es-ES/races"');
    expect(html(<Button href="#alerts">Go</Button>)).toContain('href="#alerts"');
    setRequestLocale('en-AU');
    expect(html(<Button href="https://example.com">Go</Button>)).toContain('rel="noopener noreferrer"');
  });

  it('renders a real button when there is no address, and passes its attributes through', () => {
    const out = html(<Button variant="dark" disabled type="submit">Send</Button>);
    expect(out).toMatch(/^<button type="submit" disabled="" class="pill pill--dark">Send<\/button>$/);
    expect(html(<Button>Plain</Button>)).toContain('type="button"');
  });

  it('exposes the class names for anything else that must look like a pill', () => {
    expect(pillClass('dark', 'lg', 'x')).toBe('pill pill--dark pill--lg x');
  });
});

describe('Eyebrow, SectionHeading and Band', () => {
  it('an eyebrow is a paragraph, not a heading', () => {
    expect(html(<Eyebrow>Pick your challenge</Eyebrow>)).toBe('<p class="eyebrow">Pick your challenge</p>');
  });

  it('a section heading is an h2 by default, an h3 on request, with the eyebrow above it and none when absent', () => {
    const out = html(<SectionHeading eyebrow="Pick" title="Where next?" id="races-h" />);
    expect(out).toMatch(/<p class="eyebrow">Pick<\/p><h2 id="races-h" class="section-heading__title">Where next\?<\/h2>/);
    expect(html(<SectionHeading title="Sub" level={3} />)).toContain('<h3 ');
    expect(html(<SectionHeading title="Plain" />)).not.toContain('eyebrow');
  });

  it('a band is a region named by its heading, with the container inside, and only night marks itself dark', () => {
    const night = html(<Band tone="night" labelledBy="h"><h2 id="h">Hi</h2></Band>);
    expect(night).toContain('class="band band--night on-night"');
    expect(night).toContain('aria-labelledby="h"');
    expect(night).toContain('<div class="container band__inner">');
    for (const tone of ['surface', 'tint', 'lime', 'red'] as const) {
      const out = html(<Band tone={tone}>x</Band>);
      expect(out).toContain(`band--${tone}`);
      expect(out).not.toContain('on-night');
    }
    expect(html(<Band size="sm">x</Band>)).toContain('band--sm');
  });
});

describe('ArtPlaceholder', () => {
  it('is decorative, keeps its ratio, loads nothing and is stable for the same seed', () => {
    const out = html(<ArtPlaceholder ratio="16:9" seed="Polar" />);
    expect(out).toContain('aria-hidden="true"');
    expect(out).toContain('viewBox="0 0 800 450"');
    expect(out).toContain('--art-ratio:800 / 450');
    expect(out).not.toMatch(/<image|<img|href=|url\(/);
    expect(html(<ArtPlaceholder seed="Polar" />)).toBe(html(<ArtPlaceholder seed="Polar" />));
  });

  it('offers three compositions across seeds, in both tones', () => {
    const variants = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((s) => /data-art="(\d)"/.exec(html(<ArtPlaceholder seed={s} />))![1]));
    expect(variants.size).toBe(3);
    expect(html(<ArtPlaceholder tone="tint" />)).toContain('#eef1f4');
  });
});

describe('RaceTile', () => {
  const base = { name: 'Polar Circle Marathon', href: '/races/polar', ctaLabel: 'See the race' };

  it('an open tile: name heading, eyebrow, subtitle, one lime link that also names the race for screen readers', () => {
    const out = html(<RaceTile {...base} eyebrow="Open for booking · 30 to 31 Oct 2027" subtitle="Kangerlussuaq, Greenland" />);
    expect(out).toContain('race-tile--open');
    expect(out).toContain('<h3 class="race-tile__name">Polar Circle Marathon</h3>');
    expect(out).toContain('Open for booking · 30 to 31 Oct 2027');
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain('pill--lime');
    expect(out).toContain('See the race<span class="visually-hidden">: Polar Circle Marathon</span>');
  });

  it('a coming-soon tile uses the outlined action and points at the alerts form', () => {
    const out = html(<RaceTile {...base} href="#alerts" ctaLabel="Tell me when it opens" variant="coming-soon" headingLevel={2} />);
    expect(out).toContain('race-tile--coming-soon');
    expect(out).toContain('pill--outline-light');
    expect(out).toContain('href="#alerts"');
    expect(out).toContain('<h2 ');
  });

  it('shows the given photo, or the placeholder art when there is none, and omits empty lines instead of inventing them', () => {
    expect(html(<RaceTile {...base} media={<img src="/x.jpg" alt="" />} />)).toContain('<img src="/x.jpg"');
    const bare = html(<RaceTile {...base} />);
    expect(bare).toContain('class="art"');
    expect(bare).not.toContain('race-tile__eyebrow');
    expect(bare).not.toContain('race-tile__subtitle');
  });
});

describe('StatStrip', () => {
  it('is a description list that reads each label with its value, at most four, and nothing when empty', () => {
    const out = html(<StatStrip stats={[{ value: '42.2 km', label: 'Marathon' }, { value: '21.1 km', label: 'Half' }, { value: '-5 °C', label: 'Race day' }, { value: 'Ice', label: 'Surface' }, { value: 'x', label: 'Fifth' }]} />);
    expect(out).toContain('<dl class="stat-strip">');
    expect(out).toContain('<dt class="stat-strip__label">Marathon</dt><dd class="stat-strip__value">42.2 km</dd>');
    expect(out.match(/<dt /g)).toHaveLength(4);
    expect(html(<StatStrip stats={[]} />)).toBe('');
  });
});

describe('DayCard and CardGrid', () => {
  it('a day card has its date label, a heading and optional text; race day is a modifier', () => {
    const out = html(<DayCard label="Sat 30 Oct" title="Marathon" text="42.2 km." raceDay />);
    expect(out).toContain('day-card day-card--race');
    expect(out).toContain('<h3 class="day-card__title">Marathon</h3>');
    expect(html(<DayCard label="Day 1" title="Fly in" headingLevel={4} />)).not.toContain('day-card__text');
    expect(html(<DayCard label="Day 1" title="Fly in" headingLevel={4} />)).toContain('<h4 ');
  });

  it('a card grid is a real list with one item per child; ordered makes it an ol', () => {
    const out = html(<CardGrid ordered min="sm"><DayCard label="a" title="A" /><DayCard label="b" title="B" /></CardGrid>);
    expect(out).toMatch(/^<ol class="card-grid card-grid--sm">/);
    expect(out.match(/<li>/g)).toHaveLength(2);
    expect(html(<CardGrid label="Races"><p>x</p></CardGrid>)).toContain('<ul class="card-grid card-grid--md" aria-label="Races">');
  });
});

describe('CollectionChips', () => {
  const items = [{ label: 'All races', href: '/races', current: true }, { label: 'Leaving soon', href: '/races?collection=leaving-soon' }];

  it('is a named navigation of links; the current one says so, the others do not', () => {
    const out = html(<CollectionChips items={items} label="Collections" />);
    expect(out).toContain('<nav aria-label="Collections">');
    expect(out).toMatch(/collection-chip--current" aria-current="page" href="\/races">All races/);
    expect(out.match(/aria-current/g)).toHaveLength(1);
    expect(out).toContain('href="/races?collection=leaving-soon"');
  });

  it('renders nothing without chips', () => {
    expect(html(<CollectionChips items={[]} label="Collections" />)).toBe('');
  });
});

describe('styles: focus, target size, motion, no outside hosts', () => {
  it('the global rule gives every focusable element a visible ring, and nothing in the new styles removes it', () => {
    expect(globals).toMatch(/:focus-visible \{ outline: 3px solid var\(--color-focus\)/);
    expect(css).not.toMatch(/outline:\s*(none|0)\b/);
  });

  it('keeps the ring visible on the coloured bands: lime on night and on red, blue on lime and on the tint', () => {
    expect(globals).toContain('.on-night :focus-visible { outline-color: var(--color-accent)');
    expect(css).toMatch(/\.band--red :focus-visible \{ outline-color: var\(--color-accent\)/);
    expect(css).toMatch(/\.band--lime :focus-visible, \.band--tint :focus-visible \{ outline-color: var\(--color-focus\)/);
  });

  it('pills, chips, menu links and footer links are at least 2.75rem (44 px) tall; WCAG 2.5.8 needs 24 px', () => {
    for (const sel of ['.pill', '.collection-chip', '.site-nav .nav-list a', '.site-footer .nav-list a', '.site-header .logo']) {
      const rule = new RegExp(`${sel.replace(/[.\s]/g, (c) => (c === '.' ? '\\.' : '\\s+'))}\\s*\\{[^}]*min-height:\\s*2\\.75rem`);
      expect(css, sel).toMatch(rule);
    }
  });

  it('wraps rather than overflows: grids use min() and min-width: 0, and long words break', () => {
    expect(css).toMatch(/minmax\(min\(100%, var\(--card-min/);
    expect(css).toMatch(/\.card-grid > li \{ min-width: 0/);
    expect(css).toMatch(/\.pill \{[^}]*max-width: 100%/);
    expect(css).toMatch(/\.race-tile__name \{[^}]*overflow-wrap: anywhere/);
  });

  it('adds only a colour transition, which the global reduced-motion rule switches off', () => {
    expect(css.match(/transition:[^;]+;/g)!.every((t) => /^transition: background-color/.test(t))).toBe(true);
    expect(css).not.toMatch(/@keyframes|animation:/);
    expect(globals).toMatch(/prefers-reduced-motion: reduce\) \{ \* \{ animation: none !important; transition: none !important/);
  });

  it('names no colour of its own and loads nothing from outside', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/https?:|@import/);
  });

  it('the new components are server components with no per-request API', () => {
    for (const f of ['button', 'eyebrow', 'section-heading', 'band', 'art-placeholder', 'race-tile', 'stat-strip', 'day-card', 'card-grid', 'collection-chips', 'index']) {
      const src = here(`${f}.${f === 'index' ? 'ts' : 'tsx'}`);
      expect(src, f).not.toMatch(/^['"]use client['"]/m);
      expect(src.replace(/^\s*(\/\/|\*).*$/gm, ''), f).not.toMatch(/next\/headers|\bcookies\(|no-store|force-dynamic/);
    }
  });
});
