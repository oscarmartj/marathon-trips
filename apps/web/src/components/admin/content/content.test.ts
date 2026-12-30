import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminRaceQuerySchema, BANNER_TONES, CONTENT_KINDS, MENU_LOCATIONS, PAGE_KINDS, REDIRECT_CODES } from '@mt/shared';
import { describe, expect, it } from 'vitest';
import { ADMIN_KINDS, HAS_STATUS, contentInitial, loadAllPages, racePagePath } from '@/lib/content-admin';
import { t } from '@/lib/i18n';
import { catalogueError } from '../catalogue/kit';
import { summaryOf } from './content-manager';

const PARAMS = { kind: 'x', name: 'x', path: 'x', slug: 'x', locale: 'x', status: 'x', race: 'x', question: 'x', message: 'x', place: 'x', label: 'x', href: 'x', from: 'x', to: 'x', code: 'x', state: 'x', when: 'x', src: 'x', alt: 'x' };

describe('content manager copy', () => {
  it('every literal message key used by the content manager exists', () => {
    const keys = new Set<string>();
    const files = [
      ...readdirSync(__dirname).filter((f) => f.endsWith('.tsx')).map((f) => join(__dirname, f)),
      join(__dirname, '../../../app/admin/(panel)/content/page.tsx'),
      join(__dirname, '../../../app/admin/(panel)/content/[kind]/page.tsx'),
    ];
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'(admin\.[A-Za-z.]+)'/g)) keys.add(m[1]!);
    expect(keys.size).toBeGreaterThan(15);
    for (const k of keys) expect(() => t(k, PARAMS), k).not.toThrow();
  });

  it('has a name and a hint for every kind, and a label for every choice in the forms', () => {
    for (const k of ADMIN_KINDS) {
      expect(() => t(`admin.content.kinds.${k}`)).not.toThrow();
      expect(() => t(`admin.content.kindHints.${k}`)).not.toThrow();
    }
    for (const [group, values] of [['pageKinds', PAGE_KINDS], ['tones', BANNER_TONES], ['locations', MENU_LOCATIONS], ['codes', REDIRECT_CODES]] as const) {
      for (const v of values) expect(() => t(`admin.content.kindsLabels.${group}.${v}`), `${group}.${v}`).not.toThrow();
    }
    // Task 21.5: why the website ignores a stored redirect, the refusals of the redirect routes, and the authenticator prompt closed.
    for (const why of ['path_reserved', 'target_not_allowed', 'race_exists']) expect(() => t(`admin.content.redirectNotApplied.${why}`), why).not.toThrow();
    const general = catalogueError({ status: 422, body: { code: 'something_new' } });
    for (const code of ['redirect_path_reserved', 'redirect_target_not_allowed', 'redirect_race_exists', 'step_up_required']) expect(catalogueError({ status: 422, body: { code } }), code).not.toBe(general);
    for (const s of ['draft', 'published']) expect(() => t(`admin.content.statuses.${s}`)).not.toThrow();
  });

  it('has a label for every form field the manager shows', () => {
    const src = readFileSync(join(__dirname, 'content-manager.tsx'), 'utf8');
    const keys = new Set([...src.matchAll(/\bf\('([A-Za-z]+)'/g)].map((m) => m[1]!));
    expect(keys.size).toBeGreaterThan(25);
    for (const k of keys) expect(() => t(`admin.content.fields.${k}`), k).not.toThrow();
  });

  it('has wording for every content error code the API can return', () => {
    const codes = [
      'page_slug_taken', 'page_empty', 'page_not_legal', 'guide_exists', 'guide_empty', 'media_in_use', 'media_not_found', 'media_alt_text', 'banner_link_incomplete', 'banner_window_invalid',
      'redirect_exists', 'redirect_loop', 'redirect_chain_too_long', 'redirect_path_reserved', 'content_status_unchanged', 'content_not_found', 'version_conflict', 'race_not_found',
      'page_slug_legal', 'content_not_published', 'content_unchanged', 'pending_change_outdated', 'pending_change_changed', 'pending_change_not_found',
    ];
    for (const code of codes) expect(catalogueError({ status: 409, body: { code } }), code).not.toBe(t('admin.common.error'));
  });

  it('describes every kind of row in words, including a row with missing fields', () => {
    for (const kind of ADMIN_KINDS) {
      const row = { id: 'x', version: 0, ...contentInitial(kind), label: 'L', slug: 's', question: 'Q', message: 'M', fromPath: '/a', toPath: '/b', status: 'published', enabled: true, location: 'header', race: { slug: 'r' } };
      expect(summaryOf(kind, row as never), kind).not.toBe('');
      expect(() => summaryOf(kind, { id: 'x', version: 0 } as never)).not.toThrow();
    }
  });

  it('knows which kinds are published, matching the API', () => {
    for (const k of CONTENT_KINDS) expect(HAS_STATUS[k]).toBe(k !== 'media');
    expect(HAS_STATUS.redirects).toBe(false);
  });
});

// Task 19.2: the race guides page asked for 100 races at once, the API allows 50, and the whole page failed with "Some details are not valid".
describe('the race list behind the guide form', () => {
  const races = Array.from({ length: 120 }, (_v, i) => ({ id: `race-${i}` }));
  const serve = (path: string) => {
    const q = Object.fromEntries(new URL(path, 'http://x').searchParams);
    const parsed = adminRaceQuerySchema.safeParse(q);
    if (!parsed.success) return Promise.resolve({ status: 422, body: {} });
    const { page, pageSize } = parsed.data;
    return Promise.resolve({ status: 200, body: { items: races.slice((page - 1) * pageSize, page * pageSize), total: races.length } });
  };

  it('every request is one the real API schema accepts (page size at most its maximum)', () => {
    for (const page of [1, 2, 3]) expect(adminRaceQuerySchema.safeParse(Object.fromEntries(new URL(racePagePath(page), 'http://x').searchParams)).success, `page ${page}`).toBe(true);
  });

  it('reads all 120 races over several pages, in order, without repeats', async () => {
    const out = await loadAllPages<{ id: string }>(racePagePath, serve);
    expect('items' in out && out.items.map((r) => r.id)).toEqual(races.map((r) => r.id));
  });

  it('stops at the first refused page and reports it', async () => {
    const out = await loadAllPages<{ id: string }>(racePagePath, async (path) => (path.includes('page=2') ? { status: 500, body: {} } : serve(path)));
    expect(out).toEqual({ error: 500 });
  });

  it('an empty list is an empty answer, not an error', async () => {
    expect(await loadAllPages(racePagePath, async () => ({ status: 200, body: { items: [], total: 0 } }))).toEqual({ items: [] });
  });
});
