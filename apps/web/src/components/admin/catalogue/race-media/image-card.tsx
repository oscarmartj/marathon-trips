'use client';

import { useEffect, useRef, useState } from 'react';
import { IMAGE_LICENCES } from '@mt/shared';
import {
  type DetailsDraft, type ImageView, type UseBlocker, detailsProblems, draftOf, sameDraft, useBlockers, usesKeys,
} from '@/lib/race-media-panel';
import { t } from '@/lib/i18n-admin';
import { ConfirmDialog } from './confirm-dialog';
import { FocusPicker, type Focus } from './focus-picker';

export interface CardContext {
  raceId: string;
  raceName: string;
  canManage: boolean;
  busy: boolean;
  isMain: boolean;
  inGallery: boolean;
  galleryCount: number;
  limits: { maxGalleryItems: number; mainMinWidth: number; mainMinHeight: number };
}

export interface CardActions {
  saveDetails: (draft: DetailsDraft) => void;
  saveFocus: (focus: Focus) => void;
  useAsMain: () => void;
  removeMain: () => void;
  addToGallery: (caption: string) => void;
  remove: () => void;
  takedown: (reason: string) => void;
}

/** The address of a private preview (session and permission, never cached). */
export const previewUrl = (raceId: string, imageId: string, kind: 'full' | 'card' | 'hero' | 'og'): string => `/api/admin/catalogue/races/${raceId}/media/images/${imageId}/preview/${kind}`;

const blockerKey = (b: UseBlocker): string => `admin.catalogue.media.blockers.${b}`;

