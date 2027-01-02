'use client';

import { useState } from 'react';
import { RACE_ACCENTS } from '@mt/shared';
import { api } from '@/lib/api-client';
import { refreshPublicPages } from '@/lib/race-media-panel';
import { MAX_CHALLENGE_FACTS, MAX_KNOW_BEFORE_YOU_GO, STORY_LIMITS, blankFact, blankListRow, moveRow, storyBody, storyDraftOf, storyProblem, type StoredStory } from '@/lib/race-story-panel';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { Section, catalogueError } from './kit';
import { FactsPreview, KnowPreview } from './story-preview';

interface Message {
  text: string;
  tone: 'error' | 'info';
}

/** Task 17.2: "Race story" on the race page: the accent colour, up to four challenge facts and the "Know before you go" list. */
export function RaceStorySection({ raceId, race, onSaved }: { raceId: string; race: StoredStory & { version: number }; onSaved: () => void }) {
  const [draft, setDraft] = useState(() => { return storyDraftOf(race); });
  const [message, setMessage] = useState(null as Message | null);
  const [busy, setBusy] = useState(false);

  const setFact = (i: number, patch: Partial<{ value: string; label: string }>) => setDraft((d) => ({ ...d, facts: d.facts.map((f, n) => (n === i ? { ...f, ...patch } : f)) }));
  const setKnow = (i: number, text: string) => setDraft((d) => ({ ...d, know: d.know.map((k, n) => (n === i ? { ...k, text } : k)) }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = storyProblem(draft);
    if (problem) return setMessage({ text: t(`admin.catalogue.story.problems.${problem}`), tone: 'error' });
    setBusy(true);
    const r = await api(`/admin/catalogue/races/${raceId}/story`, { method: 'PUT', body: storyBody(draft, race.version) });
    setBusy(false);
    if (r.status === 200) {
      // The answer is the saved race: the form shows what is stored (other languages included), with its new version.
      setDraft(storyDraftOf(r.body as unknown as StoredStory));
      setMessage({ text: t('admin.catalogue.story.saved'), tone: 'info' });
      void refreshPublicPages();
      onSaved();
    } else setMessage({ text: catalogueError(r), tone: 'error' });
  }

  return (
    <Section id="race-story" title={t('admin.catalogue.story.title')}>
      <p>{t('admin.catalogue.story.help')}</p>
      <form method="post" onSubmit={save} className="form stack catalogue-form">
        <fieldset className="field">
          <legend>{t('admin.catalogue.story.accent')}</legend>
          <p className="field__hint" id="story-accent-hint">{t('admin.catalogue.story.accentHint')}</p>
          <div className="actions" role="radiogroup" aria-describedby="story-accent-hint">
            <div className="field field--check">
              <label>
                <input type="radio" name="story-accent" checked={draft.accent === ''} onChange={() => setDraft({ ...draft, accent: '' })} /> {t('admin.catalogue.story.accentNone')}
              </label>
            </div>
            {RACE_ACCENTS.map((a) => (
              <div className="field field--check" key={a.key}>
                <label>
                  <input type="radio" name="story-accent" value={a.key} checked={draft.accent === a.key} onChange={() => setDraft({ ...draft, accent: a.key })} />
                  <span aria-hidden="true" style={{ display: 'inline-block', width: '1em', height: '1em', background: a.hex, border: '1px solid currentColor' }} /> {a.name}
                </label>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>{t('admin.catalogue.story.facts')}</legend>
          <p className="field__hint">{t('admin.catalogue.story.factsHint', { max: MAX_CHALLENGE_FACTS })}</p>
          {draft.facts.map((f, i) => (
            <div key={i} className="stack">
              <div className="field">
                <label htmlFor={`story-fact-value-${i}`}>{t('admin.catalogue.story.factValue', { number: i + 1 })}</label>
                <input id={`story-fact-value-${i}`} type="text" maxLength={STORY_LIMITS.factValue} value={f.value} onChange={(e) => setFact(i, { value: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor={`story-fact-label-${i}`}>{t('admin.catalogue.story.factLabel', { number: i + 1 })}</label>
                <input id={`story-fact-label-${i}`} type="text" maxLength={STORY_LIMITS.factLabel} value={f.label} onChange={(e) => setFact(i, { label: e.target.value })} />
              </div>
              <div className="actions">
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, facts: moveRow(draft.facts, i, -1) })} disabled={i === 0}>{t('admin.catalogue.story.moveUp')}</button>
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, facts: moveRow(draft.facts, i, 1) })} disabled={i === draft.facts.length - 1}>{t('admin.catalogue.story.moveDown')}</button>
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, facts: draft.facts.filter((_, n) => n !== i) })}>{t('admin.catalogue.story.removeFact', { number: i + 1 })}</button>
              </div>
            </div>
          ))}
          <div className="actions">
            <button type="button" className="btn" disabled={draft.facts.length >= MAX_CHALLENGE_FACTS} onClick={() => setDraft({ ...draft, facts: [...draft.facts, blankFact()] })}>{t('admin.catalogue.story.addFact')}</button>
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>{t('admin.catalogue.story.know')}</legend>
          <p className="field__hint">{t('admin.catalogue.story.knowHint', { max: MAX_KNOW_BEFORE_YOU_GO })}</p>
          {draft.know.map((k, i) => (
            <div key={i} className="stack">
              <div className="field">
                <label htmlFor={`story-know-${i}`}>{t('admin.catalogue.story.knowItem', { number: i + 1 })}</label>
                <textarea id={`story-know-${i}`} rows={2} maxLength={STORY_LIMITS.knowItem} value={k.text} onChange={(e) => setKnow(i, e.target.value)} />
              </div>
              <div className="actions">
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, know: moveRow(draft.know, i, -1) })} disabled={i === 0}>{t('admin.catalogue.story.moveUp')}</button>
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, know: moveRow(draft.know, i, 1) })} disabled={i === draft.know.length - 1}>{t('admin.catalogue.story.moveDown')}</button>
                <button type="button" className="link-button" onClick={() => setDraft({ ...draft, know: draft.know.filter((_, n) => n !== i) })}>{t('admin.catalogue.story.removeItem', { number: i + 1 })}</button>
              </div>
            </div>
          ))}
          <div className="actions">
            <button type="button" className="btn" disabled={draft.know.length >= MAX_KNOW_BEFORE_YOU_GO} onClick={() => setDraft({ ...draft, know: [...draft.know, blankListRow()] })}>{t('admin.catalogue.story.addItem')}</button>
          </div>
        </fieldset>

        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t('admin.catalogue.common.save')}</button>
        </div>
        {message ? <Status message={message.text} tone={message.tone} /> : null}
      </form>

      <h3>{t('admin.catalogue.story.preview')}</h3>
      <p className="field__hint">{t('admin.catalogue.story.previewHelp')}</p>
      <FactsPreview accent={draft.accent} facts={draft.facts} />
      <h4>{t('admin.catalogue.story.know')}</h4>
      <KnowPreview items={draft.know} />
    </Section>
  );
}
