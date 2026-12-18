'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EXTRA_KINDS } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { chooseDraft } from '@/lib/package-setup';
import { formatMinor, type VersionDetail, type VersionList } from '@/lib/pricing-panel';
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

/** Task 19.6: an offer's price in its package, as the price lists give it (cents as text), or null when unknown. */
export interface OfferPrice {
  live: string | null;
  draft: string | null;
}
export type OfferPrices = Readonly<Record<string, OfferPrice>>;

/** "A$129.00", "No price yet", and "A$139.00 not published yet" when a recent draft changes it. Formatting only. */
export function offerPriceText(p: OfferPrice | undefined): string | null {
  if (!p) return null;
  const live = p.live === null ? t('admin.catalogue.raceExtras.noPrice') : formatMinor(p.live);
  return p.draft !== null && p.draft !== p.live ? t('admin.catalogue.raceExtras.priceWithDraft', { price: live, draft: formatMinor(p.draft) }) : live;
}

/**
 * The prices of the offers of a race's extras, per package (task 19.6, B-flows friction 4): for each package that offers
 * one, its price list, the version in force and the recent draft, through the pricing routes the package page uses. Null
 * while loading or when the session may not read prices (then nothing is shown).
 */
export function useOfferPrices(entries: readonly CatalogueEntry[] | null): OfferPrices | null {
  const ids = [...new Set((entries ?? []).flatMap((e) => (e.offers ?? []).filter((o) => !o.withdrawn).map((o) => o.packageId)))].sort();
  const key = ids.join(',');
  const [prices, setPrices] = useState(null as OfferPrices | null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const out: Record<string, OfferPrice> = {};
      for (const pid of key ? key.split(',') : []) {
        const l = await api<VersionList>(`/admin/pricing/packages/${pid}/price-versions`);
        if (l.status === 403) {
          if (live) setPrices(null);
          return;
        }
        if (l.status !== 200) continue;
        const list = l.body as unknown as VersionList;
        const choice = chooseDraft(list);
        const [cur, dr] = await Promise.all([
          list.currentId ? api<VersionDetail>(`/admin/pricing/price-versions/${list.currentId}`) : Promise.resolve(null),
          choice.kind === 'draft' ? api<VersionDetail>(`/admin/pricing/price-versions/${choice.draft.id}`) : Promise.resolve(null),
        ]);
        const rates = (r: typeof cur) => (r && r.status === 200 ? (r.body as unknown as VersionDetail).rates.extraRates : []);
        for (const x of rates(cur)) out[x.extraId] = { live: x.amountMinor, draft: out[x.extraId]?.draft ?? null };
        for (const x of rates(dr)) out[x.extraId] = { live: out[x.extraId]?.live ?? null, draft: x.amountMinor };
      }
      if (live) setPrices(out);
    })();
    return () => { live = false; };
  }, [key]);
  return prices;
}

/** Where an entry is used: package links when the API sent offers, else only a count; with prices, each one's price. */
export function UsedIn({ entry, prices }: { entry: CatalogueEntry; prices?: OfferPrices | null }) {
  const live = (entry.offers ?? []).filter((o) => !o.withdrawn);
  if (!entry.offers) return <>{t('admin.catalogue.raceExtras.usedCount', { count: entry.liveOffers })}</>;
  if (live.length === 0) return <>{t('admin.catalogue.raceExtras.unused')}</>;
  return (
    <ul className="plain-list">
      {live.map((o) => (
        <li key={o.extraId}>
          <Link href={`/admin/packages/${o.packageId}`}>{t('admin.catalogue.raceExtras.packageLink', { slug: o.packageSlug, year: o.editionYear })}</Link>
          {prices ? <>: {offerPriceText(prices[o.extraId] ?? { live: null, draft: null })}</> : null}
        </li>
      ))}
    </ul>
  );
}

/** The catalogue as a table; the edit forms and the archive button are passed in so the markup is testable on its own. */
export function RaceExtrasTable({ entries, actions, prices }: { entries: readonly CatalogueEntry[]; actions: (e: CatalogueEntry) => React.ReactNode; prices?: OfferPrices | null }) {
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
              <td><UsedIn entry={e} prices={prices} /></td>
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
  const prices = useOfferPrices(entries);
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
          prices={prices}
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
