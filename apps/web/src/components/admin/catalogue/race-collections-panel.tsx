'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { collectionBody, collectionProblem, collectionValues, COLLECTION_LIMITS, idsWith, idsWithout, newCollectionValues, raceName, type CollectionDetail, type CollectionRace, type CollectionRow, type CollectionsView } from '@/lib/collections-panel';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { purgeHome } from './featured-races-panel';
import { EntityForm, type FieldDef, Section, catalogueError, outcome, useLoad } from './kit';

const fields = (): FieldDef[] => [
  { key: 'name', label: t('admin.catalogue.collections.name'), type: 'text', required: true, maxLength: COLLECTION_LIMITS.name },
  { key: 'slug', label: t('admin.catalogue.collections.slug'), type: 'text', maxLength: 80, hint: t('admin.catalogue.collections.slugHint') },
  { key: 'description', label: t('admin.catalogue.collections.description'), type: 'textarea', maxLength: COLLECTION_LIMITS.description, hint: t('admin.catalogue.collections.descriptionHint', { max: COLLECTION_LIMITS.description }) },
  { key: 'displayOrder', label: t('admin.catalogue.collections.order'), type: 'number', min: 0, max: 999, hint: t('admin.catalogue.collections.orderHint') },
  { key: 'published', label: t('admin.catalogue.collections.published'), type: 'checkbox', hint: t('admin.catalogue.collections.publishedHint') },
];

const ok = (r: { status: number }) => r.status >= 200 && r.status < 300;

/** Call signatures are interfaces because the copy test reads an arrow followed by text and a tag as page text. */
interface Reload {
  (): Promise<void>;
}

