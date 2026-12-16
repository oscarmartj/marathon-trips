import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { t } from '@/lib/i18n-admin';
import type { GalleryItemView, ImageView } from '@/lib/race-media-panel';
import { GalleryList, VideoForm } from './gallery';
import { ImageCard, type CardContext } from './image-card';
import { mediaMessage } from './race-media';
import { UploadZone } from './upload-zone';

// Task 15.2b: the pieces of the images section. The whole flow (upload, details, focal point, main image) runs in e2e/race-media.spec.ts.
const image = (over: Partial<ImageView> = {}): ImageView => ({
  id: 'img1', status: 'ready', width: 1600, height: 900, focusXBp: 5000, focusYBp: 5000, altText: '', decorative: false, credit: '', licence: null, licenceUrl: null,
  rightsConfirmed: false, approved: false, version: 1, uses: [], ...over,
});
const ctx = (over: Partial<CardContext> = {}): CardContext => ({
  raceId: 'r1', raceName: 'Brisbane Marathon', canManage: true, busy: false, isMain: false, inGallery: false, galleryCount: 0, limits: { maxGalleryItems: 24, mainMinWidth: 1200, mainMinHeight: 630 }, ...over,
});
const actions = { saveDetails: () => undefined, saveFocus: () => undefined, useAsMain: () => undefined, removeMain: () => undefined, addToGallery: () => undefined, remove: () => undefined, takedown: () => undefined };
const card = (i: ImageView, c: CardContext = ctx()) => renderToStaticMarkup(<ImageCard image={i} ctx={c} actions={actions} />);
const button = (html: string, label: string): string => new RegExp(`<button[^>]*>${label}</button>`).exec(html)?.[0] ?? '';

describe('ImageCard', () => {
  it('a new image cannot be used yet: both buttons are disabled and the reasons are listed', () => {
    const out = card(image());
    expect(button(out, 'Use as main image')).toContain('disabled=""');
    expect(button(out, 'Add to gallery')).toContain('disabled=""');
    expect(out).toContain('Write a text description, or tick that the image is decoration only.');
    expect(out).toContain('Choose a licence.');
    expect(out).toContain('Confirm that we have the right to publish this image.');
    expect(out).toContain('aria-describedby="media-img1-main-why"');
  });

  it('an approved, saved image can be used', () => {
    const out = card(image({ altText: 'Runners at dawn', licence: 'own', rightsConfirmed: true, approved: true }));
    expect(button(out, 'Use as main image')).not.toContain('disabled');
    expect(button(out, 'Add to gallery')).not.toContain('disabled');
  });

  it('a main image that is too small says so', () => {
    const out = card(image({ width: 1000, height: 600, altText: 'x', licence: 'own', rightsConfirmed: true }));
    expect(button(out, 'Use as main image')).toContain('disabled=""');
    expect(out).toContain('at least 1200 x 630 pixels');
  });

  it('the details form has labelled fields, the rights checkbox and a keyboard alternative for the focal point', () => {
    const out = card(image());
    for (const label of ['Text description \\(alt text\\)', 'Licence', 'Credit', 'Across \\(%\\)', 'Down \\(%\\)']) expect(out).toMatch(new RegExp(`<label for="[^"]+">${label}`));
    expect(out).toContain('I confirm we have the right to publish this image');
    expect(out).toContain('type="number"');
    expect(out).toContain('aria-label="Focal point marker, 50% across and 50% down"');
    expect(out).not.toMatch(/draggable="true"|onDrag/);
  });

  it('previews come from the authenticated preview route, never a public address', () => {
    const out = card(image());
    expect(out).toContain('src="/api/admin/catalogue/races/r1/media/images/img1/preview/full"');
    expect(out).not.toMatch(/\/media\/[a-z]+\/[0-9a-f]{8}/);
    expect(out).toContain('Brisbane Marathon');
  });

  it('an image in use cannot be deleted and the message says where', () => {
    const out = card(image({ uses: ['main_image', 'gallery_image'] }));
    expect(button(out, 'Delete image')).toContain('disabled=""');
    expect(out).toContain('This image is in use (main image, gallery).');
  });

  it('without the permission nothing can be changed: fields are disabled and no action buttons are drawn', () => {
    const out = card(image(), ctx({ canManage: false }));
    expect(out).toMatch(/<fieldset[^>]*disabled/);
    expect(out).not.toContain('Use as main image');
    expect(out).not.toContain('Take down now');
  });

  it('the main image offers to be removed instead', () => {
    const out = card(image({ altText: 'x', licence: 'own', rightsConfirmed: true }), ctx({ isMain: true }));
    expect(out).toContain('Remove as main image');
    expect(out).not.toContain('Use as main image');
  });

  it('takedown and delete wait behind dialogs that are closed until asked', () => {
    const out = card(image());
    // The dialogs are portalled to the document body after mount, so none is in the card's markup, open or closed.
    expect(out).not.toMatch(/<dialog[^>]*\bopen/);
    expect(out.match(/<dialog/g) ?? []).toHaveLength(0);
    const src = readFileSync(join(__dirname, 'image-card.tsx'), 'utf8');
    expect(src.match(/<ConfirmDialog/g)).toHaveLength(2);
  });
});

