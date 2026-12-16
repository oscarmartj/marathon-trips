import { describe, expect, it, vi } from 'vitest';
import {
  afterAddImage, afterSetMain, afterVideoSaved, bpToPercent, detailsBody, detailsProblems, draftOf, fileProblem, focusFromKey, focusFromPointer, isVersionConflict, mediaErrorKey, moveItem, orderBody,
  newestRaceVersion, percentToBp, refreshPublicPages, uploadImage, useBlockers, type DetailsDraft, type GalleryItemView, type ImageView, type MediaState,
} from './race-media-panel';

// Task 15.2b: the rules behind the race images section. The whole flow runs in e2e/race-media.spec.ts.
const image = (over: Partial<ImageView> = {}): ImageView => ({
  id: 'img1', status: 'ready', width: 1600, height: 900, focusXBp: 5000, focusYBp: 5000, altText: '', decorative: false, credit: '', licence: null, licenceUrl: null,
  rightsConfirmed: false, approved: false, version: 1, uses: [], ...over,
});
const state = (over: Partial<MediaState> = {}): MediaState => ({
  race: { id: 'r1', version: 4, mainImageId: null }, images: [image()], gallery: [],
  limits: { maxGalleryItems: 24, maxBytes: 20 * 1024 * 1024, mainMinWidth: 1200, mainMinHeight: 630 }, status: { uploadsEnabled: true, reason: null }, ...over,
});
const draft = (over: Partial<DetailsDraft> = {}): DetailsDraft => ({ altText: 'Runners at dawn', decorative: false, credit: '', licence: 'own', licenceUrl: '', rightsConfirmed: true, ...over });
const ctx = { galleryCount: 0, maxGallery: 24, mainMinWidth: 1200, mainMinHeight: 630, isMain: false, inGallery: false };

describe('mediaErrorKey', () => {
  it.each([
    [413, 'media_too_large', undefined, 'media_too_large'],
    [413, undefined, undefined, 'media_too_large'],
    [415, 'media_type_unsupported', 'heic', 'media_heic'],
    [415, 'media_type_unsupported', undefined, 'media_type_unsupported'],
    [422, 'media_dimensions_too_large', undefined, 'media_dimensions_too_large'],
    [409, 'version_conflict', undefined, 'version_conflict'],
    [403, undefined, undefined, 'forbidden'],
    [429, undefined, undefined, 'rate_limited'],
    [0, undefined, undefined, 'network'],
    [500, undefined, undefined, 'unknown'],
  ])('%s %s %s -> %s', (status, code, hint, key) => expect(mediaErrorKey(status, code, hint)).toBe(key));

  it('knows a version conflict only for 409 version_conflict', () => {
    expect(isVersionConflict({ status: 409, body: { code: 'version_conflict' } })).toBe(true);
    expect(isVersionConflict({ status: 409, body: { code: 'media_in_use' } })).toBe(false);
  });
});

describe('fileProblem', () => {
  const f = (name: string, type: string, size = 1000) => ({ name, type, size });
  it.each([
    [f('a.heic', 'image/heic'), 'heic'],
    [f('a.HEIC', ''), 'heic'],
    [f('a.gif', 'image/gif'), 'type'],
    [f('a.pdf', 'application/pdf'), 'type'],
    [f('a.png', 'image/png', 0), 'empty'],
    [f('a.png', 'image/png', 21 * 1024 * 1024), 'too_large'],
    [f('a.jpg', 'image/jpeg'), null],
    [f('a.webp', 'image/webp', 20 * 1024 * 1024), null],
  ])('%j -> %s', (file, expected) => expect(fileProblem(file)).toBe(expected));
});

describe('detailsProblems', () => {
  it.each([
    ['complete', draft(), false, []],
    ['no alt text', draft({ altText: '  ' }), false, ['alt_required']],
    ['decorative needs no alt text', draft({ altText: '', decorative: true }), false, []],
    ['main is never decorative', draft({ decorative: true }), true, ['main_not_decorative']],
    ['no licence', draft({ licence: '' }), false, ['licence_required']],
    ['permission needs a credit', draft({ licence: 'permission' }), false, ['credit_required']],
    ['creative commons needs credit and link', draft({ licence: 'creative_commons' }), false, ['credit_required', 'licence_url_required']],
    ['licence link must be https', draft({ licence: 'other', credit: 'A', licenceUrl: 'http://x.org' }), false, ['licence_url_https']],
    ['rights not confirmed', draft({ rightsConfirmed: false }), false, ['rights_required']],
  ] as const)('%s', (_n, d, main, expected) => expect(detailsProblems(d, main)).toEqual(expected));
});

