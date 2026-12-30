'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { refreshPublicPages } from '@/lib/race-media-panel';
import { MAX_ITINERARY_DAYS, STORY_LIMITS, blankDay, itineraryBody, itineraryDraftOf, itineraryProblem, moveRow, type DayMode, type ItineraryDraft, type StoredDay } from '@/lib/race-story-panel';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { Section, catalogueError } from './kit';
import { ItineraryPreview } from './story-preview';

interface Message {
  text: string;
  tone: 'error' | 'info';
}

/** Task 17.2: "Itinerary" on the edition page: the days of the trip, with the race days marked. All days use dates, or all use day numbers. */
export function EditionItinerarySection({ editionId, itinerary, version, accent, onSaved }: { editionId: string; itinerary: readonly StoredDay[]; version: number; accent: string | null; onSaved: () => void }) {
  const [draft, setDraft] = useState(() => { return itineraryDraftOf(itinerary); });
  const [message, setMessage] = useState(null as Message | null);
  const [busy, setBusy] = useState(false);
  const setDay = (i: number, patch: Partial<ItineraryDraft['days'][number]>) => setDraft((d) => ({ ...d, days: d.days.map((r, n) => (n === i ? { ...r, ...patch } : r)) }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = itineraryProblem(draft);
    if (problem) return setMessage({ text: t(`admin.catalogue.story.problems.${problem}`), tone: 'error' });
    setBusy(true);
    const r = await api(`/admin/catalogue/editions/${editionId}/itinerary`, { method: 'PUT', body: itineraryBody(draft, version) });
    setBusy(false);
    if (r.status === 200) {
      // The answer is the saved edition: the days come back sorted, with the other languages kept.
      setDraft(itineraryDraftOf((r.body as unknown as { itinerary: StoredDay[] }).itinerary));
      setMessage({ text: t('admin.catalogue.story.itinerarySaved'), tone: 'info' });
      void refreshPublicPages();
      onSaved();
    } else setMessage({ text: catalogueError(r), tone: 'error' });
  }

  return (
    <Section id="edition-itinerary" title={t('admin.catalogue.story.itineraryTitle')}>
      <p>{t('admin.catalogue.story.itineraryHelp', { max: MAX_ITINERARY_DAYS })}</p>
      <form method="post" onSubmit={save} className="form stack catalogue-form">
        <div className="field">
          <label htmlFor="itinerary-mode">{t('admin.catalogue.story.dayMode')}</label>
          <select id="itinerary-mode" value={draft.mode} onChange={(e) => setDraft({ mode: e.target.value as DayMode, days: draft.days.map((d) => ({ ...d, when: '' })) })}>
            <option value="dates">{t('admin.catalogue.story.modeDates')}</option>
            <option value="numbers">{t('admin.catalogue.story.modeNumbers')}</option>
          </select>
          <p className="field__hint">{t('admin.catalogue.story.dayModeHint')}</p>
        </div>
        {draft.days.map((d, i) => (
          <fieldset key={i} className="field stack">
            <legend>{t('admin.catalogue.story.dayN', { number: i + 1 })}</legend>
            <div className="field">
              <label htmlFor={`itinerary-when-${i}`}>{draft.mode === 'dates' ? t('admin.catalogue.story.dayDate') : t('admin.catalogue.story.dayNumber')}</label>
              {draft.mode === 'dates' ? (
                <input id={`itinerary-when-${i}`} type="date" value={d.when} onChange={(e) => setDay(i, { when: e.target.value })} />
              ) : (
                <input id={`itinerary-when-${i}`} type="number" inputMode="numeric" min={1} max={60} value={d.when} onChange={(e) => setDay(i, { when: e.target.value })} />
              )}
            </div>
            <div className="field">
              <label htmlFor={`itinerary-title-${i}`}>{t('admin.catalogue.story.dayTitle')}</label>
              <input id={`itinerary-title-${i}`} type="text" maxLength={STORY_LIMITS.dayTitle} value={d.title} onChange={(e) => setDay(i, { title: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor={`itinerary-text-${i}`}>{t('admin.catalogue.story.dayText')}</label>
              <textarea id={`itinerary-text-${i}`} rows={2} maxLength={STORY_LIMITS.dayText} value={d.text} onChange={(e) => setDay(i, { text: e.target.value })} />
            </div>
            <div className="field field--check">
              <label htmlFor={`itinerary-race-${i}`}>
                <input id={`itinerary-race-${i}`} type="checkbox" checked={d.raceDay} onChange={(e) => setDay(i, { raceDay: e.target.checked })} /> {t('admin.catalogue.story.raceDay')}
              </label>
            </div>
            <div className="actions">
              <button type="button" className="link-button" disabled={i === 0} onClick={() => setDraft({ ...draft, days: moveRow(draft.days, i, -1) })}>{t('admin.catalogue.story.moveUp')}</button>
              <button type="button" className="link-button" disabled={i === draft.days.length - 1} onClick={() => setDraft({ ...draft, days: moveRow(draft.days, i, 1) })}>{t('admin.catalogue.story.moveDown')}</button>
              <button type="button" className="link-button" onClick={() => setDraft({ ...draft, days: draft.days.filter((_, n) => n !== i) })}>{t('admin.catalogue.story.removeDay', { number: i + 1 })}</button>
            </div>
          </fieldset>
        ))}
        <div className="actions">
          <button type="button" className="btn" disabled={draft.days.length >= MAX_ITINERARY_DAYS} onClick={() => setDraft({ ...draft, days: [...draft.days, blankDay()] })}>{t('admin.catalogue.story.addDay')}</button>
        </div>
        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t('admin.catalogue.common.save')}</button>
        </div>
        {message ? <Status message={message.text} tone={message.tone} /> : null}
      </form>
      <h3>{t('admin.catalogue.story.preview')}</h3>
      <p className="field__hint">{t('admin.catalogue.story.itineraryPreviewHelp')}</p>
      <ItineraryPreview mode={draft.mode} days={draft.days} accent={accent ?? ''} />
    </Section>
  );
}
