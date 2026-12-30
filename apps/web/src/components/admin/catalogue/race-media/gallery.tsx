'use client';

import { type FormEvent, useState } from 'react';
import { type GalleryItemView, type ImageView, textOf } from '@/lib/race-media-panel';
import { t } from '@/lib/i18n-admin';
import { previewUrl } from './image-card';
import { ConfirmButton } from '../../kit';

/** What a gallery entry is called in buttons and announcements. */
export function itemName(item: GalleryItemView, images: readonly ImageView[]): string {
  if (item.kind === 'video') return textOf(item.videoTitle) || t('admin.catalogue.media.gallery.untitledVideo');
  const image = images.find((i) => i.id === item.imageId);
  return image?.altText.trim() || (image?.decorative ? t('admin.catalogue.media.gallery.decorativeImage') : t('admin.catalogue.media.gallery.untitledImage'));
}

/** The gallery in order. Moving is by buttons (up and down), never by dragging, so it works from the keyboard. */
export function GalleryList({
  raceId, items, images, max, canManage, busy, onMove, onRemove,
}: {
  raceId: string;
  items: GalleryItemView[];
  images: ImageView[];
  max: number;
  canManage: boolean;
  busy: boolean;
  onMove: (id: string, delta: -1 | 1) => void;
  onRemove: (item: GalleryItemView) => void;
}) {
  if (items.length === 0) return <p>{t('admin.catalogue.media.gallery.empty')}</p>;
  return (
    <div className="stack">
      <p>{t('admin.catalogue.media.gallery.count', { count: items.length, max })}</p>
      <ol className="media-gallery plain-list" aria-label={t('admin.catalogue.media.gallery.listLabel')}>
        {items.map((item, i) => {
          const name = itemName(item, images);
          return (
            <li key={item.id} className="media-gallery__item card">
              {item.kind === 'image' && item.imageId ? (
                <img className="media-gallery__thumb" src={previewUrl(raceId, item.imageId, 'card')} alt="" />
              ) : (
                <span className="badge">{item.videoProvider ? t(`admin.catalogue.media.providers.${item.videoProvider}`) : t('admin.catalogue.media.gallery.video')}</span>
              )}
              <div className="stack">
                <p><strong>{t('admin.catalogue.media.gallery.position', { position: i + 1, count: items.length })}</strong> {name}</p>
                {item.kind === 'video' ? <p className="field__hint">{t('admin.catalogue.media.gallery.videoFacts', { id: item.videoId ?? '', captions: t(item.hasCaptions ? 'admin.catalogue.media.gallery.captionsYes' : 'admin.catalogue.media.gallery.captionsNo') })}</p> : null}
                {textOf(item.caption) ? <p className="field__hint">{textOf(item.caption)}</p> : null}
                {canManage ? (
                  <span className="actions">
                    <button type="button" className="btn" data-move={`${item.id}:up`} disabled={busy || i === 0} aria-label={t('admin.catalogue.media.gallery.moveUpLabel', { name })} onClick={() => onMove(item.id, -1)}>{t('admin.catalogue.media.gallery.moveUp')}</button>
                    <button type="button" className="btn" data-move={`${item.id}:down`} disabled={busy || i === items.length - 1} aria-label={t('admin.catalogue.media.gallery.moveDownLabel', { name })} onClick={() => onMove(item.id, 1)}>{t('admin.catalogue.media.gallery.moveDown')}</button>
                    <ConfirmButton disabled={busy} text={t('admin.catalogue.media.gallery.remove')} ariaLabel={t('admin.catalogue.media.gallery.removeLabel', { name })} title={t('admin.catalogue.media.gallery.removeLabel', { name })} body={t('admin.catalogue.media.gallery.removeConfirm')} onConfirm={() => onRemove(item)} />
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Call signatures are interfaces because the copy test reads an arrow followed by text and a tag as page text. */
export interface CheckLink {
  (url: string): Promise<string | null>;
}
export interface SubmitVideo {
  (v: VideoInput): Promise<boolean>;
}

export interface VideoInput {
  url: string;
  title: string;
  hasCaptions: boolean;
  transcriptUrl: string;
  posterImageId: string;
}

/** Add a video: a pasted link (only the provider and video number are kept), a title, captions, an optional transcript and poster. */
export function VideoForm({
  enabled, canManage, posters, busy, checkLink, onSubmit,
}: {
  enabled: boolean;
  canManage: boolean;
  posters: ImageView[];
  busy: boolean;
  checkLink: CheckLink;
  onSubmit: SubmitVideo;
}) {
  const empty: VideoInput = { url: '', title: '', hasCaptions: false, transcriptUrl: '', posterImageId: '' };
  const [v, setV] = useState<VideoInput>(empty);
  const [checked, setChecked] = useState<{ ok: boolean; text: string } | null>(null);
  const off = !enabled || !canManage || busy;
  const set = <K extends keyof VideoInput>(key: K, value: VideoInput[K]) => setV((d) => ({ ...d, [key]: value }));
  const ready = v.url.trim() !== '' && v.title.trim() !== '' && (v.transcriptUrl.trim() === '' || /^https:\/\//i.test(v.transcriptUrl.trim()));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await onSubmit(v)) {
      setV(empty);
      setChecked(null);
    }
  }
  return (
    <form method="post" className="stack catalogue-form" onSubmit={(e) => void submit(e)} aria-describedby="media-video-note">
      {!enabled ? <p id="media-video-note" className="notice" role="note">{t('admin.catalogue.media.video.disabled')}</p> : <p id="media-video-note" className="field__hint">{t('admin.catalogue.media.video.note')}</p>}
      <fieldset className="stack" disabled={off}>
        <legend>{t('admin.catalogue.media.video.title')}</legend>
        <div className="field">
          <label htmlFor="media-video-url">{t('admin.catalogue.media.video.url')} <span aria-hidden="true">*</span></label>
          <input id="media-video-url" type="url" required maxLength={500} value={v.url} onChange={(e) => { set('url', e.target.value); setChecked(null); }} />
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn--plain"
            disabled={v.url.trim() === ''}
            onClick={async () => {
              const found = await checkLink(v.url.trim());
              setChecked(found === null ? { ok: false, text: t('admin.catalogue.media.errors.video_url_unsupported') } : { ok: true, text: found });
            }}
          >
            {t('admin.catalogue.media.video.check')}
          </button>
        </div>
        {checked ? <p role={checked.ok ? 'status' : 'alert'} className={checked.ok ? 'notice' : 'form-error'}>{checked.text}</p> : null}
        <div className="field">
          <label htmlFor="media-video-title">{t('admin.catalogue.media.video.titleLabel')} <span aria-hidden="true">*</span></label>
          <input id="media-video-title" type="text" required maxLength={200} value={v.title} onChange={(e) => set('title', e.target.value)} />
        </div>
        <div className="field field--check">
          <label htmlFor="media-video-captions">
            <input id="media-video-captions" type="checkbox" checked={v.hasCaptions} onChange={(e) => set('hasCaptions', e.target.checked)} /> {t('admin.catalogue.media.video.captions')}
          </label>
        </div>
        <div className="field">
          <label htmlFor="media-video-transcript">{t('admin.catalogue.media.video.transcript')}</label>
          <input id="media-video-transcript" type="url" maxLength={500} value={v.transcriptUrl} onChange={(e) => set('transcriptUrl', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="media-video-poster">{t('admin.catalogue.media.video.poster')}</label>
          <select id="media-video-poster" value={v.posterImageId} onChange={(e) => set('posterImageId', e.target.value)}>
            <option value="">{t('admin.catalogue.media.video.posterNone')}</option>
            {posters.map((p) => <option key={p.id} value={p.id}>{p.altText.trim() || t('admin.catalogue.media.card.untitled', { width: p.width, height: p.height })}</option>)}
          </select>
        </div>
        <div className="actions">
          <button type="submit" className="btn" disabled={!ready}>{t('admin.catalogue.media.video.add')}</button>
        </div>
      </fieldset>
    </form>
  );
}
