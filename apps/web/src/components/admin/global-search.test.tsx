// Task 19.3: the search at the top of the panel, without a browser: what each hit says and where it opens, the listbox
// markup of the combobox pattern, the keyboard, the announcements and the shortcut.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { PANEL_SEARCH_MIN, type PanelSearchGroup } from '@mt/shared';
import { describe, expect, it } from 'vitest';
import { messageCatalogue } from '@/lib/i18n-admin';
import { GlobalSearch, SearchResultsView } from './global-search';
import { LatestRequest, SEARCH_MIN, announcement, isAbort, isSearchShortcut, moveActive, optionsOf, readAnswer, sectionsOf } from './global-search-model';

const GROUPS: PanelSearchGroup[] = [
  { type: 'customers', items: [{ id: 'c1', name: 'María Fernández', email: 'maria@example.test' }], more: true },
  { type: 'bookings', items: [{ id: 'b1', reference: 'MT-ABC123', status: 'confirmed', raceName: 'Polar Circle Marathon', year: 2027 }], more: false },
  { type: 'races', items: [{ id: 'r1', name: 'Polar Circle Marathon', city: 'Kangerlussuaq', status: 'published' }], more: false },
  { type: 'packages', items: [{ id: 'p1', name: 'Double room', raceName: 'Polar Circle Marathon', year: 2027, saleStatus: 'open' }], more: false },
  { type: 'tasks', items: [{ id: 't1', title: 'Call María' }], more: false },
  { type: 'races', items: [], more: false },
];

