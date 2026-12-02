import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SITE_LOCALES } from '@mt/shared/locales';
import { SiteLocalesPanel, languageName, nextLocales, purgeSite } from './site-locales-panel';

// Task 12.1 (criterion g): the panel's helpers. The switch itself (step-up, reason, purge) runs end to end in
// e2e/locale-switch.spec.ts.
afterEach(() => vi.unstubAllGlobals());

describe('language switch panel', () => {
  it('builds the list to send: adding once, removing, never touching the others', () => {
    expect(nextLocales(['en-AU'], 'es-ES', true)).toEqual(['en-AU', 'es-ES']);
    expect(nextLocales(['en-AU', 'es-ES'], 'es-ES', true)).toEqual(['en-AU', 'es-ES']);
    expect(nextLocales(['en-AU', 'es-ES'], 'es-ES', false)).toEqual(['en-AU']);
  });

  it('asks this web server to purge with the CSRF header, and reports anything but ok:true as "not live yet"', async () => {
    const fetchFn = vi.fn(async () => Response.json({ ok: true, locales: ['en-AU'] }));
    vi.stubGlobal('fetch', fetchFn);
    expect(await purgeSite()).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('/admin/settings/languages/refresh', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-MT-CSRF': '1' }) }));
    for (const reply of [Response.json({ ok: false }, { status: 503 }), Response.json({ code: 'forbidden' }, { status: 403 }), new Response('x', { status: 200 })]) {
      vi.stubGlobal('fetch', vi.fn(async () => reply));
      expect(await purgeSite()).toBe(false);
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await purgeSite()).toBe(false);
  });

  it('names every language defined in code through the translation layer', () => {
    expect(SITE_LOCALES.map(languageName)).toEqual(['English (Australia)', 'Spanish (Spain)']);
  });

  it('starts with a loading status for screen readers', () => {
    expect(renderToStaticMarkup(<SiteLocalesPanel pinned={null} />)).toContain('role="status"');
  });
});
