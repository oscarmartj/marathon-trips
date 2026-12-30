import type { ContentAllowed } from '@mt/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type Row, asRead, canOpen, reloadOnConflict, rowForForm } from '@/lib/content-admin';
import { ContentRow } from './content-row';

// Task 22.3: the panel offers only what the API says the person can do with each row.

const NONE: ContentAllowed = { edit: false, proposeChange: false, publish: false, remove: false, legalReview: false };
const waiting = { id: 'c1', digest: 'd'.repeat(64), image: null, changes: { title: 'New title', heroMediaId: null }, updatedAt: '2026-12-30T01:00:00.000Z', outdated: false };
const row = (allowed: Partial<ContentAllowed> | undefined, over: Partial<Row> = {}): Row => ({
  id: 'p1', version: 2, slug: 'terms', locale: 'en-AU', kind: 'legal', status: 'published', title: 'Old title', heroMediaId: 'm1', legalReviewPending: false, pendingChange: null,
  ...(allowed ? { allowed: { ...NONE, ...allowed } } : {}), ...over,
});
const fields = [{ key: 'title', type: 'text' as const, label: 'Title' }, { key: 'heroMediaId', type: 'select' as const, label: 'Header image', options: [{ value: '', label: 'No image' }, { value: 'm1', label: 'Start line' }] }];
const draw = (r: Row) => renderToStaticMarkup(<ContentRow kind="pages" row={r} name="Terms" fields={fields} open={false} onToggle={() => undefined} run={(a) => a()} onDone={() => undefined} />);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]!.trim());

describe('the buttons of a content row', () => {
  it.each<[string, Partial<ContentAllowed> | undefined, Partial<Row>, string[]]>([
    ['writes drafts, on a draft', { edit: true, remove: true }, { status: 'draft' }, ['Edit', 'Delete Terms']],
    ['writes drafts, on something published', { proposeChange: true }, {}, ['Suggest a change']],
    ['writes drafts, with a change waiting', { proposeChange: true }, { pendingChange: waiting }, ['Discard the change to Terms', 'Suggest a change']],
    ['publishes', { edit: true, proposeChange: true, publish: true, remove: true }, { pendingChange: waiting }, ['Publish the change to Terms', 'Discard the change to Terms', 'Edit', 'Unpublish Terms', 'Delete Terms']],
    ['publishes, and what is published moved on', { edit: true, publish: true }, { pendingChange: { ...waiting, outdated: true } }, ['Discard the change to Terms', 'Edit', 'Unpublish Terms']],
    ['publishes, and the page was taken down', { edit: true, publish: true }, { status: 'draft', pendingChange: waiting }, ['Discard the change to Terms', 'Edit', 'Publish Terms']],
    ['reviews legal pages', { legalReview: true }, {}, ['Mark as pending legal review']],
    ['only reads', {}, { pendingChange: waiting }, []],
    ['nothing said by the API', undefined, { pendingChange: waiting }, []],
  ])('%s', (_name, allowed, over, expected) => {
    expect(buttons(draw(row(allowed, over)))).toEqual(expected);
  });

  it('a waiting change shows what is published next to what is suggested, in words', () => {
    const html = draw(row({ publish: true }, { pendingChange: waiting }));
    for (const text of ['Title', 'Old title', 'New title', 'Header image', 'Start line', '(empty)']) expect(html).toContain(text);
    expect(html).not.toContain('m1');
    expect(html).not.toContain('Save the change again');
    expect(draw(row({ publish: true }, { pendingChange: { ...waiting, outdated: true } }))).toContain('Save the change again');
  });
});

describe('a waiting change names what is on screen', () => {
  it('shows the image it would put up as it is now, and is sent back by its id and digest', () => {
    const image = { src: '/placeholders/start.svg', altText: 'Runners at the start', decorative: false };
    const withImage = { ...waiting, changes: { heroMediaId: 'm1' }, image };
    expect(draw(row({ publish: true }, { pendingChange: withImage }))).toContain('/placeholders/start.svg (Runners at the start)');
    expect(draw(row({ publish: true }, { pendingChange: { ...withImage, image: { ...image, altText: '', decorative: true } } }))).toContain('decorative, no description');
    expect(asRead(withImage)).toEqual({ id: 'c1', digest: 'd'.repeat(64) });
  });
});

describe('after a conflict', () => {
  it('loads the row again so that what is there now can be read, and only then', async () => {
    let loads = 0;
    const answer = (status: number) => reloadOnConflict(Promise.resolve({ status, body: {} }), () => { loads += 1; });
    expect((await answer(409)).status).toBe(409);
    expect(loads).toBe(1);
    for (const status of [200, 204, 403, 422]) await answer(status);
    expect(loads).toBe(1);
  });
});

describe('the form of a content row', () => {
  it('opens for whoever can edit or suggest, and starts from the waiting change only for who suggests', () => {
    expect([canOpen(row({ edit: true })), canOpen(row({ proposeChange: true })), canOpen(row({ publish: true })), canOpen(row(undefined))]).toEqual([true, true, false, false]);
    expect(rowForForm(row({ proposeChange: true }, { pendingChange: waiting })).title).toBe('New title');
    expect(rowForForm(row({ edit: true, proposeChange: true }, { pendingChange: waiting })).title).toBe('Old title');
    expect(rowForForm(row({ proposeChange: true })).title).toBe('Old title');
  });
});
