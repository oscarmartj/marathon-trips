import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PermissionRegistry } from '../../../src/platform/access/permissions';
import { TestApp, makeApp } from '../../support/auth';
import { allRoutes } from '../../support/routes';

// Task 22.3: who may call each content route, written down. A change of permission, or a new route, has to change this table.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const READ = 'content.content.read';
const WRITE = 'content.content.manage';
const PUBLISH = 'content.content.publish';

/** What the route itself asks for. WRITE routes also need PUBLISH for a row visitors see: publish-permission.test.ts. */
const TABLE: Record<string, string> = {
  'GET /admin/content/:kind': READ,
  'GET /admin/content/:kind/:id': READ,
  'POST /admin/content/:kind': WRITE,
  'PATCH /admin/content/:kind/:id': WRITE,
  'DELETE /admin/content/:kind/:id': WRITE,
  'PUT /admin/content/:kind/:id/pending': WRITE,
  'DELETE /admin/content/:kind/:id/pending': WRITE,
  'POST /admin/content/:kind/:id/pending/publish': PUBLISH,
  'POST /admin/content/:kind/:id/status': PUBLISH,
  'POST /admin/content/pages/:id/legal-review': 'content.legal.review',
  'GET /admin/content/redirects': READ,
  'GET /admin/content/redirects/:id': READ,
  'POST /admin/content/redirects': 'content.redirect.manage',
  'PATCH /admin/content/redirects/:id': 'content.redirect.manage',
  'DELETE /admin/content/redirects/:id': 'content.redirect.manage',
  'GET /admin/site-locales': READ,
  'PUT /admin/site-locales': 'content.locale.manage',
  'GET /content/pages': 'public',
  'GET /content/pages/:slug': 'public',
  'GET /content/guides/:raceSlug': 'public',
  'GET /content/faqs': 'public',
  'GET /content/banners': 'public',
  'GET /content/menu': 'public',
  'GET /content/site': 'public',
  'GET /content/redirects': 'public',
};

/** Permission → when it asks for an authenticator code. */
const STEP_UP: Record<string, string> = {
  'content.content.read': 'never',
  'content.content.manage': 'never',
  'content.content.publish': 'sometimes',
  'content.redirect.manage': 'sometimes',
  'content.legal.review': 'never',
  'content.locale.manage': 'always',
};

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t.close(); });

describe('content routes and their permissions', () => {
  it('every route under the content paths, and every route that asks for a content permission, is in the table', () => {
    const found: Record<string, string> = {};
    for (const r of allRoutes(t.app)) {
      const mark = r.marks[0];
      const key = mark?.type === 'permission' ? mark.key : (mark?.type ?? 'none');
      if (/^(\/admin)?\/content(\/|$)/.test(r.path) || key.startsWith('content.')) found[`${r.method} ${r.path}`] = key;
    }
    expect(found).toEqual(TABLE);
  });

  it('each content permission asks for a code as declared, and none can be given to an API key', () => {
    const defs = t.app.get(PermissionRegistry).all().filter((d) => d.key.startsWith('content.'));
    expect(Object.fromEntries(defs.map((d) => [d.key, d.requiresStepUp ? 'always' : d.stepUpWhen ? 'sometimes' : 'never']))).toEqual(STEP_UP);
    expect(defs.filter((d) => d.apiKeyScopable).map((d) => d.key)).toEqual([]);
  });

  it('no role comes with the publishing permission: only the owner, who holds every permission, has it', async () => {
    const seeded = await t.prisma.role.findMany({ where: { isSystem: true }, select: { key: true, permissions: { select: { permissionKey: true } } } });
    expect(seeded.map((r) => r.key)).toContain('owner');
    expect(seeded.filter((r) => r.permissions.some((p) => p.permissionKey === PUBLISH)).map((r) => r.key)).toEqual([]);
  });
});