/** The races of one collection: remove, and find another race to add. Each change saves at once with the collection's version. */
function CollectionRaces({ collection, onChanged }: { collection: CollectionDetail; onChanged: Reload }) {
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<CollectionRace[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = collection.races.map((r) => r.id);
  const name = enAU(collection.name) || collection.slug;

  async function save(next: string[], done: string) {
    setBusy(true);
    const r = await api(`/admin/catalogue/collections/${collection.id}/races`, { method: 'PUT', body: { raceIds: next, version: collection.version } });
    setBusy(false);
    if (ok(r)) await purgeHome();
    setMessage(ok(r) ? { text: done, tone: 'info' } : { text: catalogueError(r), tone: 'error' });
    await onChanged();
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams({ pageSize: '20', ...(term.trim() ? { q: term.trim() } : {}) });
    const r = await api<{ items: CollectionRace[] }>(`/admin/catalogue/races?${params.toString()}`);
    if (r.status === 200) {
      setFound(r.body.items.filter((x) => !ids.includes(x.id)));
      setPick('');
      setMessage(null);
    } else setMessage({ text: catalogueError(r), tone: 'error' });
  }

  return (
    <div className="stack">
      <h3>{t('admin.catalogue.collections.racesTitle')}</h3>
      {collection.races.length === 0 ? (
        <p>{t('admin.catalogue.collections.racesEmpty')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.catalogue.collections.racesCaption', { name })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.catalogue.collections.raceStatus')}</th>
                <th scope="col">{t('admin.catalogue.collections.races')}</th>
                <th scope="col">{t('admin.catalogue.collections.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {collection.races.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    {raceName(r)}
                    {r.isDemo ? <> <span className="badge">{t('admin.catalogue.collections.raceDemo')}</span></> : null}
                  </th>
                  <td>{t(`admin.catalogue.raceStatuses.${r.status}`)}</td>
                  <td>
                    <button type="button" className="link-button" disabled={busy} aria-label={t('admin.catalogue.collections.removeLabel', { race: raceName(r) })} onClick={() => void save(idsWithout(ids, r.id), t('admin.catalogue.collections.removed', { race: raceName(r) }))}>
                      {t('admin.catalogue.collections.remove')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="inline-form" role="search" aria-label={t('admin.catalogue.collections.findForm')} onSubmit={(e) => void search(e)}>
        <div className="field">
          <label htmlFor={`collection-find-${collection.id}`}>{t('admin.catalogue.collections.findLabel')}</label>
          <input id={`collection-find-${collection.id}`} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <button className="btn" type="submit">{t('admin.catalogue.collections.findButton')}</button>
      </form>
      {found ? (
        found.length === 0 ? (
          <p role="status">{t('admin.catalogue.collections.findNone')}</p>
        ) : (
          <div className="inline-form">
            <div className="field">
              <label htmlFor={`collection-pick-${collection.id}`}>{t('admin.catalogue.collections.findResults')}</label>
              <select id={`collection-pick-${collection.id}`} value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">{t('admin.catalogue.collections.findPick')}</option>
                {found.map((r) => (
                  <option key={r.id} value={r.id}>{raceName(r)}</option>
                ))}
              </select>
            </div>
            <button type="button" className="btn" disabled={busy || pick === ''} onClick={() => void save(idsWith(ids, pick), t('admin.catalogue.collections.added', { race: raceName(found.find((r) => r.id === pick)!) }))}>
              {t('admin.catalogue.collections.add')}
            </button>
          </div>
        )
      ) : null}
      <Status message={message?.text ?? null} tone={message?.tone ?? 'error'} />
    </div>
  );
}

/** The editor of one collection: its fields, its races and a two-step delete. */
function CollectionEditor({ id, onChanged, onClose }: { id: string; onChanged: () => void; onClose: () => void }) {
  const { data, error, reload } = useLoad<CollectionDetail>(`/admin/catalogue/collections/${id}`);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = async () => {
    await reload();
    onChanged();
  };
  if (!data) return <div className="card stack">{error ? <Status message={error} /> : <p role="status">{t('admin.catalogue.collections.loading')}</p>}</div>;
  const name = enAU(data.name) || data.slug;
  return (
    <div className="card stack" data-collection-editor={data.id}>
      <h3>{t('admin.catalogue.collections.editorTitle', { name })}</h3>
      <EntityForm
        id={`collection-edit-${data.id}`}
        fields={fields()}
        initial={collectionValues(data)}
        submit={t('admin.catalogue.collections.save')}
        onSubmit={async (v) => {
          const bad = collectionProblem(v);
          if (bad) return { ok: false, message: t(`admin.catalogue.collections.problems.${bad}`) };
          const out = await outcome(() => api(`/admin/catalogue/collections/${data.id}`, { method: 'PATCH', body: { ...collectionBody(v, data), version: data.version } }), t('admin.catalogue.collections.saved'));
          if (out.ok) {
            await purgeHome();
            await refresh();
          }
          return out;
        }}
      />
      <CollectionRaces collection={data} onChanged={refresh} />
      <div className="actions">
        {confirming ? (
          <>
            <p>{t('admin.catalogue.collections.deleteConfirm')}</p>
            <button type="button" className="btn" onClick={async () => {
              const r = await api(`/admin/catalogue/collections/${data.id}`, { method: 'DELETE' });
              if (ok(r)) {
                await purgeHome();
                onChanged();
                onClose();
              } else setProblem(catalogueError(r));
            }}>{t('admin.catalogue.collections.deleteYes')}</button>
            <button type="button" className="link-button" onClick={() => setConfirming(false)}>{t('admin.catalogue.collections.deleteNo')}</button>
          </>
        ) : (
          <button type="button" className="link-button" onClick={() => setConfirming(true)}>{t('admin.catalogue.collections.delete')}</button>
        )}
        <button type="button" className="link-button" onClick={onClose}>{t('admin.catalogue.collections.close')}</button>
      </div>
      <Status message={problem} />
    </div>
  );
}

/** Task 17.3: race collections on the Races page: the list, a new collection form and an editor per collection. */
export function RaceCollectionsPanel() {
  const { data, error, reload } = useLoad<CollectionsView>('/admin/catalogue/collections');
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <Section id="race-collections" title={t('admin.catalogue.collections.title')}>
      <p>{t('admin.catalogue.collections.help')}</p>
      <Status message={error} />
      {data ? (
        <>
          {data.items.length === 0 ? (
            <p role="status">{t('admin.catalogue.collections.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption>{t('admin.catalogue.collections.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('admin.catalogue.collections.name')}</th>
                    <th scope="col">{t('admin.catalogue.collections.slug')}</th>
                    <th scope="col">{t('admin.catalogue.collections.order')}</th>
                    <th scope="col">{t('admin.catalogue.collections.state')}</th>
                    <th scope="col">{t('admin.catalogue.collections.races')}</th>
                    <th scope="col">{t('admin.catalogue.collections.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((c: CollectionRow) => (
                    <tr key={c.id}>
                      <th scope="row">{enAU(c.name) || c.slug}</th>
                      <td>{c.slug}</td>
                      <td>{c.displayOrder}</td>
                      <td>{t(c.published ? 'admin.catalogue.collections.statePublished' : 'admin.catalogue.collections.stateDraft')}</td>
                      <td>{c.raceCount ?? 0}</td>
                      <td>
                        <button type="button" className="link-button" aria-expanded={editing === c.id} aria-label={t('admin.catalogue.collections.editLabel', { name: enAU(c.name) || c.slug })} onClick={() => setEditing(editing === c.id ? null : c.id)}>
                          {t('admin.catalogue.collections.edit')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {editing ? <CollectionEditor key={editing} id={editing} onChanged={() => void reload()} onClose={() => setEditing(null)} /> : null}
          <h3>{t('admin.catalogue.collections.automaticTitle')}</h3>
          <p>{t('admin.catalogue.collections.automaticHelp', { days: data.automatic.windowDays, count: data.automatic.raceCount })}</p>
        </>
      ) : (
        <p role="status">{t('admin.common.loading')}</p>
      )}
      <h3>{t('admin.catalogue.collections.newTitle')}</h3>
      <EntityForm
        id="collection-new"
        fields={fields()}
        initial={newCollectionValues}
        submit={t('admin.catalogue.collections.create')}
        resetOnSuccess
        onSubmit={async (v) => {
          const bad = collectionProblem(v);
          if (bad) return { ok: false, message: t(`admin.catalogue.collections.problems.${bad}`) };
          const out = await outcome(() => api('/admin/catalogue/collections', { method: 'POST', body: collectionBody(v) }), t('admin.catalogue.collections.created'));
          if (out.ok) {
            await purgeHome();
            await reload();
          }
          return out;
        }}
      />
    </Section>
  );
}