/** One uploaded image: previews, details, focal point and what can be done with it. */
export function ImageCard({ image, ctx, actions }: { image: ImageView; ctx: CardContext; actions: CardActions }) {
  const saved = draftOf(image);
  const [draft, setDraft] = useState<DetailsDraft>(saved);
  const [focus, setFocus] = useState<Focus>({ focusXBp: image.focusXBp, focusYBp: image.focusYBp });
  const [caption, setCaption] = useState('');
  const [asking, setAsking] = useState<'delete' | 'takedown' | null>(null);
  const [reason, setReason] = useState('');
  // When the API gives the image a new version, follow what it saved, but keep edits the person has not saved yet.
  const last = useRef({ saved, focus });
  useEffect(() => {
    const before = last.current;
    setDraft((d) => (sameDraft(d, before.saved) ? draftOf(image) : d));
    setFocus((f) => (f.focusXBp === before.focus.focusXBp && f.focusYBp === before.focus.focusYBp ? { focusXBp: image.focusXBp, focusYBp: image.focusYBp } : f));
    last.current = { saved: draftOf(image), focus: { focusXBp: image.focusXBp, focusYBp: image.focusYBp } };
  }, [image.version, image.focusXBp, image.focusYBp]);

  const id = `media-${image.id}`;
  const off = !ctx.canManage || ctx.busy;
  const set = <K extends keyof DetailsDraft>(key: K, value: DetailsDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const dirty = !sameDraft(draft, saved);
  const focusDirty = focus.focusXBp !== image.focusXBp || focus.focusYBp !== image.focusYBp;
  const limits = { galleryCount: ctx.galleryCount, maxGallery: ctx.limits.maxGalleryItems, mainMinWidth: ctx.limits.mainMinWidth, mainMinHeight: ctx.limits.mainMinHeight, isMain: ctx.isMain, inGallery: ctx.inGallery };
  const mainBlockers = useBlockers(image, draft, 'main', limits);
  const galleryBlockers = useBlockers(image, draft, 'gallery', limits);
  const problems = detailsProblems(draft);
  const uses = usesKeys(image.uses);
  const pos = `${focus.focusXBp / 100}% ${focus.focusYBp / 100}%`;
  const full = previewUrl(ctx.raceId, image.id, 'full');
  const frame = (cls: string, label: string, overlay: boolean) => (
    <figure className={`media-preview ${cls}`}>
      <div className="media-preview__frame">
        <img src={full} alt="" style={{ objectPosition: pos }} />
        {overlay ? <span className="media-preview__title">{ctx.raceName}</span> : null}
      </div>
      <figcaption>{label}</figcaption>
    </figure>
  );
  const why = (blockers: UseBlocker[], idSuffix: string) =>
    blockers.length > 0 ? (
      <ul id={`${id}-${idSuffix}`} className="media-reasons">
        {blockers.map((b) => <li key={b}>{t(blockerKey(b), { width: ctx.limits.mainMinWidth, height: ctx.limits.mainMinHeight, max: ctx.limits.maxGalleryItems })}</li>)}
      </ul>
    ) : null;

  return (
    <article className="media-card card stack" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{image.altText.trim() || t('admin.catalogue.media.card.untitled', { width: image.width, height: image.height })}</h3>
      <p>
        <span className={image.approved ? 'badge' : 'badge badge--warn'}>{t(image.approved ? 'admin.catalogue.media.card.approved' : 'admin.catalogue.media.card.notApproved')}</span>
        {ctx.isMain ? <span className="badge">{t('admin.catalogue.media.card.isMain')}</span> : null}
        {ctx.inGallery ? <span className="badge">{t('admin.catalogue.media.card.inGallery')}</span> : null}
        {' '}
        {t('admin.catalogue.media.card.size', { width: image.width, height: image.height })}
      </p>

      <fieldset className="stack" disabled={off}>
        <legend>{t('admin.catalogue.media.details.title')}</legend>
        <p className="field__hint">{t('admin.catalogue.media.details.requiredNote')}</p>
        <div className="field">
          <label htmlFor={`${id}-alt`}>{t('admin.catalogue.media.details.alt')} <span aria-hidden="true">*</span></label>
          <textarea id={`${id}-alt`} rows={2} maxLength={500} required={!draft.decorative} aria-describedby={`${id}-alt-hint`} value={draft.altText} onChange={(e) => set('altText', e.target.value)} />
          <p id={`${id}-alt-hint`} className="field__hint">{t('admin.catalogue.media.details.altHint')}</p>
        </div>
        <div className="field field--check">
          <label htmlFor={`${id}-decorative`}>
            <input id={`${id}-decorative`} type="checkbox" checked={draft.decorative} onChange={(e) => set('decorative', e.target.checked)} /> {t('admin.catalogue.media.details.decorative')}
          </label>
        </div>
        <div className="field">
          <label htmlFor={`${id}-licence`}>{t('admin.catalogue.media.details.licence')} <span aria-hidden="true">*</span></label>
          <select id={`${id}-licence`} required value={draft.licence} onChange={(e) => set('licence', e.target.value as DetailsDraft['licence'])}>
            <option value="">{t('admin.catalogue.media.details.licenceChoose')}</option>
            {IMAGE_LICENCES.map((l) => <option key={l} value={l}>{t(`admin.catalogue.media.licences.${l}`)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-credit`}>{t('admin.catalogue.media.details.credit')}</label>
          <input id={`${id}-credit`} type="text" maxLength={200} aria-describedby={`${id}-credit-hint`} value={draft.credit} onChange={(e) => set('credit', e.target.value)} />
          <p id={`${id}-credit-hint`} className="field__hint">{t('admin.catalogue.media.details.creditHint')}</p>
        </div>
        <div className="field">
          <label htmlFor={`${id}-licence-url`}>{t('admin.catalogue.media.details.licenceUrl')}</label>
          <input id={`${id}-licence-url`} type="url" maxLength={500} inputMode="url" value={draft.licenceUrl} onChange={(e) => set('licenceUrl', e.target.value)} />
        </div>
        <div className="field field--check">
          <label htmlFor={`${id}-rights`}>
            <input id={`${id}-rights`} type="checkbox" checked={draft.rightsConfirmed} onChange={(e) => set('rightsConfirmed', e.target.checked)} /> {t('admin.catalogue.media.details.rights')}
          </label>
        </div>
        {dirty && problems.length > 0 ? (
          <ul className="media-reasons">{problems.map((p) => <li key={p}>{t(blockerKey(p))}</li>)}</ul>
        ) : null}
        <div className="actions">
          <button type="button" className="btn" disabled={!dirty} onClick={() => actions.saveDetails(draft)}>{t('admin.catalogue.media.details.save')}</button>
        </div>
      </fieldset>

      <fieldset className="stack" disabled={off}>
        <legend>{t('admin.catalogue.media.focus.title')}</legend>
        <FocusPicker id={`${id}-focus`} src={full} focus={focus} disabled={off} onChange={setFocus} />
        <div className="media-previews">
          {frame('media-preview--card', t('admin.catalogue.media.previews.card'), false)}
          {frame('media-preview--header', t('admin.catalogue.media.previews.header'), true)}
          {frame('media-preview--social', t('admin.catalogue.media.previews.social'), true)}
        </div>
        <p className="field__hint">{t('admin.catalogue.media.focus.saveHint')}</p>
        <div className="actions">
          <button type="button" className="btn" disabled={!focusDirty} onClick={() => actions.saveFocus(focus)}>{t('admin.catalogue.media.focus.save')}</button>
        </div>
      </fieldset>

      {ctx.canManage ? (
        <div className="stack">
          <div className="actions">
            {ctx.isMain ? (
              <button type="button" className="btn btn--plain" disabled={ctx.busy} onClick={actions.removeMain}>{t('admin.catalogue.media.use.removeMain')}</button>
            ) : (
              <button type="button" className="btn" disabled={ctx.busy || mainBlockers.length > 0} aria-describedby={mainBlockers.length > 0 ? `${id}-main-why` : undefined} onClick={actions.useAsMain}>{t('admin.catalogue.media.use.main')}</button>
            )}
          </div>
          {ctx.isMain ? null : why(mainBlockers, 'main-why')}
          <div className="field">
            <label htmlFor={`${id}-caption`}>{t('admin.catalogue.media.use.caption')}</label>
            <input id={`${id}-caption`} type="text" maxLength={300} value={caption} onChange={(e) => setCaption(e.target.value)} />
          </div>
          <div className="actions">
            <button type="button" className="btn" disabled={ctx.busy || galleryBlockers.length > 0} aria-describedby={galleryBlockers.length > 0 ? `${id}-gallery-why` : undefined} onClick={() => actions.addToGallery(caption.trim())}>{t('admin.catalogue.media.use.gallery')}</button>
          </div>
          {why(galleryBlockers, 'gallery-why')}
          <div className="actions">
            <button type="button" className="btn btn--plain" disabled={ctx.busy || uses.length > 0} aria-describedby={uses.length > 0 ? `${id}-delete-why` : undefined} onClick={() => setAsking('delete')}>{t('admin.catalogue.media.delete.button')}</button>
            <button type="button" className="btn btn--danger" disabled={ctx.busy} onClick={() => { setReason(''); setAsking('takedown'); }}>{t('admin.catalogue.media.takedown.button')}</button>
          </div>
          {uses.length > 0 ? (
            <p id={`${id}-delete-why`} className="field__hint">{t('admin.catalogue.media.delete.inUse', { uses: uses.map((u) => t(`admin.catalogue.media.uses.${u}`)).join(', ') })}</p>
          ) : null}
        </div>
      ) : null}

      {ctx.canManage ? (
        <>
      <ConfirmDialog
        open={asking === 'delete'}
        title={t('admin.catalogue.media.delete.title')}
        confirmLabel={t('admin.catalogue.media.delete.confirm')}
        danger
        busy={ctx.busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => { setAsking(null); actions.remove(); }}
      >
        <p>{t('admin.catalogue.media.delete.body')}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'takedown'}
        title={t('admin.catalogue.media.takedown.title')}
        confirmLabel={t('admin.catalogue.media.takedown.confirm')}
        confirmDisabled={reason.trim().length < 3}
        danger
        busy={ctx.busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => { setAsking(null); actions.takedown(reason.trim()); }}
      >
        <p>{t('admin.catalogue.media.takedown.body')}</p>
        <div className="field">
          <label htmlFor={`${id}-reason`}>{t('admin.catalogue.media.takedown.reason')} <span aria-hidden="true">*</span></label>
          <textarea id={`${id}-reason`} rows={3} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </ConfirmDialog>
        </>
      ) : null}
    </article>
  );
}
