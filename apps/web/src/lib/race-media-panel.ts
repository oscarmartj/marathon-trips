import { IMAGE_LICENCES, MEDIA_ACCEPTED_TYPES, MEDIA_MAX_BYTES } from '@mt/shared';
import { MEDIA_REFRESH_PATH } from './media-refresh-path';
import { announceReference } from './error-reference';

// Task 15.2b (plan docs/plans/15.2-race-media.md, section 7): the logic behind the race "Images and video" section of the
// panel. Kept apart from the components so the rules (what blocks an image, which version comes next, how an error reads)
// are plain functions with their own tests.

/** The permission that gates every change (the API checks it again on every call). */
export const MEDIA_MANAGE = 'catalogue.media.manage';
export const VIDEO_EMBEDS_FLAG = 'catalogue.video_embeds';

export type Licence = (typeof IMAGE_LICENCES)[number];
export type ImageUse = 'main_image' | 'gallery_image' | 'video_poster';

export interface ImageView {
  id: string;
  status: 'processing' | 'ready' | 'retired';
  width: number;
  height: number;
  focusXBp: number;
  focusYBp: number;
  altText: string;
  decorative: boolean;
  credit: string;
  licence: Licence | null;
  licenceUrl: string | null;
  rightsConfirmed: boolean;
  approved: boolean;
  version: number;
  uses: string[];
  duplicate?: boolean;
}

export interface GalleryItemView {
  id: string;
  position: number;
  kind: 'image' | 'video';
  imageId: string | null;
  videoProvider: 'youtube' | 'vimeo' | null;
  videoId: string | null;
  videoTitle: Record<string, string> | null;
  posterImageId: string | null;
  transcriptUrl: string | null;
  hasCaptions: boolean;
  caption: Record<string, string>;
  version: number;
}

export interface MediaLimits {
  maxGalleryItems: number;
  maxBytes: number;
  mainMinWidth: number;
  mainMinHeight: number;
}

/** What `GET /admin/catalogue/races/:id/media` returns, and what the panel keeps in step with every answer. */
export interface MediaState {
  race: { id: string; version: number; mainImageId: string | null };
  images: ImageView[];
  gallery: GalleryItemView[];
  limits: MediaLimits;
  status: { uploadsEnabled: boolean; reason: string | null };
}

/** The panel shows the English text; a missing one falls back to the first language there is. */
export const textOf = (value: Record<string, string> | null | undefined): string => (value ? (value['en-AU'] ?? Object.values(value)[0] ?? '') : '');

// ---- Errors ----

/** The message key (under admin.catalogue.media.errors) for an API answer: its own code, else the status. */
export function mediaErrorKey(status: number, code: string | undefined, hint?: string): string {
  if (code === 'media_type_unsupported' && hint === 'heic') return 'media_heic';
  if (code) return code;
  if (status === 413) return 'media_too_large';
  if (status === 401) return 'unauthorised';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate_limited';
  if (status === 0) return 'network';
  return 'unknown';
}

/** True for the answer that means someone else changed the record first: the panel says so and loads the list again. */
export const isVersionConflict = (r: { status: number; body: { code?: string } }): boolean => r.status === 409 && r.body?.code === 'version_conflict';

// ---- Choosing a file (an early, kind message; the server decides) ----

export type FileProblem = 'heic' | 'type' | 'empty' | 'too_large' | null;

const HEIC = /\.(heic|heif)$/i;

