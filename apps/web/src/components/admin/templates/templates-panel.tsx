'use client';

import { type FormEvent, useEffect, useState } from 'react';
import type { CustomTemplateAudienceValue, TemplateChannelValue } from '@mt/shared';
import { CUSTOM_TEMPLATE_AUDIENCES, TEMPLATE_CHANNELS } from '@mt/shared';
import { Status } from '../../auth/field';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { type TemplateDefinition, type TemplateRow, actionsFor, revisionInUse, canTestSend, createBody, customTemplateBody, customTemplates, mayTestSend, pickDefinition, placeholder } from '@/lib/templates-panel';
import { Section, useLoad } from '../catalogue/kit';
import { ConfirmButton } from '../kit';
import { claimRefusal } from '@/components/admin/claim-refusal';

interface Preview {
  subject: string | null;
  body: string | null;
  problems: Array<{ field: 'subject' | 'body'; kind: 'unknown_variable' | 'malformed' | 'body_only_variable' | 'missing_variable'; name?: string }>;
}

export function errorText(r: { status: number; body: { code?: string; details?: { rules?: number } } }): string {
  const claim = claimRefusal(r.body);
  if (claim) return claim;
  if (r.body?.code === 'custom_template_in_use') return t('admin.templates.errors.custom_template_in_use', { rules: r.body.details?.rules ?? 1 });
  if (r.status === 429) return t('admin.templates.errors.rate_limited');
  try {
    return t(`admin.templates.errors.${r.body?.code ?? ''}`);
  } catch {
    return r.status === 403 ? t('admin.templates.errors.forbidden') : r.status >= 500 ? t('admin.common.error') : t('admin.catalogue.errors.validation_failed');
  }
}

/**
 * Email and document wording. Staff pick a template, write the wording with {{variables}}, preview it with made-up
 * details and save it as a draft; a draft only goes out once it is put into use.
 */
