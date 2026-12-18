'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { ConfirmDialog } from '../kit';
import { EntityForm, Section, catalogueError, outcome, useLoad, type FieldDef } from './kit';
import { offerBody, offerOf, offerValues, visibleEntries, type CatalogueEntry, type OfferedExtra } from './race-extras';

export interface StockOption {
  value: string;
  label: string;
}

/** The per-package fields of an offer (they stay on the offer, not in the catalogue). Schedule is for transfers only. */
export function offerFields(kind: string, pools: readonly StockOption[]): FieldDef[] {
  return [
    { key: 'mandatory', label: t('admin.catalogue.packages.mandatory'), type: 'checkbox', hint: t('admin.catalogue.packages.mandatoryHint') },
    { key: 'maxPerBooking', label: t('admin.catalogue.packages.maxPerBooking'), type: 'number', min: 1, max: 100 },
    { key: 'poolId', label: t('admin.catalogue.packages.extraPool'), type: 'select', options: [{ value: '', label: t('admin.catalogue.packages.noStockLimit') }, ...pools] },
    ...(kind === 'transfer'
      ? ([
          { key: 'departure', label: t('admin.catalogue.packages.scheduleDeparture'), type: 'text', maxLength: 100 },
          { key: 'origin', label: t('admin.catalogue.packages.scheduleOrigin'), type: 'text', maxLength: 150 },
          { key: 'destination', label: t('admin.catalogue.packages.scheduleDestination'), type: 'text', maxLength: 150 },
        ] as FieldDef[])
      : []),
  ];
}

/** One catalogue entry in a package: a checkbox to offer or withdraw it, and its settings once offered. */
export function OfferRow({ entry, offer, checkbox, settings }: { entry: CatalogueEntry; offer: OfferedExtra | undefined; checkbox: React.ReactNode; settings: React.ReactNode }) {
  return (
    <li className="stack">
      {checkbox}
      <p className="field__hint">
        {t('admin.catalogue.packages.extraLine', { name: enAU(entry.name), kind: t(`admin.catalogue.extraKinds.${entry.kind}`), unit: t(`admin.catalogue.pricingUnits.${entry.pricingUnit}`), audience: t(`admin.catalogue.audiences.${entry.availableTo}`) })}
        {offer?.mandatory ? ` ${t('admin.catalogue.packages.mandatoryTag')}` : ''}
        {entry.archived ? ` ${t('admin.catalogue.packages.archivedTag')}` : ''}
      </p>
      {offer ? settings : null}
    </li>
  );
}