export function fileProblem(file: { name: string; type: string; size: number }, maxBytes: number = MEDIA_MAX_BYTES): FileProblem {
  if (/^image\/hei[cf]/i.test(file.type) || HEIC.test(file.name)) return 'heic';
  if (!(MEDIA_ACCEPTED_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size === 0) return 'empty';
  if (file.size > maxBytes) return 'too_large';
  return null;
}

export const megabytes = (bytes: number): string => String(Math.round(bytes / (1024 * 1024)));

// ---- Upload with progress ----

export interface UploadResult {
  status: number;
  body: Record<string, unknown> & { code?: string; hint?: string; message?: string };
}

export interface UploadOptions {
  onProgress?: (percent: number) => void;
  /** Tests give their own; the browser's is the default. */
  xhr?: () => XMLHttpRequest;
}

/**
 * Sends the file as the raw request body (the API reads bytes, not a form) and reports progress. `fetch` cannot report
 * upload progress, so this uses XMLHttpRequest. The browser sets Content-Length for a File body, which the proxy requires.
 */
export function uploadImage(raceId: string, file: File, opts: UploadOptions = {}): { promise: Promise<UploadResult>; abort: () => void } {
  const xhr = (opts.xhr ?? (() => new XMLHttpRequest()))();
  const promise = new Promise<UploadResult>((resolve) => {
    xhr.open('POST', `/api/admin/catalogue/races/${raceId}/media/images`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.setRequestHeader('X-MT-CSRF', '1');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      let body: UploadResult['body'] = {};
      try {
        body = JSON.parse(xhr.responseText || '{}') as UploadResult['body'];
      } catch {
        body = {};
      }
      announceReference(xhr.status, body);
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => resolve({ status: 0, body: {} });
    xhr.onabort = () => resolve({ status: 0, body: { code: 'aborted' } });
    xhr.ontimeout = () => resolve({ status: 0, body: {} });
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

/** Asks this web server to show the change on the race page, the race list and the home page at once. False when it could not. */
export async function refreshPublicPages(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(MEDIA_REFRESH_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'X-MT-CSRF': '1', Accept: 'application/json' } });
    return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

// ---- Details form: what must be filled in before an image can be used ----

export interface DetailsDraft {
  altText: string;
  decorative: boolean;
  credit: string;
  licence: Licence | '';
  licenceUrl: string;
  rightsConfirmed: boolean;
}

export const draftOf = (i: ImageView): DetailsDraft => ({
  altText: i.altText, decorative: i.decorative, credit: i.credit, licence: i.licence ?? '', licenceUrl: i.licenceUrl ?? '', rightsConfirmed: i.rightsConfirmed,
});

export const sameDraft = (a: DetailsDraft, b: DetailsDraft): boolean =>
  a.altText === b.altText && a.decorative === b.decorative && a.credit === b.credit && a.licence === b.licence && a.licenceUrl === b.licenceUrl && a.rightsConfirmed === b.rightsConfirmed;

export type DetailsProblem = 'alt_required' | 'main_not_decorative' | 'licence_required' | 'credit_required' | 'licence_url_required' | 'licence_url_https' | 'rights_required';

/**
 * What stops these details from being approved (the same rules as the API, so the form can say so before sending):
 * alt text unless decorative, a licence, a credit for permission/other/Creative Commons, a link for Creative Commons, and
 * the rights box ticked. `forMain` adds: the main image is never decorative.
 */
export function detailsProblems(d: DetailsDraft, forMain = false): DetailsProblem[] {
  const out: DetailsProblem[] = [];
  if (forMain && d.decorative) out.push('main_not_decorative');
  else if (!d.decorative && !d.altText.trim()) out.push('alt_required');
  if (!d.licence) out.push('licence_required');
  if ((d.licence === 'permission' || d.licence === 'other' || d.licence === 'creative_commons') && !d.credit.trim()) out.push('credit_required');
  if (d.licence === 'creative_commons' && !d.licenceUrl.trim()) out.push('licence_url_required');
  if (d.licenceUrl.trim() && !/^https:\/\//i.test(d.licenceUrl.trim())) out.push('licence_url_https');
  if (!d.rightsConfirmed) out.push('rights_required');
  return out;
}

/** The body of PATCH .../images/:id. Only what changed is sent; clearing the licence link sends null. */
export function detailsBody(draft: DetailsDraft, saved: ImageView): Record<string, unknown> {
  const body: Record<string, unknown> = { version: saved.version };
  if (draft.altText !== saved.altText) body.altText = draft.altText.trim();
  if (draft.decorative !== saved.decorative) body.decorative = draft.decorative;
  if (draft.credit !== saved.credit) body.credit = draft.credit.trim();
  if (draft.licence !== (saved.licence ?? '') && draft.licence) body.licence = draft.licence;
  if (draft.licenceUrl !== (saved.licenceUrl ?? '')) body.licenceUrl = draft.licenceUrl.trim() || null;
  if (draft.rightsConfirmed !== saved.rightsConfirmed) body.rightsConfirmed = draft.rightsConfirmed;
  return body;
}

export type UseBlocker = DetailsProblem | 'unsaved' | 'not_ready' | 'too_small' | 'gallery_full' | 'in_gallery' | 'is_main';

/**
 * Why "Use as main image" or "Add to gallery" is disabled for the SAVED image, or [] when it is allowed. The API checks the
 * saved record, so unsaved edits count as a blocker too.
 */
export function useBlockers(image: ImageView, draft: DetailsDraft, use: 'main' | 'gallery', ctx: { galleryCount: number; maxGallery: number; mainMinWidth: number; mainMinHeight: number; isMain: boolean; inGallery: boolean }): UseBlocker[] {
  const out: UseBlocker[] = [];
  if (image.status !== 'ready') out.push('not_ready');
  if (!sameDraft(draft, draftOf(image))) out.push('unsaved');
  out.push(...detailsProblems(draft, use === 'main'));
  if (use === 'main') {
    if (ctx.isMain) out.push('is_main');
    if (image.width < ctx.mainMinWidth || image.height < ctx.mainMinHeight) out.push('too_small');
  } else {
    if (ctx.inGallery) out.push('in_gallery');
    if (!ctx.inGallery && ctx.galleryCount >= ctx.maxGallery) out.push('gallery_full');
  }
  return out;
}

// ---- Focal point ----

/** Percent (0 to 100) to the API's basis points (0 to 10000), kept inside the range. */
export const percentToBp = (percent: number): number => Math.min(10_000, Math.max(0, Math.round(percent * 100)));
export const bpToPercent = (bp: number): number => Math.round(bp) / 100;

/** The focal point under a pointer, from the image box on screen. */
export function focusFromPointer(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { focusXBp: number; focusYBp: number } {
  if (rect.width <= 0 || rect.height <= 0) return { focusXBp: 5000, focusYBp: 5000 };
  return { focusXBp: percentToBp(((clientX - rect.left) / rect.width) * 100), focusYBp: percentToBp(((clientY - rect.top) / rect.height) * 100) };
}

/** Arrow keys move the marker 1% (Shift: 10%). Other keys return null. */
export function focusFromKey(key: string, shift: boolean, now: { focusXBp: number; focusYBp: number }): { focusXBp: number; focusYBp: number } | null {
  const step = shift ? 1000 : 100;
  const clamp = (v: number) => Math.min(10_000, Math.max(0, v));
  switch (key) {
    case 'ArrowLeft': return { focusXBp: clamp(now.focusXBp - step), focusYBp: now.focusYBp };
    case 'ArrowRight': return { focusXBp: clamp(now.focusXBp + step), focusYBp: now.focusYBp };
    case 'ArrowUp': return { focusXBp: now.focusXBp, focusYBp: clamp(now.focusYBp - step) };
    case 'ArrowDown': return { focusXBp: now.focusXBp, focusYBp: clamp(now.focusYBp + step) };
    default: return null;
  }
}

// ---- Keeping versions without reloading (API contract of 15.2a) ----

const withUse = (uses: string[], use: ImageUse): string[] => (uses.includes(use) ? uses : [...uses, use]);

/** Puts an image the API just returned into the list (new or changed), keeping the order. */
export function putImage(state: MediaState, image: ImageView): MediaState {
  const exists = state.images.some((i) => i.id === image.id);
  return { ...state, images: exists ? state.images.map((i) => (i.id === image.id ? { ...i, ...image } : i)) : [...state.images, image] };
}

/**
 * After PUT main-image: the race has a new version, and the image has the new version it got when it was published
 * (`imageVersion`). The previous main image loses that use. `imageVersion` is null only when the main image was removed.
 */
export function afterSetMain(state: MediaState, answer: { version: number; mainImageId: string | null; imageVersion: number | null }): MediaState {
  const previous = state.race.mainImageId;
  const images = state.images.map((i) => {
    let uses = i.uses;
    if (i.id === previous && i.id !== answer.mainImageId) uses = uses.filter((u) => u !== 'main_image');
    if (i.id === answer.mainImageId) return { ...i, uses: withUse(uses, 'main_image'), version: answer.imageVersion ?? i.version };
    return uses === i.uses ? i : { ...i, uses };
  });
  return { ...state, race: { ...state.race, version: answer.version, mainImageId: answer.mainImageId }, images };
}

/** After POST gallery/images: the new item, and the image's version after publishing (`imageVersion`). */
export function afterAddImage(state: MediaState, item: GalleryItemView, imageVersion: number): MediaState {
  return {
    ...state,
    gallery: [...state.gallery, item],
    images: state.images.map((i) => (i.id === item.imageId ? { ...i, version: imageVersion, uses: withUse(i.uses, 'gallery_image') } : i)),
  };
}

/**
 * After a video is added or changed. `posterImageVersion` is null both when the poster was removed and when it was not
 * touched (the API cannot tell them apart), so it only counts when the call sent a `posterImageId`: then it is the poster's
 * version after publishing. Without one it means "unchanged" and no image version moves.
 */
export function afterVideoSaved(state: MediaState, item: GalleryItemView, sent: { posterImageId?: string | null }, posterImageVersion: number | null): MediaState {
  const exists = state.gallery.some((g) => g.id === item.id);
  const gallery = exists ? state.gallery.map((g) => (g.id === item.id ? item : g)) : [...state.gallery, item];
  const posterSent = typeof sent.posterImageId === 'string' && posterImageVersion !== null;
  const images = state.images.map((i) => {
    if (posterSent && i.id === sent.posterImageId) return { ...i, version: posterImageVersion, uses: withUse(i.uses, 'video_poster') };
    return i;
  });
  return { ...state, gallery, images };
}

/** The gallery in the order the buttons ask for (positions are 1-based and follow the array). */
export function moveItem<T extends { id: string }>(items: readonly T[], id: string, delta: -1 | 1): T[] {
  const from = items.findIndex((i) => i.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= items.length) return [...items];
  const next = [...items];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}

/** The body of PUT gallery/order: every item with the version the panel holds. */
export const orderBody = (items: readonly { id: string; version: number }[]): { items: { id: string; version: number }[] } => ({ items: items.map((i) => ({ id: i.id, version: i.version })) });

/** Where an image is used, as message keys (admin.catalogue.media.uses.*), for the "remove it first" message. */
export function usesKeys(uses: readonly string[]): string[] {
  return uses.filter((u): u is ImageUse => u === 'main_image' || u === 'gallery_image' || u === 'video_poster');
}

/** Images that may be a video poster (approved: ready, with alt text or decorative, rights confirmed). */
export const approvedImages = (images: readonly ImageView[]): ImageView[] => images.filter((i) => i.approved);

/**
 * The race version to send with a main-image change. The images section loads its own copy of the race; the story, details
 * and status forms on the same page change the race too and the page learns the new version first. The newest version this
 * browser has seen is the right one: sending the older copy was a false "someone else changed this". A change by another
 * session is still unknown here, so it still gives a 409.
 */
export const newestRaceVersion = (sectionVersion: number, pageVersion: number | undefined): number => Math.max(sectionVersion, pageVersion ?? 0);