export function TemplatesPanel() {
  // Task 12.2: the test button is shown to staff who may use it (the API checks again on every call).
  const session = useLoad<{ permissions: string[] }>('/auth/staff/session');
  const canTest = mayTestSend(session.data?.permissions ?? []);
  const [channel, setChannel] = useState<TemplateChannelValue>('email');
  const [key, setKey] = useState('');
  const defs = useLoad<{ items: TemplateDefinition[] }>('/admin/templates/definitions');
  const forChannel = defs.data?.items.filter((d) => { return d.channel === channel; }) ?? [];
  const def = pickDefinition(forChannel, key);
  const rows = useLoad<{ items: TemplateRow[] }>(def ? `/admin/templates/${channel}?key=${encodeURIComponent(def.key)}` : null);

  const [editing, setEditing] = useState<TemplateRow | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [testMessage, setTestMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);

  // A different template starts from its suggested wording.
  useEffect(() => {
    setEditing(null);
    setPreview(null);
    setMessage(null);
    setTestMessage(null);
    setSubject(def?.starter.subject ?? '');
    setBody(def?.starter.body ?? '');
  }, [def]);

  function edit(row: TemplateRow) {
    setEditing(row);
    setSubject(row.subject);
    setBody(row.body);
    setPreview(null);
    setMessage(null);
  }

  async function runPreview() {
    if (!def) return;
    const r = await api<Preview>(`/admin/templates/${channel}/preview`, { method: 'POST', body: { key: def.key, subject: subject.trim(), body } });
    if (r.status === 200) {
      setPreview(r.body as unknown as Preview);
      setMessage(null);
    } else setMessage({ text: errorText(r), tone: 'error' });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!def) return;
    const r = editing
      ? await api<TemplateRow>(`/admin/templates/${channel}/${editing.id}`, { method: 'PATCH', body: { version: editing.version, subject: subject.trim(), body } })
      : await api<TemplateRow>(`/admin/templates/${channel}`, { method: 'POST', body: createBody(def.key, subject, body) });
    if (r.status === 200 || r.status === 201) {
      const row = r.body as unknown as TemplateRow;
      setEditing(row);
      setMessage({ text: editing ? t('admin.templates.updated') : t('admin.templates.saved', { revision: row.revision }), tone: 'info' });
      await rows.reload();
    } else setMessage({ text: errorText(r), tone: 'error' });
  }

  async function testSend(row: TemplateRow) {
    const r = await api<{ queued: boolean }>(`/admin/templates/email/${row.id}/test-send`, { method: 'POST', body: {} });
    // Queued, never "sent": outside live mail an address not on the development allow-list is held back by the mail guard.
    if (r.status === 200) setTestMessage({ text: t('admin.templates.testQueued', { revision: row.revision }), tone: 'info' });
    else setTestMessage({ text: errorText(r), tone: 'error' });
  }

  async function change(row: TemplateRow, action: 'activate' | 'archive') {
    const r = await api<TemplateRow>(`/admin/templates/${channel}/${row.id}/${action}`, { method: 'POST', body: { version: row.version } });
    if (r.status === 200) {
      setMessage({ text: t(action === 'activate' ? 'admin.templates.activated' : 'admin.templates.archived', { revision: row.revision }), tone: 'info' });
      if (editing?.id === row.id) setEditing(null);
      await rows.reload();
    } else setMessage({ text: errorText(r), tone: 'error' });
  }

  const subjectLabel = t(channel === 'email' ? 'admin.templates.subjectEmail' : 'admin.templates.subjectDocument');
  return (
    <div className="stack">
      <Status message={defs.error} />
      <div className="field">
        <label htmlFor="tpl-channel">{t('admin.templates.channel')}</label>
        <select id="tpl-channel" value={channel} onChange={(e) => { setChannel(e.target.value as TemplateChannelValue); setKey(''); }}>
          {TEMPLATE_CHANNELS.map((c) => (
            <option key={c} value={c}>{t(`admin.templates.channels.${c}`)}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="tpl-key">{t('admin.templates.template')}</label>
        <select id="tpl-key" value={def?.key ?? ''} onChange={(e) => setKey(e.target.value)}>
          {forChannel.map((d) => (
            <option key={d.key} value={d.key}>
              {d.custom ? t(d.status === 'archived' ? 'admin.templates.custom.optionArchived' : 'admin.templates.custom.option', { label: d.label }) : d.label}
            </option>
          ))}
        </select>
      </div>

      {channel === 'email' ? <CustomTemplates defs={defs.data?.items ?? []} onChanged={async (k) => { await defs.reload(); if (k) setKey(k); }} /> : null}

      {def ? (
        <>
          <Section id="tpl-vars" title={t('admin.templates.variablesTitle')}>
            <p>{t('admin.templates.variablesHelp', { example: placeholder(def.variables[0]?.name ?? 'name') })}</p>
            <ul>
              {def.variables.map((v) => (
                <li key={v.name}><code>{placeholder(v.name)}</code>: {v.description}</li>
              ))}
            </ul>
          </Section>

          <Section id="tpl-editor" title={t('admin.templates.editorTitle')}>
            <form method="post" className="form stack" onSubmit={save}>
              {editing ? <p role="note">{t('admin.templates.editing', { revision: editing.revision })}</p> : null}
              <div className="field">
                <label htmlFor="tpl-subject">{subjectLabel}</label>
                <input id="tpl-subject" type="text" maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="tpl-body">{t('admin.templates.body')}</label>
                <textarea id="tpl-body" rows={14} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)} />
              </div>
              <div className="actions">
                <button className="btn" type="submit">{editing ? t('admin.templates.saveDraft') : t('admin.templates.newDraft')}</button>
                <button className="btn btn--secondary" type="button" onClick={() => void runPreview()}>{t('admin.templates.preview')}</button>
                <button className="btn btn--secondary" type="button" onClick={() => { setSubject(def.starter.subject); setBody(def.starter.body); }}>{t('admin.templates.useStarter')}</button>
                {editing ? <button className="btn btn--secondary" type="button" onClick={() => setEditing(null)}>{t('admin.templates.stopEditing')}</button> : null}
              </div>
              {message ? <Status message={message.text} tone={message.tone} /> : null}
            </form>
          </Section>

          {preview ? (
            <Section id="tpl-preview" title={t('admin.templates.previewTitle')}>
              <p className="field__hint">{t('admin.templates.previewNote')}</p>
              {preview.problems.length > 0 ? (
                <div role="alert" className="form-error">
                  <p>{t('admin.templates.problems')}</p>
                  <ul>
                    {preview.problems.map((p, i) => (
                      <li key={i}>
                        {p.kind === 'unknown_variable'
                          ? t('admin.templates.problemUnknown', { field: t(p.field === 'subject' ? (channel === 'email' ? 'admin.templates.fieldSubject' : 'admin.templates.fieldTitle') : 'admin.templates.fieldBody'), name: p.name ?? '' })
                          : p.kind === 'body_only_variable'
                            ? t('admin.templates.problemBodyOnly', { name: p.name ?? '' })
                            : p.kind === 'missing_variable'
                              ? t('admin.templates.problemMissing', { name: p.name ?? '' })
                              : t('admin.templates.problemMalformed', { field: t(p.field === 'subject' ? (channel === 'email' ? 'admin.templates.fieldSubject' : 'admin.templates.fieldTitle') : 'admin.templates.fieldBody') })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="stack">
                  <p><strong>{t(channel === 'email' ? 'admin.templates.previewSubject' : 'admin.templates.previewDocumentTitle', { subject: preview.subject ?? '' })}</strong></p>
                  <pre className="preview-text">{preview.body}</pre>
                </div>
              )}
            </Section>
          ) : null}

          <Section id="tpl-revisions" title={t('admin.templates.revisionsTitle')}>
            {rows.data && rows.data.items.length === 0 ? <p role="status">{t('admin.templates.noRevisions')}</p> : null}
            {rows.data && rows.data.items.length > 0 ? (
              <table className="table">
                <caption>{t('admin.templates.revisionsCaption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('admin.templates.columns.revision')}</th>
                    <th scope="col">{t('admin.templates.columns.language')}</th>
                    <th scope="col">{t('admin.templates.columns.status')}</th>
                    <th scope="col">{t('admin.templates.columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.data.items.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">{row.revision}</th>
                      <td>{row.locale}</td>
                      <td>{t(`admin.templates.status.${row.status}`)}</td>
                      <td>
                        <div className="actions">
                          {actionsFor(row).map((a) => {
                            if (a === 'pdf') return <a key={a} className="btn btn--secondary" href={`/api/admin/templates/document/${row.id}/pdf`} target="_blank" rel="noreferrer">{t('admin.templates.pdf')}</a>;
                            if ((a === 'edit' || a === 'activate') && def.status === 'archived') return null;
                            // Archiving is final in the API (an archived revision is never edited or put into use again).
                            if (a === 'archive') {
                              return (
                                <ConfirmButton
                                  key={a}
                                  text={t('admin.templates.archive')}
                                  ariaLabel={t('admin.templates.archiveLabel', { revision: row.revision })}
                                  title={t('admin.templates.archiveTitle', { revision: row.revision })}
                                  body={t(row.status === 'active' ? 'admin.templates.archiveActiveBody' : 'admin.templates.archiveBody')}
                                  onConfirm={() => change(row, 'archive')}
                                />
                              );
                            }
                            // Putting a draft into use archives the revision in use for good (the API keeps one in use at a time).
                            if (a === 'activate') {
                              const inUse = revisionInUse(rows.data?.items ?? []);
                              return (
                                <ConfirmButton
                                  key={a}
                                  text={t('admin.templates.activate')}
                                  title={t('admin.templates.activateTitle', { revision: row.revision })}
                                  body={inUse ? t('admin.templates.activateReplaces', { current: inUse.revision }) : t('admin.templates.activateFirst')}
                                  onConfirm={() => change(row, 'activate')}
                                />
                              );
                            }
                            return <button key={a} className="btn btn--secondary" type="button" onClick={() => edit(row)}>{t(`admin.templates.${a}`)}</button>;
                          })}
                          {canTestSend(row, canTest) ? (
                            <button className="btn btn--secondary" type="button" onClick={() => void testSend(row)} aria-label={t('admin.templates.testSendLabel', { revision: row.revision })}>
                              {t('admin.templates.testSend')}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {canTest && channel === 'email' ? <p className="field__hint">{t('admin.templates.testSendHint')}</p> : null}
            {testMessage ? <Status message={testMessage.text} tone={testMessage.tone} /> : null}
            <Status message={rows.error} />
          </Section>
        </>
      ) : (
        <p role="status">{t('admin.common.loading')}</p>
      )}
    </div>
  );
}

/**
 * Task 12.2: templates of your own. A name and who receives it; the key is made from the name by the API and never
 * changes. The recipient decides which variables the wording may use. Archiving is final and asks for confirmation.
 */
export interface CustomTemplatesProps {
  defs: readonly TemplateDefinition[];
  onChanged(key?: string): Promise<void>;
}

export function CustomTemplates({ defs, onChanged }: CustomTemplatesProps) {
  const mine = customTemplates(defs);
  const [label, setLabel] = useState('');
  const [audience, setAudience] = useState<CustomTemplateAudienceValue>('customer');
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    const r = await api<TemplateDefinition>('/admin/templates/custom', { method: 'POST', body: customTemplateBody(label, audience) });
    if (r.status === 201) {
      const row = r.body as unknown as TemplateDefinition;
      setLabel('');
      setMessage({ text: t('admin.templates.custom.created', { label: row.label }), tone: 'info' });
      await onChanged(row.key);
    } else setMessage({ text: errorText(r), tone: 'error' });
  }

  async function archive(d: TemplateDefinition) {
    const r = await api<TemplateDefinition>(`/admin/templates/custom/${d.id}/archive`, { method: 'POST', body: { version: d.version } });
    if (r.status === 200) {
      setMessage({ text: t('admin.templates.custom.archivedOne', { label: d.label }), tone: 'info' });
      await onChanged();
    } else setMessage({ text: errorText(r), tone: 'error' });
  }

  return (
    <Section id="tpl-custom" title={t('admin.templates.custom.title')}>
      <p>{t('admin.templates.custom.intro')}</p>
      <form method="post" className="form stack" onSubmit={create}>
        <div className="field">
          <label htmlFor="tpl-custom-name">{t('admin.templates.custom.name')}</label>
          <input id="tpl-custom-name" type="text" required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <fieldset className="field">
          <legend>{t('admin.templates.custom.audience')}</legend>
          {CUSTOM_TEMPLATE_AUDIENCES.map((a) => (
            <div key={a} className="field field--check">
              <input id={`tpl-custom-${a}`} type="radio" name="tpl-custom-audience" value={a} checked={audience === a} onChange={() => setAudience(a)} />
              <label htmlFor={`tpl-custom-${a}`}>{t(`admin.templates.custom.audiences.${a}`)}</label>
            </div>
          ))}
          <p className="field__hint">{t(`admin.templates.custom.audienceHints.${audience}`)}</p>
        </fieldset>
        <div className="actions">
          <button className="btn" type="submit">{t('admin.templates.custom.create')}</button>
        </div>
      </form>
      {message ? <Status message={message.text} tone={message.tone} /> : null}
      {mine.length === 0 ? <p role="status">{t('admin.templates.custom.none')}</p> : (
        <table className="table">
          <caption>{t('admin.templates.custom.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('admin.templates.custom.columns.name')}</th>
              <th scope="col">{t('admin.templates.custom.columns.audience')}</th>
              <th scope="col">{t('admin.templates.custom.columns.status')}</th>
              <th scope="col">{t('admin.templates.columns.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {mine.map((d) => (
              <tr key={d.key}>
                <th scope="row">{d.label}</th>
                <td>{t(`admin.templates.custom.audiences.${d.audience ?? 'customer'}`)}</td>
                <td>{t(`admin.templates.custom.status.${d.status ?? 'active'}`)}</td>
                <td>
                  {d.status === 'active' ? (
                    <div className="actions">
                      <ConfirmButton
                        text={t('admin.templates.custom.archive')}
                        ariaLabel={t('admin.templates.custom.archiveLabel', { label: d.label })}
                        title={t('admin.templates.custom.archiveLabel', { label: d.label })}
                        body={t('admin.templates.custom.archiveBody')}
                        confirmLabel={t('admin.templates.custom.confirmArchive', { label: d.label })}
                        onConfirm={() => archive(d)}
                      />
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