describe('useBlockers', () => {
  const saved = image({ altText: 'Runners at dawn', licence: 'own', rightsConfirmed: true, approved: true });
  it('allows a complete, saved image', () => {
    expect(useBlockers(saved, draftOf(saved), 'main', ctx)).toEqual([]);
    expect(useBlockers(saved, draftOf(saved), 'gallery', ctx)).toEqual([]);
  });
  it('blocks unsaved edits, small images, a full gallery and repeats', () => {
    expect(useBlockers(saved, { ...draftOf(saved), altText: 'New' }, 'main', ctx)).toEqual(['unsaved']);
    expect(useBlockers({ ...saved, width: 1000 }, draftOf(saved), 'main', ctx)).toEqual(['too_small']);
    expect(useBlockers(saved, draftOf(saved), 'gallery', { ...ctx, galleryCount: 24 })).toEqual(['gallery_full']);
    expect(useBlockers(saved, draftOf(saved), 'gallery', { ...ctx, inGallery: true, galleryCount: 24 })).toEqual(['in_gallery']);
    expect(useBlockers(saved, draftOf(saved), 'main', { ...ctx, isMain: true })).toEqual(['is_main']);
  });
  it('blocks a new image with no details', () => {
    const fresh = image();
    expect(useBlockers(fresh, draftOf(fresh), 'main', ctx)).toEqual(['alt_required', 'licence_required', 'rights_required']);
  });
});

describe('detailsBody', () => {
  it('sends the version and only what changed', () => {
    const saved = image({ version: 3 });
    expect(detailsBody(draft(), saved)).toEqual({ version: 3, altText: 'Runners at dawn', licence: 'own', rightsConfirmed: true });
    expect(detailsBody(draftOf(saved), saved)).toEqual({ version: 3 });
  });
  it('clears the licence link with null', () => {
    const saved = image({ licenceUrl: 'https://a.org' });
    expect(detailsBody({ ...draftOf(saved), licenceUrl: '' }, saved)).toEqual({ version: 1, licenceUrl: null });
  });
});

describe('focal point', () => {
  it('converts percent and basis points both ways, inside the range', () => {
    expect(percentToBp(50)).toBe(5000);
    expect(percentToBp(-5)).toBe(0);
    expect(percentToBp(140)).toBe(10000);
    expect(bpToPercent(3333)).toBe(33.33);
  });
  it('reads a pointer position', () => {
    expect(focusFromPointer({ left: 100, top: 50, width: 200, height: 100 }, 150, 100)).toEqual({ focusXBp: 2500, focusYBp: 5000 });
    expect(focusFromPointer({ left: 0, top: 0, width: 0, height: 0 }, 5, 5)).toEqual({ focusXBp: 5000, focusYBp: 5000 });
    expect(focusFromPointer({ left: 0, top: 0, width: 100, height: 100 }, 500, -5)).toEqual({ focusXBp: 10000, focusYBp: 0 });
  });
  it('moves with arrow keys, 1% or 10% with Shift, never outside 0 to 100', () => {
    const now = { focusXBp: 5000, focusYBp: 50 };
    expect(focusFromKey('ArrowRight', false, now)).toEqual({ focusXBp: 5100, focusYBp: 50 });
    expect(focusFromKey('ArrowLeft', true, now)).toEqual({ focusXBp: 4000, focusYBp: 50 });
    expect(focusFromKey('ArrowUp', true, now)).toEqual({ focusXBp: 5000, focusYBp: 0 });
    expect(focusFromKey('a', false, now)).toBeNull();
  });
});

describe('versions follow the API answers without a reload', () => {
  it('afterSetMain takes the race version and the image version from the answer and moves the use', () => {
    const s = state({ race: { id: 'r1', version: 4, mainImageId: 'old' }, images: [image({ id: 'old', uses: ['main_image'] }), image({ id: 'img1', version: 2 })] });
    const next = afterSetMain(s, { version: 5, mainImageId: 'img1', imageVersion: 3 });
    expect(next.race).toEqual({ id: 'r1', version: 5, mainImageId: 'img1' });
    expect(next.images.find((i) => i.id === 'img1')).toMatchObject({ version: 3, uses: ['main_image'] });
    expect(next.images.find((i) => i.id === 'old')!.uses).toEqual([]);
  });
  it('afterSetMain with null removes the main image and keeps versions', () => {
    const s = state({ race: { id: 'r1', version: 4, mainImageId: 'img1' }, images: [image({ uses: ['main_image'], version: 7 })] });
    const next = afterSetMain(s, { version: 5, mainImageId: null, imageVersion: null });
    expect(next.race.mainImageId).toBeNull();
    expect(next.images[0]).toMatchObject({ version: 7, uses: [] });
  });
  it('afterAddImage appends the item and takes the image version', () => {
    const item: GalleryItemView = { id: 'g1', position: 1, kind: 'image', imageId: 'img1', videoProvider: null, videoId: null, videoTitle: null, posterImageId: null, transcriptUrl: null, hasCaptions: false, caption: {}, version: 0 };
    const next = afterAddImage(state(), item, 9);
    expect(next.gallery).toEqual([item]);
    expect(next.images[0]).toMatchObject({ version: 9, uses: ['gallery_image'] });
  });
  const video: GalleryItemView = { id: 'v1', position: 1, kind: 'video', imageId: null, videoProvider: 'youtube', videoId: 'abcdefghijk', videoTitle: { 'en-AU': 'Course' }, posterImageId: null, transcriptUrl: null, hasCaptions: false, caption: {}, version: 0 };
  it('afterVideoSaved takes the poster version only when a poster was sent', () => {
    expect(afterVideoSaved(state(), video, { posterImageId: 'img1' }, 6).images[0]).toMatchObject({ version: 6, uses: ['video_poster'] });
  });
  it('afterVideoSaved treats a null poster version as unchanged when no poster was sent, or when it was removed', () => {
    expect(afterVideoSaved(state(), video, {}, null).images[0]).toMatchObject({ version: 1, uses: [] });
    expect(afterVideoSaved(state(), video, { posterImageId: null }, null).images[0]).toMatchObject({ version: 1 });
    expect(afterVideoSaved(state(), video, {}, 8).images[0]).toMatchObject({ version: 1 });
  });
  it('afterVideoSaved replaces an item it already has', () => {
    const s = state({ gallery: [video] });
    expect(afterVideoSaved(s, { ...video, version: 1 }, {}, null).gallery).toEqual([{ ...video, version: 1 }]);
  });
});