describe('UploadZone', () => {
  it('has a real button and a labelled file input, and says why when it is off', () => {
    const on = renderToStaticMarkup(<UploadZone disabled={false} reason={null} maxBytes={20 * 1024 * 1024} onFiles={() => undefined} />);
    expect(on).toContain('Choose image</button>');
    expect(on).toContain('type="file"');
    expect(on).toContain('aria-label="Image file"');
    expect(on).toContain('accept="image/jpeg,image/png,image/webp,image/avif"');
    expect(on).toContain('up to 20 MB');
    const off = renderToStaticMarkup(<UploadZone disabled reason={t('admin.catalogue.media.noPermission')} maxBytes={1} onFiles={() => undefined} />);
    expect(button(off, 'Choose image')).toContain('disabled=""');
    expect(off).toContain('Changing images needs the media permission');
  });
});

describe('GalleryList', () => {
  const items: GalleryItemView[] = [
    { id: 'g1', position: 1, kind: 'image', imageId: 'img1', videoProvider: null, videoId: null, videoTitle: null, posterImageId: null, transcriptUrl: null, hasCaptions: false, caption: {}, version: 0 },
    { id: 'g2', position: 2, kind: 'video', imageId: null, videoProvider: 'youtube', videoId: 'abcdefghijk', videoTitle: { 'en-AU': 'Course tour' }, posterImageId: null, transcriptUrl: null, hasCaptions: true, caption: {}, version: 0 },
  ];
  const draw = (canManage = true, busy = false) => renderToStaticMarkup(<GalleryList raceId="r1" items={items} images={[image({ altText: 'Start line' })]} max={24} canManage={canManage} busy={busy} onMove={() => undefined} onRemove={() => undefined} />);

  it('is an ordered list with named up and down buttons, the first cannot go up and the last cannot go down', () => {
    const out = draw();
    expect(out).toContain('<ol');
    expect(button(out, 'Move up').length).toBeGreaterThan(0);
    expect(out).toMatch(/aria-label="Move Start line up"[^>]*>/);
    expect(out).toMatch(/data-move="g1:up"[^>]*disabled=""/);
    expect(out).toMatch(/data-move="g2:down"[^>]*disabled=""/);
    expect(out).toContain('Number 2 of 2.');
    expect(out).toContain('Captions available.');
    expect(out).not.toMatch(/draggable|onDrag/);
  });

  it('draws no buttons without the permission, and nothing is enabled while busy', () => {
    expect(draw(false)).not.toContain('Move up');
    expect(draw(true, true).match(/disabled=""/g)!.length).toBeGreaterThanOrEqual(6);
  });
});

