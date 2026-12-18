'use client';

import { api } from '@/lib/api-client';
import { enAU, wholeNumber, withOptionalEnAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { ActionButton, EntityForm, type FieldDef, Section, outcome, useLoad } from './kit';

export interface Hotel {
  id: string;
  name: string;
  address: string;
  city: string;
  countryCode: string;
  starRating: number | null;
  description: unknown;
  version: number;
  isDemo: boolean;
}

const fields = (): FieldDef[] => [
  { key: 'name', label: t('admin.catalogue.hotels.fields.name'), type: 'text', required: true, maxLength: 150 },
  { key: 'address', label: t('admin.catalogue.hotels.fields.address'), type: 'text', required: true, maxLength: 300 },
  { key: 'city', label: t('admin.catalogue.hotels.fields.city'), type: 'text', required: true, maxLength: 100 },
  { key: 'countryCode', label: t('admin.catalogue.races.fields.countryCode'), type: 'text', required: true, maxLength: 2, hint: t('admin.catalogue.hotels.fields.countryHint') },
  {
    key: 'starRating', label: t('admin.catalogue.hotels.fields.starRating'), type: 'select',
    options: [{ value: '', label: t('admin.catalogue.common.notSet') }, ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: t('admin.catalogue.hotels.stars', { count: n }) }))],
  },
  { key: 'description', label: t('admin.catalogue.hotels.fields.description'), type: 'textarea', maxLength: 2000 },
];

const body = (v: Record<string, string | boolean>, previous?: unknown) => ({
  name: String(v.name).trim(), address: String(v.address).trim(), city: String(v.city).trim(), countryCode: String(v.countryCode).trim().toUpperCase(),
  starRating: wholeNumber(String(v.starRating)) ?? null, description: withOptionalEnAU(previous, String(v.description)),
});

/**
 * Task 19.6 (B-flows friction 5): the hotels as a read-only table; each row's "Edit" opens its form (and "Delete") in
 * place, instead of every hotel being an open form.
 */
export function HotelsTable({ hotels, edit }: { hotels: readonly Hotel[]; edit: (h: Hotel) => React.ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <caption>{t('admin.catalogue.hotels.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.catalogue.hotels.fields.name')}</th>
            <th scope="col">{t('admin.catalogue.hotels.fields.city')}</th>
            <th scope="col">{t('admin.catalogue.hotels.columns.country')}</th>
            <th scope="col">{t('admin.catalogue.hotels.fields.starRating')}</th>
            <th scope="col">{t('admin.catalogue.common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {hotels.map((h) => (
            <tr key={`${h.id}-${h.version}`}>
              <th scope="row">{h.name} {h.isDemo ? <span className="badge">{t('admin.catalogue.common.demo')}</span> : null}</th>
              <td>{h.city}</td>
              <td>{h.countryCode}</td>
              <td>{h.starRating === null ? t('admin.catalogue.common.notSet') : t('admin.catalogue.hotels.stars', { count: h.starRating })}</td>
              <td>{edit(h)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Hotels: list, create, edit and delete (a hotel that is part of a package cannot be deleted). */
export function HotelsPanel() {
  const { data, error, reload } = useLoad<Hotel[]>('/admin/catalogue/hotels');
  return (
    <div className="stack">
      <Section id="hotels-list" title={t('admin.catalogue.hotels.listTitle')}>
        <Status message={error} />
        {data ? (
          data.length === 0 ? (
            <p role="status">{t('admin.catalogue.hotels.empty')}</p>
          ) : (
            <HotelsTable hotels={data} edit={(h) => (
              <details>
                <summary>{t('admin.catalogue.hotels.edit', { name: h.name })}</summary>
                <EntityForm
                  id={`hotel-${h.id}`}
                  fields={fields()}
                  initial={{ name: h.name, address: h.address, city: h.city, countryCode: h.countryCode, starRating: h.starRating === null ? '' : String(h.starRating), description: enAU(h.description) }}
                  submit={t('admin.catalogue.common.save')}
                  onSubmit={async (v) => {
                    const out = await outcome(() => api(`/admin/catalogue/hotels/${h.id}`, { method: 'PATCH', body: { ...body(v, h.description), version: h.version } }), t('admin.catalogue.common.saved'));
                    if (out.ok) void reload();
                    return out;
                  }}
                />
                <ActionButton danger text={t('admin.catalogue.hotels.delete')} run={() => api(`/admin/catalogue/hotels/${h.id}`, { method: 'DELETE' })} onDone={() => void reload()} />
              </details>
            )} />
          )
        ) : (
          <p role="status">{t('admin.common.loading')}</p>
        )}
      </Section>
      <Section id="hotels-new" title={t('admin.catalogue.hotels.newTitle')}>
        <EntityForm
          id="new-hotel"
          fields={fields()}
          initial={{ name: '', address: '', city: '', countryCode: 'AU', starRating: '', description: '' }}
          submit={t('admin.catalogue.hotels.create')}
          resetOnSuccess
          onSubmit={async (v) => {
            const out = await outcome(() => api('/admin/catalogue/hotels', { method: 'POST', body: body(v) }), t('admin.catalogue.hotels.created'));
            if (out.ok) void reload();
            return out;
          }}
        />
      </Section>
    </div>
  );
}
