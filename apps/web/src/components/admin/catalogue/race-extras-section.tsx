'use client';

import Link from 'next/link';
import { EXTRA_KINDS } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { ActionButton, EntityForm, Section, outcome, useLoad, type FieldDef } from './kit';
import { entryBody, type CatalogueEntry } from './race-extras';

const pick = (keys: readonly string[], prefix: string) => keys.map((k) => ({ value: k, label: t(`${prefix}.${k}`) }));

export function entryFields(): FieldDef[] {
  return [
    { key: 'name', label: t('admin.catalogue.raceExtras.name'), type: 'text', required: true, maxLength: 150 },
    { key: 'kind', label: t('admin.catalogue.raceExtras.kind'), type: 'select', options: pick(EXTRA_KINDS, 'admin.catalogue.extraKinds') },
    { key: 'description', label: t('admin.catalogue.raceExtras.description'), type: 'textarea', maxLength: 2000 },
    { key: 'pricingUnit', label: t('admin.catalogue.packages.pricingUnit'), type: 'select', options: pick(['per_person', 'per_booking'], 'admin.catalogue.pricingUnits') },
    { key: 'availableTo', label: t('admin.catalogue.packages.availableTo'), type: 'select', options: pick(['all', 'runners', 'supporters'], 'admin.catalogue.audiences') },
  ];
}

/** Where an entry is used: package links when the API sent offers, else only a count. */
export function UsedIn({ entry }: { entry: CatalogueEntry }) {
  const live = (entry.offers ?? []).filter((o) => !o.withdrawn);
  if (!entry.offers) return <>{t('admin.catalogue.raceExtras.usedCount', { count: entry.liveOffers })}</>;
  if (live.length === 0) return <>{t('admin.catalogue.raceExtras.unused')}</>;
  return (
    <ul className="plain-list">
      {live.map((o) => (
        <li key={o.extraId}>
          <Link href={`/admin/packages/${o.packageId}`}>{t('admin.catalogue.raceExtras.packageLink', { slug: o.packageSlug, year: o.editionYear })}</Link>
        </li>
      ))}
    </ul>
  );
}

/** The catalogue as a table; the edit forms and the archive button are passed in so the markup is testable on its own. */
export function RaceExtrasTable({ entries, actions }: { entries: readonly CatalogueEntry[]; actions: (e: CatalogueEntry) => React.ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <caption>{t('admin.catalogue.raceExtras.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.catalogue.raceExtras.name')}</th>
            <th scope="col">{t('admin.catalogue.raceExtras.kind')}</th>
            <th scope="col">{t('admin.catalogue.packages.pricingUnit')}</th>
            <th scope="col">{t('admin.catalogue.packages.availableTo')}</th>
            <th scope="col">{t('admin.catalogue.raceExtras.usedIn')}</th>
            <th scope="col">{t('admin.catalogue.raceExtras.status')}</th>
            <th scope="col">{t('admin.catalogue.common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <th scope="row">{enAU(e.name)}</th>
              <td>{t(`admin.catalogue.extraKinds.${e.kind}`)}</td>
              <td>{t(`admin.catalogue.pricingUnits.${e.pricingUnit}`)}</td>
              <td>{t(`admin.catalogue.audiences.${e.availableTo}`)}</td>
              <td><UsedIn entry={e} /></td>
              <td><span className={e.archived ? 'badge badge--warn' : 'badge'}>{t(e.archived ? 'admin.catalogue.raceExtras.archived' : 'admin.catalogue.raceExtras.active')}</span></td>
              <td>{actions(e)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "Extras and experiences": a race's catalogue (task 16.1b). Packages of the race offer these entries. */
export function RaceExtrasSection({ raceId }: { raceId: string }) {
  const { data: entries, error, reload } = useLoad<CatalogueEntry[]>(`/admin/catalogue/races/${raceId}/extras`);
  const base = `/admin/catalogue/races/${raceId}/extras`;
  const initial = { name: '', kind: 'excursion', description: '', pricingUnit: 'per_person', availableTo: 'all' };
  return (
    <Section id="race-extras" title={t('admin.catalogue.raceExtras.title')}>
      <p>{t('admin.catalogue.raceExtras.help')}</p>
      {error ? <p role="alert">{error}</p> : null}
      {entries === null ? (error ? null : <p role="status">{t('admin.common.loading')}</p>) : entries.length === 0 ? (
        <p>{t('admin.catalogue.raceExtras.none')}</p>
      ) : (
        <RaceExtrasTable
          entries={entries}
          actions={(e) => (
            <div className="stack">
              <details>
                <summary>{t('admin.catalogue.raceExtras.editSummary', { name: enAU(e.name) })}</summary>
                <EntityForm
                  key={`${e.id}-${e.version}`}
                  id={`race-extra-${e.id}`}
                  fields={entryFields()}
                  initial={{ name: enAU(e.name), kind: e.kind, description: enAU(e.description), pricingUnit: e.pricingUnit, availableTo: e.availableTo }}
                  submit={t('admin.catalogue.common.save')}
                  onSubmit={async (v) => {
                    const out = await outcome(() => api(`${base}/${e.id}`, { method: 'PATCH', body: { ...entryBody(v, e), version: e.version } }), t('admin.catalogue.common.saved'));
                    if (out.ok) void reload();
                    return out;
                  }}
                />
              </details>
              <ActionButton
                danger={!e.archived}
                text={t(e.archived ? 'admin.catalogue.raceExtras.restore' : 'admin.catalogue.raceExtras.archive')}
                run={() => api(`${base}/${e.id}`, { method: 'PATCH', body: { archived: !e.archived, version: e.version } })}
                onDone={() => void reload()}
              />
            </div>
          )}
        />
      )}
      <h3>{t('admin.catalogue.raceExtras.addTitle')}</h3>
      <EntityForm
        id="race-extra-new"
        fields={entryFields()}
        initial={initial}
        submit={t('admin.catalogue.raceExtras.addButton')}
        resetOnSuccess
        onSubmit={async (v) => {
          const out = await outcome(() => api(base, { method: 'POST', body: entryBody(v) }), t('admin.catalogue.raceExtras.added'));
          if (out.ok) void reload();
          return out;
        }}
      />
    </Section>
  );
}