describe('sections and links', () => {
  const sections = sectionsOf(GROUPS, 'gs');
  it('every hit links to its record page; empty groups are left out', () => {
    expect(optionsOf(sections).map((o) => o.href)).toEqual(['/admin/customers/c1', '/admin/bookings/b1', '/admin/races/r1', '/admin/packages/p1', '/admin/tasks?open=t1']);
    expect(sections.map((s) => s.label)).toEqual(['Customers', 'Bookings', 'Races', 'Packages', 'Tasks']);
  });
  it('says what each hit is in plain words, with no internal value', () => {
    const [c, b, r, p] = optionsOf(sections);
    expect([c!.primary, c!.secondary]).toEqual(['María Fernández', 'maria@example.test']);
    expect(b!.secondary).toBe('Polar Circle Marathon 2027 · Confirmed');
    expect(r!.secondary).toMatch(/^Kangerlussuaq · /);
    expect(p!.secondary).toMatch(/^Polar Circle Marathon 2027 · /);
    expect(p!.secondary).toContain('Open for booking');
    expect(optionsOf(sections).map((o) => o.secondary).join(' ')).not.toMatch(/_|\bopen\b|\bpublished\b|\bconfirmed\b/);
  });
  it('renders a listbox of options grouped and labelled by kind', () => {
    const out = renderToStaticMarkup(<SearchResultsView listId="gs" sections={sections} activeId="gs-bookings-0" />);
    expect(out).toContain('role="listbox"');
    expect(out.match(/role="group"/g)).toHaveLength(5);
    expect(out).toContain('aria-labelledby="gs-customers"');
    expect(out.match(/role="option"/g)).toHaveLength(5);
    expect(out).toContain('id="gs-bookings-0" role="option" aria-selected="true" tabindex="-1" href="/admin/bookings/b1"');
    expect(out).toContain('Showing the first 1. Type more to narrow the list.');
  });
  it('the field is a labelled combobox with its shortcut and a live region', () => {
    const out = renderToStaticMarkup(<GlobalSearch />);
    expect(out).toContain('role="search"');
    expect(out).toContain('role="combobox"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('aria-keyshortcuts="/ Control+K Meta+K"');
    expect(out).toMatch(/<label for="[^"]+-q" class="visually-hidden">Find customers, bookings, races and packages<\/label>/);
    expect(out).toContain('role="status"');
    expect(out).toContain('Press / or Ctrl+K to search');
  });
});

describe('keyboard and announcements', () => {
  it('arrow keys wrap, Home and End jump, other keys do nothing', () => {
    expect(moveActive('ArrowDown', -1, 3)).toBe(0);
    expect(moveActive('ArrowDown', 2, 3)).toBe(0);
    expect(moveActive('ArrowUp', 0, 3)).toBe(2);
    expect(moveActive('ArrowUp', -1, 3)).toBe(2);
    expect(moveActive('Home', 2, 3)).toBe(0);
    expect(moveActive('End', 0, 3)).toBe(2);
    expect(moveActive('a', 0, 3)).toBeNull();
    expect(moveActive('ArrowDown', -1, 0)).toBeNull();
  });
  it('announces how many results, or that nothing was found', () => {
    expect(announcement(sectionsOf(GROUPS, 'x'), 'mar')).toBe('5 results. Use the arrow keys to choose one.');
    expect(announcement(sectionsOf(GROUPS.slice(4, 5), 'x'), 'call')).toBe('1 result. Use the arrow keys to choose it.');
    expect(announcement([], 'zzz')).toBe('Nothing found for “zzz”.');
  });
  it('/ outside a text field and Ctrl+K or Cmd+K are the shortcut', () => {
    const k = (key: string, over: Record<string, unknown> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: 'BODY' }, ...over });
    expect(isSearchShortcut(k('/'))).toBe(true);
    expect(isSearchShortcut(k('/', { target: { tagName: 'INPUT' } }))).toBe(false);
    expect(isSearchShortcut(k('/', { target: { tagName: 'DIV', isContentEditable: true } }))).toBe(false);
    expect(isSearchShortcut(k('k', { ctrlKey: true }))).toBe(true);
    // Inside a field, Ctrl+K and Cmd+K keep their own meaning (macOS: delete to the end of the line).
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'textarea' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
      expect(isSearchShortcut(k('k', { ctrlKey: true, target })), JSON.stringify(target)).toBe(false);
      expect(isSearchShortcut(k('k', { metaKey: true, target })), JSON.stringify(target)).toBe(false);
    }
    expect(isSearchShortcut(k('k', { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSearchShortcut(k('K', { metaKey: true }))).toBe(true);
    expect(isSearchShortcut(k('k'))).toBe(false);
  });
});

describe('copy and privacy', () => {
  it('every admin.search key is in en-AU.admin.json and the words never go in a URL', () => {
    const search = (messageCatalogue('en-AU') as { admin: { search: Record<string, unknown> } }).admin.search;
    for (const k of ['label', 'placeholder', 'shortcut', 'results', 'tooShort', 'searching', 'none', 'count', 'countOne', 'more', 'failed', 'tooMany', 'booking', 'package']) expect(search[k], k).toBeTypeOf('string');
    const src = readFileSync(join(__dirname, 'global-search.tsx'), 'utf8');
    expect(src).toContain("api<PanelSearchResult>('/admin/search/records', { method: 'POST', body: { q: text }, signal: latest.start() })");
    expect(src).not.toMatch(/search\/records\?|encodeURIComponent|localStorage|sessionStorage/);
  });
  it('the client code imports only types from @mt/shared (zod would trip the CSP) and keeps the same minimum', () => {
    expect(SEARCH_MIN).toBe(PANEL_SEARCH_MIN);
    for (const f of ['global-search.tsx', 'global-search-model.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src, f).not.toMatch(/^import (?!type )[^;]*from '@mt\/shared'/m);
    }
  });
});

describe('stale requests', () => {
  it('starting a search aborts the one still in flight; cancelling aborts the last', () => {
    const r = new LatestRequest();
    const first = r.start();
    expect(first.aborted).toBe(false);
    const second = r.start();
    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);
    r.cancel();
    expect(second.aborted).toBe(true);
    expect(isAbort(new DOMException('stopped', 'AbortError'))).toBe(true);
    expect(isAbort(new Error('network'))).toBe(false);
  });

  it('api() hands the signal to fetch, so an aborted search stops on the network', async () => {
    const { api } = await import('@/lib/api-client');
    const seen: Array<AbortSignal | undefined> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      seen.push(init.signal ?? undefined);
      return new Response('{"groups":[]}', { status: 200 });
    }) as typeof fetch;
    try {
      const c = new AbortController();
      await api('/admin/search/records', { method: 'POST', body: { q: 'ab' }, signal: c.signal });
      await api('/admin/x');
      expect(seen).toEqual([c.signal, undefined]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('task 19.fix-5: a search aborted while its answer is read is ignored, and a body without groups is a failure, never a crash', async () => {
    const { api } = await import('@/lib/api-client');
    const original = globalThis.fetch;
    const c = new AbortController();
    // The body is still being read when the field goes away (the component unmounts and aborts).
    globalThis.fetch = (async () => ({ status: 200, json: async () => { c.abort(); throw new DOMException('stopped', 'AbortError'); } })) as unknown as typeof fetch;
    try {
      const err = await api('/admin/search/records', { method: 'POST', body: { q: 'ab' }, signal: c.signal }).then(() => null, (e: unknown) => e);
      expect(isAbort(err)).toBe(true);
      // Without a signal, an unreadable body is still an empty one (unchanged for every other caller).
      globalThis.fetch = (async () => ({ status: 200, json: async () => { throw new SyntaxError('bad json'); } })) as unknown as typeof fetch;
      expect(await api('/admin/x')).toEqual({ status: 200, body: {} });
    } finally {
      globalThis.fetch = original;
    }
    const live = new AbortController().signal;
    expect(readAnswer({ status: 200, body: {} }, c.signal, 'x')).toEqual({ kind: 'ignore' });
    expect(readAnswer({ status: 200, body: {} }, live, 'x')).toEqual({ kind: 'error', key: 'admin.search.failed' });
    expect(readAnswer({ status: 200, body: { groups: 'nope' } }, live, 'x')).toEqual({ kind: 'error', key: 'admin.search.failed' });
    expect(readAnswer({ status: 429, body: {} }, live, 'x')).toEqual({ kind: 'error', key: 'admin.search.tooMany' });
    expect(readAnswer({ status: 500, body: {} }, live, 'x')).toEqual({ kind: 'error', key: 'admin.search.failed' });
    expect(readAnswer({ status: 200, body: { groups: [] } }, live, 'x')).toEqual({ kind: 'ok', sections: [] });
    expect(readAnswer({ status: 200, body: { groups: [] } }, null, 'x')).toEqual({ kind: 'ignore' });
    // The component reads the last signal after its await: cancelling on unmount marks it aborted, so the answer is ignored.
    const latest = new LatestRequest();
    latest.start();
    latest.cancel();
    expect(latest.last?.aborted).toBe(true);
    expect(readAnswer({ status: 200, body: {} }, latest.last, 'x')).toEqual({ kind: 'ignore' });
    const src = readFileSync(join(__dirname, 'global-search.tsx'), 'utf8');
    expect(src).toContain('readAnswer(r, latest.last, listId)');
    expect(src).not.toContain('sectionsOf(r.body');
  });
});
