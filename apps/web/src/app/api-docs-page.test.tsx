import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicDocsPage from '@/app/[locale]/docs/api/page';
import AdminDocsPage from '@/app/admin/(panel)/api-docs/page';
import { SiteFooter } from '@/components/site-footer';
import { contentSecurityPolicy } from '@/lib/csp';
import { setRequestLocale } from '@/lib/locale-server';
import { proxy } from '@/proxy';
import { resolveAsync } from '@/test/resolve-async';

vi.mock('@/lib/server-session', () => ({
  getStaffSession: async () => ({ userId: 'u', email: 'o@example.com', isOwner: true, permissions: [], stepUpValidUntil: null, stepUpBySession: false, freshCodeRequired: [], enabledModules: [] }),
}));

const html = (el: unknown) => renderToStaticMarkup(el as never);

/** The API as the pages see it: docs.public_api answers `status` (or the API is down), menus are empty. */
function api(status: boolean | 'down') {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith('/docs/status')) {
      if (status === 'down') throw new Error('connect ECONNREFUSED');
      return new Response(JSON.stringify({ publicApi: status }), { status: 200 });
    }
    if (url.includes('/content/menu')) return new Response(JSON.stringify({ header: [], footer_company: [], footer_legal: [] }), { status: 200 });
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  }));
}

afterEach(() => {
  setRequestLocale('en-AU');
  vi.unstubAllGlobals();
});

describe('/docs/api (task 18.1)', () => {
  it('is a 404 only when the API says docs.public_api is off', async () => {
    api(false);
    await expect(PublicDocsPage()).rejects.toMatchObject({ digest: expect.stringContaining('404') });
  });

  it('with the flag on: brand title, introduction, link to the JSON and the Swagger section, all in Australian English', async () => {
    api(true);
    const out = html(await PublicDocsPage());
    expect(out).toContain('<h1>Tabiso Run API</h1>');
    expect(out).toContain('href="/docs/api/openapi.json"');
    expect(out).toContain('aria-labelledby="api-operations"');
    expect(out).toContain('Loading the API description');
  });

  it('when the status cannot be read (API down at build time) the page is still rendered (review 6)', async () => {
    api('down');
    const out = html(await PublicDocsPage());
    expect(out).toContain('<h1>Tabiso Run API</h1>');
  });

  it('is translated', async () => {
    api(true);
    const out = html(await PublicDocsPage({ params: Promise.resolve({ locale: 'es-ES' }) }));
    expect(out).toContain('<h1>API de Tabiso Run</h1>');
    expect(out).toContain('Operaciones');
  });
});

describe('/admin/api-docs', () => {
  it('points Swagger UI at the full document', async () => {
    const out = html(await resolveAsync(AdminDocsPage() as never));
    expect(out).toContain('<h1>API documentation</h1>');
    expect(out).toContain('href="/admin/api-docs/openapi.json"');
  });
});

describe('footer "API" link (criterion 6)', () => {
  it('only while the flag is on; off or unknown, no link', async () => {
    api(true);
    expect(html(await SiteFooter())).toMatch(/<a href="\/docs\/api">API<\/a>/);
    api(false);
    expect(html(await SiteFooter())).not.toContain('/docs/api');
    api('down');
    expect(html(await SiteFooter())).not.toContain('/docs/api');
  });
});

describe('the proxy gives the documentation pages the same policy as their neighbours (criterion 5)', () => {
  const csp = async (path: string) => (await proxy(new NextRequest(new URL(path, 'http://localhost:3000')))).headers.get('content-security-policy')!;
  const noNonce = (p: string) => p.replace(/'nonce-[^']+'/, "'nonce-X'");

  it('/docs/api and /es-ES/docs/api: the static page policy, unchanged', async () => {
    api(true);
    const expected = contentSecurityPolicy({ dev: process.env.NODE_ENV !== 'production' });
    expect(await csp('/docs/api')).toBe(expected);
    expect(await csp('/es-ES/docs/api')).toBe(expected);
    expect(await csp('/faq')).toBe(expected);
  });

  it('/admin/api-docs: the panel nonce policy, identical to another panel page', async () => {
    api(true);
    expect(noNonce(await csp('/admin/api-docs'))).toBe(noNonce(await csp('/admin/integrations')));
    expect(await csp('/admin/api-docs')).toContain("'strict-dynamic'");
  });
});
