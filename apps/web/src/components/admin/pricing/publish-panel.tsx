'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { formatInstant, localToIso, offsetAtLocal } from '@/lib/panel-time';
import { t } from '@/lib/i18n-admin';
import type { VersionDetail, VersionList } from '@/lib/pricing-panel';
import { Section } from '../catalogue/kit';
import { type AsyncAction, TextField, isVersionConflict, useRunner } from './pricing-kit';
import { requestPricesRefresh } from '@/lib/prices-refresh-client';

/**
 * Publishes a complete, saved draft now or at a later time. Publishing changes the prices of a package, so the API asks for
 * a fresh authenticator code. `replacesVersionId` is the last version of the timeline that was on screen: if someone published
 * since, the API says so (409) and nothing changes.
 */
interface Announce {
  (message: string): Promise<void>;
}

/**
 * Enter in a text, date or radio field of this form does not publish: publishing the prices (now, or on a date) happens
 * only when the button is activated, never as a side effect of typing a reason. Buttons keep their own Enter.
 */
export function noEnterSubmit(e: Pick<React.KeyboardEvent<HTMLFormElement>, 'key' | 'target' | 'preventDefault'>) {
  if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
}

export function PublishPanel({ version, list, blocked, onPublished, onReload, sectionId = 'publish', title }: {
  version: VersionDetail;
  list: VersionList;
  blocked: 'unsaved' | 'incomplete' | null;
  onPublished: Announce;
  onReload: AsyncAction;
  /** Task 16.3: the package page shows this panel too, under its own id and heading. */
  sectionId?: string;
  title?: string;
}) {
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [start, setStart] = useState('');
  const [startError, setStartError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const runner = useRunner();
  const last = list.items.find((v) => v.id === list.lastId);
  const current = list.items.find((v) => v.id === list.currentId);

  async function publish(e: React.FormEvent) {
    e.preventDefault();
    let validFrom: string | undefined;
    if (when === 'later') {
      const iso = localToIso(start, offsetAtLocal(start));
      if (iso === null || Date.parse(iso) <= Date.now()) {
        setStartError(t(iso === null ? 'admin.pricing.publish.startInvalid' : 'admin.pricing.publish.startPast'));
        return;
      }
      validFrom = iso;
    }
    setStartError(null);
    const body = { version: version.version, replacesVersionId: list.lastId, ...(validFrom ? { validFrom } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) };
    const r = await runner.run(() => api(`/admin/pricing/price-versions/${version.id}/publish`, { method: 'POST', body }));
    if (r) void requestPricesRefresh();
    if (r) await onPublished(validFrom ? t('admin.pricing.publish.scheduled', { when: formatInstant(validFrom) }) : t('admin.pricing.publish.published'));
  }

  return (
    <Section id={sectionId} title={title ?? t('admin.pricing.publish.title')}>
      <p>{t('admin.pricing.publish.help')}</p>
      {current ? <p>{t('admin.pricing.publish.endsCurrent', { label: current.label })}</p> : <p>{t('admin.pricing.publish.noCurrent')}</p>}
      {last && last.id !== current?.id ? <p className="notice" role="note">{t('admin.pricing.publish.afterScheduled', { label: last.label, when: formatInstant(last.validFrom) })}</p> : null}
      {blocked ? <p className="notice" role="note">{t(`admin.pricing.publish.blocked.${blocked}`)}</p> : null}
      {runner.prompt}
      <form method="post" className="form stack" data-mutation="price-publish" onSubmit={publish} onKeyDown={noEnterSubmit}>
        <fieldset className="field">
          <legend>{t('admin.pricing.publish.whenLegend')}</legend>
          {/* Task 16.3: the check-field layout gives each radio a 24px target (WCAG 2.5.8), here and on the package page. */}
          <div className="field field--check">
            <label htmlFor={`${sectionId}-now`}>
              <input id={`${sectionId}-now`} type="radio" name={`${sectionId}-when`} checked={when === 'now'} onChange={() => setWhen('now')} /> {t('admin.pricing.publish.now')}
            </label>
          </div>
          <div className="field field--check">
            <label htmlFor={`${sectionId}-later`}>
              <input id={`${sectionId}-later`} type="radio" name={`${sectionId}-when`} checked={when === 'later'} onChange={() => setWhen('later')} /> {t('admin.pricing.publish.later')}
            </label>
          </div>
        </fieldset>
        {when === 'later' ? (
          <TextField id={`${sectionId}-start`} label={t('admin.pricing.publish.startLabel')} hint={t('admin.pricing.publish.startHint')} type="datetime-local" required value={start} onChange={setStart} error={startError} />
        ) : null}
        <TextField id={`${sectionId}-reason`} label={t('admin.common.reason')} maxLength={500} value={reason} onChange={setReason} />
        <div className="actions">
          <button className="btn" type="submit" disabled={runner.busy || blocked !== null}>
            {t(when === 'now' ? 'admin.pricing.publish.button' : 'admin.pricing.publish.scheduleButton')}
          </button>
        </div>
        {runner.status}
        {isVersionConflict(runner.failure) ? (
          <button type="button" className="link-button" onClick={() => void onReload()}>
            {t('admin.pricing.common.reload')}
          </button>
        ) : null}
      </form>
    </Section>
  );
}
