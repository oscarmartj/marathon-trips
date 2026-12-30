'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import {
  type DetailsDraft, type GalleryItemView, type ImageView, type MediaState, MEDIA_MANAGE, VIDEO_EMBEDS_FLAG,
  afterAddImage, afterSetMain, afterVideoSaved, detailsBody, fileProblem, isVersionConflict, mediaErrorKey, megabytes, moveItem, orderBody, putImage,
  approvedImages, newestRaceVersion, refreshPublicPages, uploadImage,
} from '@/lib/race-media-panel';
import { Status } from '../../../auth/field';
import { Section } from '../kit';
import { GalleryList, VideoForm, itemName, type VideoInput } from './gallery';
import { ImageCard } from './image-card';
import { UploadZone } from './upload-zone';
import { claimRefusal } from '@/components/admin/claim-refusal';

/** Call signatures are interfaces because the copy test reads an arrow followed by text and a tag as page text. */
interface ApiCall {
  (): Promise<ApiResult>;
}
interface ApplyAnswer {
  (body: Record<string, unknown>): void;
}

interface Answer {
  status: number;
  body: { code?: string; hint?: string };
}

/** The wording for an API answer (every code the media API sends has its own text; others fall back to a general one). */
export function mediaMessage(r: Answer, maxBytes: number): string {
  const claim = claimRefusal(r.body);
  if (claim) return claim;
  const key = mediaErrorKey(r.status, r.body?.code, r.body?.hint);
  const params = { max: megabytes(maxBytes) };
  try {
    return t(`admin.catalogue.media.errors.${key}`, params);
  } catch {
    return t('admin.catalogue.media.errors.unknown', params);
  }
}

const DEFAULT_LIMITS = { maxGalleryItems: 24, maxBytes: 20 * 1024 * 1024, mainMinWidth: 1200, mainMinHeight: 630 };

/**
 * Task 15.2b: the race's "Images and video" section. Every change goes to the API, and the answer updates what the page
 * holds: the race's new version after a main image, the image's new version after it is published (main image, gallery,
 * poster). Nothing is reloaded to learn a version. Only "someone else changed this" (409) and the removals, which return no
 * versions, load the list again.
 */