/** A package's extras: the race's catalogue with a checkbox per entry (task 16.1b). */
export function PackageExtrasSection({ packageId, raceId, offered, pools, onChanged, title, priceFor, children }: {
  packageId: string;
  raceId: string;
  offered: OfferedExtra[];
  pools: readonly StockOption[];
  onChanged: () => void;
  /** Task 16.3: the step's own heading on the package page. */
  title?: string;
  /** Task 16.3: the price of an offered extra, typed next to it (into the draft price version). */
  priceFor?: (offer: OfferedExtra) => React.ReactNode;
  /** Task 19.6: the in-place "New extra" row, shown under the list. */
  children?: React.ReactNode;
}) {
  const { data: entries, error, reload } = useLoad<CatalogueEntry[]>(`/admin/catalogue/races/${raceId}/extras`);
  const [busy, setBusy] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  // Unticking deletes the offer with its settings (mandatory, most per booking, stock, schedule): asked first.
  const [unticking, setUnticking] = useState<{ entry: CatalogueEntry; offer: OfferedExtra } | null>(null);
  const base = `/admin/catalogue/packages/${packageId}/extras`;

  // The list may have been changed in the race's tab: look again when this tab comes back into view.
  useEffect(() => {
    const again = () => void reload();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [reload]);
  // Task 19.6: an extra made in place (or offered elsewhere) changes what the package offers: read the catalogue again.
  const offeredKey = offered.map((o) => o.raceExtraId).sort().join(',');
  const seenKey = useRef(offeredKey);
  useEffect(() => {
    if (seenKey.current === offeredKey) return;
    seenKey.current = offeredKey;
    void reload();
  }, [offeredKey, reload]);

  const after = (entry: CatalogueEntry, r: { status: number; body: Record<string, unknown> }) => {
    setBusy(null);
    const ok = r.status >= 200 && r.status < 300;
    setMessages((m) => ({ ...m, [entry.id]: ok ? '' : catalogueError(r) }));
    onChanged();
    void reload();
  };
  const offerIt = async (entry: CatalogueEntry) => {
    setBusy(entry.id);
    after(entry, await api(base, { method: 'POST', body: { raceExtraId: entry.id } }));
  };
  const withdraw = async (entry: CatalogueEntry, offer: OfferedExtra) => {
    setBusy(entry.id);
    after(entry, await api(`${base}/${offer.id}`, { method: 'DELETE' }));
  };

  const shown = visibleEntries(entries ?? [], offered);
  const raceLink = `/admin/races/${raceId}#race-extras-title`;
  return (
    <Section id="package-extras" title={title ?? t('admin.catalogue.packages.extrasTitle')}>
      <p>{t('admin.catalogue.packages.extrasHelp')}</p>
      {error ? <p role="alert">{error}</p> : null}
      {entries === null ? (error ? null : <p role="status">{t('admin.common.loading')}</p>) : shown.length === 0 ? (
        <p>{t('admin.catalogue.packages.noCatalogueExtras')}</p>
      ) : (
        <ul className="plain-list">
          {shown.map((entry) => {
            const offer = offerOf(offered, entry.id);
            const cid = `offer-${entry.id}`;
            return (
              <OfferRow
                key={entry.id}
                entry={entry}
                offer={offer}
                checkbox={
                  <div className="field field--check">
                    <label htmlFor={cid}>
                      <input id={cid} type="checkbox" checked={offer !== undefined} disabled={busy === entry.id || (!offer && entry.archived)} onChange={() => (offer ? setUnticking({ entry, offer }) : void offerIt(entry))} /> {t('admin.catalogue.packages.offerIn', { name: enAU(entry.name) })}
                    </label>
                    <Status message={messages[entry.id] || null} />
                  </div>
                }
                settings={
                  offer ? (
                    <>
                    {priceFor ? priceFor(offer) : null}
                    <details>
                      <summary>{t('admin.catalogue.packages.offerSettings', { name: enAU(entry.name) })}</summary>
                      <EntityForm
                        key={`${offer.id}-${pools.length}`}
                        id={`offer-settings-${offer.id}`}
                        fields={offerFields(entry.kind, pools)}
                        initial={offerValues(offer)}
                        submit={t('admin.catalogue.common.save')}
                        onSubmit={async (v) => {
                          const out = await outcome(() => api(`${base}/${offer.id}`, { method: 'PATCH', body: offerBody(v, entry.kind, offer.version) }), t('admin.catalogue.common.saved'));
                          if (out.ok) onChanged();
                          return out;
                        }}
                      />
                    </details>
                    </>
                  ) : null
                }
              />
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={unticking !== null}
        danger
        busy={busy !== null}
        title={unticking ? t('admin.catalogue.packages.withdrawOffer.title', { name: enAU(unticking.entry.name) }) : ''}
        confirmLabel={t('admin.catalogue.packages.withdrawOffer.confirm')}
        onCancel={() => setUnticking(null)}
        onConfirm={() => {
          const target = unticking;
          setUnticking(null);
          if (target) void withdraw(target.entry, target.offer);
        }}
      >
        <p>{t('admin.catalogue.packages.withdrawOffer.body')}</p>
      </ConfirmDialog>
      {children}
      <p>
        <a href={raceLink} target="_blank" rel="noopener noreferrer">{t('admin.catalogue.packages.createInCatalogue')}</a>{' '}
        <button type="button" className="link-button" onClick={() => void reload()}>{t('admin.catalogue.packages.refreshCatalogue')}</button>
      </p>
    </Section>
  );
}