describe('VideoForm', () => {
  const draw = (enabled: boolean, canManage = true) => renderToStaticMarkup(<VideoForm enabled={enabled} canManage={canManage} posters={[]} busy={false} checkLink={async () => null} onSubmit={async () => true} />);
  it('is disabled with an explanation while the video setting is off', () => {
    const out = draw(false);
    expect(out).toMatch(/<fieldset[^>]*disabled/);
    expect(out).toContain('Video is switched off for now.');
    expect(out).toContain('aria-describedby="media-video-note"');
  });
  it('is open when the setting is on, and closed again without the permission', () => {
    expect(draw(true)).not.toMatch(/<fieldset[^>]*disabled/);
    expect(draw(true, false)).toMatch(/<fieldset[^>]*disabled/);
  });
});

describe('mediaMessage: every code the media API sends has its own text', () => {
  const max = 20 * 1024 * 1024;
  it.each([
    [413, 'media_too_large', undefined, /larger than 20 MB.*normal-resolution JPEG, PNG or WebP/],
    [415, 'media_type_unsupported', 'heic', /HEIC.*normal-resolution JPEG, PNG or WebP/],
    [415, 'media_type_unsupported', undefined, /Only JPEG, PNG, WebP and AVIF/],
    [415, 'media_type_mismatch', undefined, /not the type it says/],
    [422, 'media_dimensions_too_large', undefined, /too many pixels.*normal-resolution JPEG, PNG or WebP/],
    [422, 'media_too_small', undefined, /too small/],
    [422, 'media_unreadable', undefined, /could not be read/],
    [422, 'media_animated', undefined, /Animated/],
    [422, 'media_not_approved', undefined, /not approved/],
    [409, 'version_conflict', undefined, /Someone else changed this/],
    [409, 'media_in_use', undefined, /in use/],
    [403, 'forbidden', undefined, /permission/],
    [503, 'media_busy', undefined, /Try again in a moment/],
    [503, 'media_processing_unavailable', undefined, /switched off/],
    [429, 'rate_limited', undefined, /Too many uploads/],
    [0, undefined, undefined, /connection failed/],
    [500, 'something_new', undefined, /Something went wrong/],
  ] as const)('%s %s %s', (status, code, hint, text) => expect(mediaMessage({ status, body: { code, hint } }, max)).toMatch(text));
});

describe('copy', () => {
  it('every message key the section uses exists, and all text is in the translation layer', () => {
    const dir = join(__dirname);
    const files = readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'));
    const keys = new Set<string>();
    for (const f of [...files.map((x) => join(dir, x)), join(__dirname, '../../../../lib/race-media-panel.ts')]) {
      for (const m of readFileSync(f, 'utf8').matchAll(/['"`](admin\.catalogue\.media\.[A-Za-z_.]+)['"`]/g)) keys.add(m[1]!);
    }
    expect(keys.size).toBeGreaterThan(40);
    const missing = [...keys].filter((k) => { try { t(k, { width: 1, height: 1, max: 1, name: 'x', count: 1, position: 1, percent: 1, uses: 'x', provider: 'x', id: 'x', captions: 'x', x: 1, y: 1 }); return false; } catch { return true; } });
    expect(missing).toEqual([]);
  });

  it('has a message for every blocker and every use', () => {
    for (const k of ['alt_required', 'main_not_decorative', 'licence_required', 'credit_required', 'licence_url_required', 'licence_url_https', 'rights_required', 'unsaved', 'not_ready', 'too_small', 'gallery_full', 'in_gallery', 'is_main']) expect(t(`admin.catalogue.media.blockers.${k}`, { width: 1, height: 1, max: 1 })).toBeTruthy();
    for (const k of ['main_image', 'gallery_image', 'video_poster']) expect(t(`admin.catalogue.media.uses.${k}`)).toBeTruthy();
  });
});
