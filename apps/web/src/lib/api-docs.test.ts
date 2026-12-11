import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentSecurityPolicy, usesNonce } from './csp';
import { loadApiDocsStatus, problemOf, publicRequestInterceptor, swaggerOptions, tryItOutMethods } from './api-docs';

afterEach(() => vi.unstubAllGlobals());

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('docs.public_api as the web app reads it (task 18.1)', () => {
  it('is true or false only when the API says so; anything else is unknown (null)', async () => {
    expect(await loadApiDocsStatus(answer({ publicApi: true }) as never)).toBe(true);
    expect(await loadApiDocsStatus(answer({ publicApi: false }) as never)).toBe(false);
    expect(await loadApiDocsStatus(answer({ code: 'not_found' }, 404) as never)).toBeNull();
    expect(await loadApiDocsStatus(answer({ publicApi: 'yes' }) as never)).toBeNull();
    expect(await loadApiDocsStatus(vi.fn(async () => { throw new Error('down'); }) as never)).toBeNull();
  });

  it('reads the status route of the API, cached for a minute like published content', async () => {
    const f = answer({ publicApi: true });
    await loadApiDocsStatus(f as never);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit & { next?: { revalidate?: number } }];
    expect(url).toMatch(/\/docs\/status$/);
    expect(init.next?.revalidate).toBe(60);
  });
});

describe('Swagger UI options (plan 18.1, sections 4 and 10)', () => {
  const node = {} as HTMLElement;

  it('load nothing from elsewhere and read nothing from the address', () => {
    for (const variant of ['public', 'full'] as const) {
      const o = swaggerOptions({ openapi: '3.1.0' }, variant, node);
      expect(o).toMatchObject({ validatorUrl: null, queryConfigEnabled: false, deepLinking: false, useUnsafeMarkdown: false, persistAuthorization: false, tryItOutEnabled: false, docExpansion: 'none', defaultModelsExpandDepth: -1 });
      expect(o.spec).toEqual({ openapi: '3.1.0' });
      expect(o).not.toHaveProperty('url');
      expect(o).not.toHaveProperty('configUrl');
    }
  });

  it('"Try it out" sends only the methods the API allows in the document, and only reads', () => {
    expect(tryItOutMethods({ 'x-mt-try-it-out': ['get'] })).toEqual(['get']);
    expect(tryItOutMethods({ 'x-mt-try-it-out': [] })).toEqual([]);
    expect(tryItOutMethods({ 'x-mt-try-it-out': ['get', 'post', 'delete'] })).toEqual(['get']);
    expect(tryItOutMethods({})).toEqual([]);
    expect(swaggerOptions({ 'x-mt-try-it-out': [] }, 'full', node).supportedSubmitMethods).toEqual([]);
  });

  it('the public page never sends the visitor’s cookies and adds no header (review 5)', () => {
    const o = swaggerOptions({}, 'public', node);
    const req = { url: '/api/catalogue/races', method: 'GET', headers: { accept: 'application/json' } };
    const out = (o.requestInterceptor as typeof publicRequestInterceptor)({ ...req, headers: { ...req.headers } });
    expect(out.credentials).toBe('omit');
    expect(out.headers).toEqual(req.headers);
    expect(Object.keys(out).sort()).toEqual(['credentials', 'headers', 'method', 'url']);
    expect(swaggerOptions({}, 'full', node)).not.toHaveProperty('requestInterceptor');
  });

  it('turns API answers into the notices the pages show', () => {
    expect(problemOf(404, 'public')).toBe('off');
    expect(problemOf(404, 'full')).toBe('unavailable');
    expect(problemOf(401, 'full')).toBe('signIn');
    expect(problemOf(403, 'full')).toBe('forbidden');
    expect(problemOf(502, 'public')).toBe('unavailable');
  });
});

describe('Content-Security-Policy of the documentation pages (criterion 5)', () => {
  it('is exactly the policy of the pages around them: no directive is widened', () => {
    // The public page is incrementally generated: the static policy, like /faq.
    expect(usesNonce('/docs/api')).toBe(false);
    expect(usesNonce('/faq')).toBe(false);
    // The panel view is dynamic: the nonce policy of every panel page, like /admin/integrations.
    expect(usesNonce('/admin/api-docs')).toBe(true);
    expect(usesNonce('/admin/integrations')).toBe(true);
    const fixed = contentSecurityPolicy({ dev: false });
    expect(fixed).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; manifest-src 'self'; worker-src 'self' blob:",
    );
  });
});

describe('the documents next to their pages', () => {
  it('are rewrites to the API proxy, so the API decides who reads them', async () => {
    const { apiDocsRewrites } = await import('../../next.config.mjs' as string);
    expect(apiDocsRewrites()).toEqual([
      { source: '/docs/api/openapi.json', destination: '/api/docs/public/openapi.json' },
      { source: '/admin/api-docs/openapi.json', destination: '/api/admin/docs/openapi.json' },
    ]);
  });
});