describe('moveItem and orderBody', () => {
  const items = [{ id: 'a', version: 1 }, { id: 'b', version: 2 }, { id: 'c', version: 3 }];
  it('moves one place and stops at the ends', () => {
    expect(moveItem(items, 'b', -1).map((i) => i.id)).toEqual(['b', 'a', 'c']);
    expect(moveItem(items, 'a', -1).map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(moveItem(items, 'c', 1).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
  it('sends every item with its version, in the new order', () => {
    expect(orderBody(moveItem(items, 'c', -1))).toEqual({ items: [{ id: 'a', version: 1 }, { id: 'c', version: 3 }, { id: 'b', version: 2 }] });
  });
});

describe('uploadImage', () => {
  function fakeXhr(answer: { status: number; text: string } | 'error') {
    const x: Record<string, unknown> = { upload: {} as Record<string, unknown>, headers: {} as Record<string, string>, open: vi.fn(), setRequestHeader(k: string, v: string) { (x.headers as Record<string, string>)[k] = v; }, abort: vi.fn() };
    x.send = vi.fn((body: unknown) => {
      x.sent = body;
      (x.upload as { onprogress: (e: unknown) => void }).onprogress({ lengthComputable: true, loaded: 50, total: 200 });
      if (answer === 'error') (x.onerror as () => void)();
      else {
        x.status = answer.status;
        x.responseText = answer.text;
        (x.onload as () => void)();
      }
    });
    return x as unknown as XMLHttpRequest & { headers: Record<string, string>; sent: unknown };
  }
  const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });

  it('posts the raw file with its type and the CSRF header, and reports progress', async () => {
    const x = fakeXhr({ status: 201, text: '{"id":"i1"}' });
    const progress: number[] = [];
    const out = await uploadImage('r1', file, { xhr: () => x, onProgress: (p) => progress.push(p) }).promise;
    expect(out).toEqual({ status: 201, body: { id: 'i1' } });
    expect(x.headers['Content-Type']).toBe('image/png');
    expect(x.headers['X-MT-CSRF']).toBe('1');
    expect(x.sent).toBe(file);
    expect(progress).toEqual([25]);
  });
  it.each([[413, '{"code":"media_too_large"}'], [415, '{"code":"media_type_unsupported","hint":"heic"}'], [422, '{"code":"media_too_small"}'], [403, '{"code":"forbidden"}']])('passes the error body for %s', async (status, text) => {
    const out = await uploadImage('r1', file, { xhr: () => fakeXhr({ status, text }) }).promise;
    expect(out.status).toBe(status);
    expect(out.body.code).toBeTruthy();
  });
  it('turns a network failure and an unreadable body into status 0 and an empty body', async () => {
    expect((await uploadImage('r1', file, { xhr: () => fakeXhr('error') }).promise).status).toBe(0);
    expect((await uploadImage('r1', file, { xhr: () => fakeXhr({ status: 502, text: '<html>' }) }).promise).body).toEqual({});
  });
});

describe('refreshPublicPages', () => {
  it('is true only when the web server says ok', async () => {
    expect(await refreshPublicPages(vi.fn(async () => Response.json({ ok: true })))).toBe(true);
    expect(await refreshPublicPages(vi.fn(async () => Response.json({ ok: false }, { status: 403 })))).toBe(false);
    expect(await refreshPublicPages(vi.fn(async () => { throw new Error('x'); }))).toBe(false);
  });
});

// Task 19.2: saving the story raised the race version on the page, but the images section kept its own copy and sent it: a false 409.
describe('newestRaceVersion', () => {
  it('uses the page version after the story was saved (4 in the images section, 5 on the page)', () => {
    expect(newestRaceVersion(4, 5)).toBe(5);
  });
  it('keeps the section version when it is the newer one, or the page does not know yet', () => {
    expect(newestRaceVersion(6, 5)).toBe(6);
    expect(newestRaceVersion(4, undefined)).toBe(4);
  });
  it('never invents a version: a change by someone else (unknown here) is still sent as stale and the API answers 409', () => {
    const known = newestRaceVersion(4, 4);
    const storedByAnotherSession = 5;
    expect(known).toBeLessThan(storedByAnotherSession);
  });
});