export function RaceMedia({ raceId, raceName, raceVersion, onRaceChanged }: { raceId: string; raceName: string; raceVersion?: number; onRaceChanged: () => void }) {
  const [state, setState] = useState<MediaState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [busy, setBusy] = useState(false);
  const [permissions, setPermissions] = useState<{ isOwner: boolean; list: string[] } | null>(null);
  const [videosOn, setVideosOn] = useState(false);
  const [upload, setUpload] = useState<{ name: string; percent: number } | null>(null);
  const [failed, setFailed] = useState<File | null>(null);
  const abort = useRef<(() => void) | null>(null);
  const focusAfter = useRef<string | null>(null);
  const limits = state?.limits ?? DEFAULT_LIMITS;

  const load = useCallback(async () => {
    const r = await api<MediaState>(`/admin/catalogue/races/${raceId}/media`);
    if (r.status === 200) {
      setState(r.body as unknown as MediaState);
      setLoadError(null);
    } else setLoadError(mediaMessage(r, DEFAULT_LIMITS.maxBytes));
  }, [raceId]);

  useEffect(() => {
    void load();
    void api<{ isOwner?: boolean; permissions?: string[] }>('/auth/staff/session').then((r) => {
      if (r.status === 200) setPermissions({ isOwner: r.body.isOwner === true, list: r.body.permissions ?? [] });
    });
    // The flag list needs a permission most staff do not have: when it cannot be read, videos stay off.
    void api<Array<{ key: string; enabled: boolean }>>('/admin/flags').then((r) => {
      if (r.status === 200 && Array.isArray(r.body)) setVideosOn((r.body as unknown as Array<{ key: string; enabled: boolean }>).some((f) => f.key === VIDEO_EMBEDS_FLAG && f.enabled));
    });
  }, [load]);

  // Keep the keyboard on the button that was used to move a gallery entry (or its twin when it is now disabled).
  useEffect(() => {
    const key = focusAfter.current;
    if (!key || !state) return;
    focusAfter.current = null;
    const [id, dir] = key.split(':');
    const own = document.querySelector<HTMLButtonElement>(`[data-move="${id}:${dir}"]`);
    const twin = document.querySelector<HTMLButtonElement>(`[data-move="${id}:${dir === 'up' ? 'down' : 'up'}"]`);
    (own && !own.disabled ? own : twin)?.focus();
  }, [state]);

  const canManage = permissions !== null && (permissions.isOwner || permissions.list.includes(MEDIA_MANAGE));

  /** Runs one change. On success `apply` updates the page from the answer; on a version clash the list is loaded again. */
  async function change(call: ApiCall, apply: ApplyAnswer, done: string, opts: { reload?: boolean; race?: boolean } = {}): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    const r = await call();
    let ok = false;
    if (r.status >= 200 && r.status < 300) {
      ok = true;
      apply(r.body as Record<string, unknown>);
      const purged = await refreshPublicPages();
      setAnnounce(`${done} ${t(purged ? 'admin.catalogue.media.savedLive' : 'admin.catalogue.media.savedLater')}`);
      if (opts.reload) await load();
      if (opts.race) onRaceChanged();
    } else if (isVersionConflict(r)) {
      setProblem(t('admin.catalogue.media.errors.version_conflict'));
      setAnnounce('');
      await load();
    } else {
      setProblem(mediaMessage(r, limits.maxBytes));
      setAnnounce('');
      if (r.status === 409) await load();
    }
    setBusy(false);
    return ok;
  }

  async function sendFile(file: File) {
    const early = fileProblem(file, limits.maxBytes);
    if (early) {
      setProblem(t(`admin.catalogue.media.errors.file_${early}`, { max: megabytes(limits.maxBytes), name: file.name }));
      return;
    }
    setProblem(null);
    setFailed(null);
    setUpload({ name: file.name, percent: 0 });
    setAnnounce(t('admin.catalogue.media.upload.started', { name: file.name }));
    const job = uploadImage(raceId, file, { onProgress: (percent) => setUpload({ name: file.name, percent }) });
    abort.current = job.abort;
    const r = await job.promise;
    abort.current = null;
    setUpload(null);
    if (r.status >= 200 && r.status < 300) {
      const image = r.body as unknown as ImageView;
      setState((s) => s && putImage(s, image));
      setAnnounce(t(image.duplicate ? 'admin.catalogue.media.upload.duplicate' : 'admin.catalogue.media.upload.done', { name: file.name }));
    } else if (r.body?.code === 'aborted') {
      setAnnounce(t('admin.catalogue.media.upload.cancelled', { name: file.name }));
    } else {
      setProblem(mediaMessage(r, limits.maxBytes));
      setAnnounce('');
      setFailed(file);
    }
  }

  async function sendFiles(files: File[]) {
    for (const f of files) await sendFile(f);
  }

  const saveDetails = (image: ImageView, draft: DetailsDraft) =>
    change(() => api(`/admin/catalogue/races/${raceId}/media/images/${image.id}`, { method: 'PATCH', body: detailsBody(draft, image) }), (b) => setState((s) => s && putImage(s, b as unknown as ImageView)), t('admin.catalogue.media.details.saved'));

  const saveFocus = (image: ImageView, f: { focusXBp: number; focusYBp: number }) =>
    change(() => api(`/admin/catalogue/races/${raceId}/media/images/${image.id}/focus`, { method: 'PUT', body: { version: image.version, ...f } }), (b) => setState((s) => s && putImage(s, b as unknown as ImageView)), t('admin.catalogue.media.focus.saved'));

  const setMain = (image: ImageView | null) =>
    change(
      () => api(`/admin/catalogue/races/${raceId}/main-image`, { method: 'PUT', body: image ? { imageId: image.id, imageVersion: image.version, version: newestRaceVersion(state!.race.version, raceVersion) } : { imageId: null, version: newestRaceVersion(state!.race.version, raceVersion) } }),
      (b) => setState((s) => s && afterSetMain(s, b as unknown as { version: number; mainImageId: string | null; imageVersion: number | null })),
      t(image ? 'admin.catalogue.media.use.mainDone' : 'admin.catalogue.media.use.mainRemoved'),
      { race: true },
    );

  const addToGallery = (image: ImageView, caption: string) =>
    change(
      () => api(`/admin/catalogue/races/${raceId}/gallery/images`, { method: 'POST', body: { imageId: image.id, imageVersion: image.version, ...(caption ? { caption: { 'en-AU': caption } } : {}) } }),
      (b) => setState((s) => s && afterAddImage(s, b as unknown as GalleryItemView, (b as { imageVersion: number }).imageVersion)),
      t('admin.catalogue.media.use.galleryDone'),
    );

  const removeImage = (image: ImageView) =>
    change(() => api(`/admin/catalogue/races/${raceId}/media/images/${image.id}?version=${image.version}`, { method: 'DELETE' }), () => undefined, t('admin.catalogue.media.delete.done'), { reload: true });

  const takedown = (image: ImageView, reason: string) =>
    change(() => api(`/admin/catalogue/races/${raceId}/media/images/${image.id}/takedown`, { method: 'POST', body: { reason } }), () => undefined, t('admin.catalogue.media.takedown.done'), { reload: true, race: true });

  async function move(id: string, delta: -1 | 1) {
    if (!state || busy) return;
    const next = moveItem(state.gallery, id, delta);
    const item = state.gallery.find((g) => g.id === id)!;
    const position = next.findIndex((g) => g.id === id) + 1;
    focusAfter.current = `${id}:${delta < 0 ? 'up' : 'down'}`;
    await change(
      () => api(`/admin/catalogue/races/${raceId}/gallery/order`, { method: 'PUT', body: orderBody(next) }),
      (b) => setState((s) => s && { ...s, gallery: b as unknown as GalleryItemView[] }),
      t('admin.catalogue.media.gallery.moved', { name: itemName(item, state.images), position, count: next.length }),
    );
  }

  const removeItem = (item: GalleryItemView) =>
    change(
      () => api(`/admin/catalogue/races/${raceId}/gallery/${item.id}?version=${item.version}`, { method: 'DELETE' }),
      () => undefined,
      t('admin.catalogue.media.gallery.removed', { name: itemName(item, state!.images) }),
      { reload: true },
    );

  async function checkLink(url: string): Promise<string | null> {
    const r = await api<{ provider?: string; videoId?: string }>('/admin/catalogue/media/video-url', { method: 'POST', body: { url } });
    if (r.status !== 200 || !r.body.provider) return null;
    return t('admin.catalogue.media.video.found', { provider: t(`admin.catalogue.media.providers.${r.body.provider}`), id: r.body.videoId ?? '' });
  }

  async function addVideo(v: VideoInput): Promise<boolean> {
    const body = {
      url: v.url.trim(), title: { 'en-AU': v.title.trim() }, hasCaptions: v.hasCaptions,
      ...(v.transcriptUrl.trim() ? { transcriptUrl: v.transcriptUrl.trim() } : {}), ...(v.posterImageId ? { posterImageId: v.posterImageId } : {}),
    };
    return change(
      () => api(`/admin/catalogue/races/${raceId}/gallery/videos`, { method: 'POST', body }),
      (b) => setState((s) => s && afterVideoSaved(s, b as unknown as GalleryItemView, { posterImageId: v.posterImageId || undefined }, (b as { posterImageVersion: number | null }).posterImageVersion)),
      t('admin.catalogue.media.video.added'),
    );
  }

  if (!state) return loadError ? <Status message={loadError} /> : <p role="status">{t('admin.common.loading')}</p>;

  const uploadsOff = !canManage || busy || upload !== null || !state.status.uploadsEnabled;
  const uploadReason = !canManage ? t('admin.catalogue.media.noPermission') : !state.status.uploadsEnabled ? t('admin.catalogue.media.upload.unavailable') : null;
  const approvedPosters = approvedImages(state.images);

  return (
    <div className="stack">
      {!canManage && permissions !== null ? <p className="notice" role="note">{t('admin.catalogue.media.noPermission')}</p> : null}
      <p>{t('admin.catalogue.media.intro')}</p>
      <Status message={problem} />
      <p role="status" aria-live="polite" className="media-live">{announce}</p>

      <UploadZone disabled={uploadsOff} reason={uploadReason} maxBytes={state.limits.maxBytes} onFiles={(f) => void sendFiles(f)} />
      {upload ? (
        <div className="stack">
          <label htmlFor="media-upload-progress">{t('admin.catalogue.media.upload.progress', { name: upload.name, percent: upload.percent })}</label>
          <progress id="media-upload-progress" max={100} value={upload.percent}>{upload.percent}%</progress>
          <div className="actions">
            <button type="button" className="btn btn--plain" onClick={() => abort.current?.()}>{t('admin.catalogue.media.upload.cancel')}</button>
          </div>
        </div>
      ) : null}
      {failed ? (
        <div className="actions">
          <button type="button" className="btn" disabled={uploadsOff} onClick={() => void sendFile(failed)}>{t('admin.catalogue.media.upload.retry', { name: failed.name })}</button>
        </div>
      ) : null}

      <h3>{t('admin.catalogue.media.images.title')}</h3>
      {state.images.length === 0 ? <p>{t('admin.catalogue.media.images.empty')}</p> : null}
      {state.images.map((image) => (
        <ImageCard
          key={image.id}
          image={image}
          ctx={{
            raceId, raceName: raceName || t('admin.catalogue.media.raceNameFallback'), canManage, busy: busy || upload !== null, isMain: state.race.mainImageId === image.id,
            inGallery: state.gallery.some((g) => g.imageId === image.id), galleryCount: state.gallery.length, limits: state.limits,
          }}
          actions={{
            saveDetails: (d) => void saveDetails(image, d),
            saveFocus: (f) => void saveFocus(image, f),
            useAsMain: () => void setMain(image),
            removeMain: () => void setMain(null),
            addToGallery: (c) => void addToGallery(image, c),
            remove: () => void removeImage(image),
            takedown: (reason) => void takedown(image, reason),
          }}
        />
      ))}

      <h3>{t('admin.catalogue.media.gallery.title')}</h3>
      <GalleryList raceId={raceId} items={state.gallery} images={state.images} max={state.limits.maxGalleryItems} canManage={canManage} busy={busy} onMove={(id, d) => void move(id, d)} onRemove={(i) => void removeItem(i)} />

      <h3>{t('admin.catalogue.media.video.heading')}</h3>
      <VideoForm enabled={videosOn} canManage={canManage} posters={approvedPosters} busy={busy} checkLink={checkLink} onSubmit={addVideo} />
    </div>
  );
}

/** The section as the race page shows it. */
export function RaceMediaSection({ raceId, raceName, raceVersion, onRaceChanged }: { raceId: string; raceName: string; raceVersion?: number; onRaceChanged: () => void }) {
  return (
    <Section id="race-media" title={t('admin.catalogue.media.title')}>
      <RaceMedia raceId={raceId} raceName={raceName} raceVersion={raceVersion} onRaceChanged={onRaceChanged} />
    </Section>
  );
}
