import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { setRequestLocale } from '@/lib/locale-server';
import { stubCatalogue } from '@/test/catalogue-fixtures';

const html = (el: unknown) => renderToStaticMarkup(el as never);

afterEach(() => {
  setRequestLocale('en-AU');
  vi.unstubAllGlobals();
});

// Task 17.1 (criterion 3): the header and footer of every public page.
describe('site header', () => {
  it('has the logo, a named main navigation, the dark "Find a race" pill, in that reading order', async () => {
    stubCatalogue({});
    const out = html(await SiteHeader());
    expect(out.indexOf('class="logo"')).toBeGreaterThan(-1);
    expect(out.indexOf('aria-label="Main navigation"')).toBeGreaterThan(out.indexOf('class="logo"'));
    expect(out.indexOf('pill pill--dark')).toBeGreaterThan(out.indexOf('aria-label="Main navigation"'));
    expect(out).toMatch(/<a class="pill pill--dark" href="\/races">Find a race<\/a>/);
    expect(out).toContain('<header class="site-header">');
  });

  it('keeps the menu a plain list of links, so it stacks on a phone with no script and no toggle button', async () => {
    stubCatalogue({});
    const out = html(await SiteHeader());
    expect(out).toMatch(/<nav aria-label="Main navigation"><ul class="nav-list"><li>/);
    expect(out).not.toMatch(/<button|aria-expanded|<script/);
  });

  it('says the same in Spanish, with the language in every address', async () => {
    stubCatalogue({});
    setRequestLocale('es-ES');
    const out = html(await SiteHeader());
    expect(out).toContain('aria-label="Navegación principal"');
    expect(out).toMatch(/<a class="pill pill--dark" href="\/es-ES\/races">Buscar carrera<\/a>/);
  });
});

describe('site footer', () => {
  it('has the brand, the tagline, both link groups with headings, and the rights line', async () => {
    stubCatalogue({});
    const out = html(await SiteFooter());
    expect(out).toContain('A travel agency that thinks like a runner.');
    expect(out).toContain('aria-label="Footer navigation"');
    expect(out).toContain('<h2>Company</h2>');
    expect(out).toContain('<h2>Legal</h2>');
    expect(out).toContain('Tabiso Run. All rights reserved.');
    expect(out).not.toContain('Placeholder footer');
  });

  it('is in Spanish when the page is', async () => {
    stubCatalogue({});
    setRequestLocale('es-ES');
    const out = html(await SiteFooter());
    expect(out).toContain('Una agencia de viajes que piensa como un corredor.');
    expect(out).toContain('Todos los derechos reservados');
  });
});
