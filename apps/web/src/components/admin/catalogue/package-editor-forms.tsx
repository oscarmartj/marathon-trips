'use client';

import { useState } from 'react';
import { EXTRA_KINDS } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import {
  addExtraWithPrice, addHotelInCity, draftLabelFor, newExtraProblem, newHotelProblem,
  type AddExtraOutcome, type AddHotelOutcome, type ExtraDraft, type ExtraProgress, type HotelDraft, type HotelProgress,
} from '@/lib/package-editor-panel';
import type { SaveOutcome } from '@/lib/package-setup';
import { Status } from '../../auth/field';
import { catalogueError, type CustomFieldContext } from './kit';
import type { PackagePrices } from './package-setup';
import { StockChoice } from './pool-form';
import { CREATE_POOL, normaliseLabel } from './stock-pools';

const E = 'admin.catalogue.packages.editor';

/** The words for a price save that did not go through (the same ones the price forms use). */
export function saveFailure(save: SaveOutcome | undefined): string {
  if (!save || save.ok) return t('admin.pricing.errors.network');
  if (save.reason === 'cells') return t('admin.pricing.editor.fixErrors', { count: save.errors.length });
  if (save.reason === 'conflict' || save.reason === 'stale') return t('admin.catalogue.packages.setup.prices.conflict');
  if (save.reason === 'draft_gone') return t('admin.catalogue.packages.setup.prices.draftGone');
  if (save.reason === 'forbidden') return t('admin.catalogue.packages.setup.prices.forbidden');
  return save.result ? catalogueError(save.result) : t('admin.pricing.errors.network');
}

/**
 * "Places available" for a new room or entry (task 19.6). By default each distance and each room type of a hotel has its
 * own stock: when it exists it is used (and said), otherwise it is created with the number typed here. Shared stock, the
 * 16.2 choice, stays under "Use other stock (advanced)".
 */
export function PlacesField({ ctx, fieldKey, stockLabel, pools, createLabel, capacityKey = 'newPoolCapacity' }: {
  ctx: CustomFieldContext;
  fieldKey: string;
  stockLabel: string;
  pools: ReadonlyArray<{ id: string; label: string; capacity?: number }>;
  createLabel: string;
  capacityKey?: string;
}) {
  const own = pools.find((p) => normaliseLabel(p.label) === normaliseLabel(createLabel));
  const raw = String(ctx.values[fieldKey] ?? '');
  const choice = raw === CREATE_POOL && own ? own.id : raw;
  const chosen = pools.find((p) => p.id === choice);
  const placesId = `${ctx.id}-places`;
  return (
    <>
      {choice === CREATE_POOL ? (
        <div className="field">
          <label htmlFor={placesId}>
            {t(`${E}.places`)}
            <span aria-hidden="true"> *</span>
          </label>
          <input id={placesId} type="number" inputMode="numeric" required min={0} max={100000} aria-describedby={`${placesId}-hint`} value={String(ctx.values[capacityKey] ?? '')} onChange={(e) => ctx.update({ [capacityKey]: e.target.value })} />
          <p id={`${placesId}-hint`} className="field__hint">{t(`${E}.placesHint`, { label: createLabel })}</p>
        </div>
      ) : chosen ? (
        <p className="field__hint">{chosen.capacity !== undefined ? t(`${E}.usesPlaces`, { label: chosen.label, count: chosen.capacity }) : t(`${E}.usesStock`, { label: chosen.label })}</p>
      ) : null}
      <details className="field">
        <summary>{t(`${E}.otherStock`)}</summary>
        <StockChoice ctx={ctx} fieldKey={fieldKey} label={stockLabel} pools={pools} createLabel={createLabel} capacityKey={capacityKey} capacity={false} />
      </details>
    </>
  );
}

/** How many people a room sleeps, folded under its default (set from the room type, still editable). */
export function OccupancyField({ ctx }: { ctx: CustomFieldContext }) {
  const min = String(ctx.values.minOccupancy ?? '');
  const max = String(ctx.values.maxOccupancy ?? '');
  const field = (key: 'minOccupancy' | 'maxOccupancy') => {
    const id = `${ctx.id}-${key}`;
    return (
      <div className="field">
        <label htmlFor={id}>{t(`admin.catalogue.packages.${key}`)}<span aria-hidden="true"> *</span></label>
        <input id={id} type="number" inputMode="numeric" required min={1} max={4} value={String(ctx.values[key] ?? '')} onChange={(e) => ctx.update({ [key]: e.target.value })} />
      </div>
    );
  };
  return (
    <details className="field">
      <summary>{t(`${E}.occupancySummary`, { min, max })}</summary>
      {field('minOccupancy')}
      {field('maxOccupancy')}
    </details>
  );
}

type Failure = { text: string; retry: boolean };

/** The sentence for a failed "New extra", by the step that failed. */
export function extraFailure(out: Extract<AddExtraOutcome, { ok: false }>, name: string): Failure {
  if (out.already) return { text: t(`${E}.newExtra.already`, { name }), retry: false };
  if (out.step === 'price') return { text: t(`${E}.newExtra.failPrice`, { name, error: saveFailure(out.save) }), retry: true };
  const error = out.result ? catalogueError(out.result) : t('admin.pricing.errors.network');
  if (out.step === 'offer') return { text: t(`${E}.newExtra.failOffer`, { name, error }), retry: true };
  return { text: t(`${E}.newExtra.failCreate`, { error }), retry: false };
}

/**
 * "New extra" inside the extras step (B-flows friction 4): name, kind and price in one row. It creates the extra in the
 * race, offers it here and saves its price into the draft (`addExtraWithPrice`). When a later step fails the message says
 * what was made and "Try again" carries on from that step, so no second extra is made.
 */
export function NewExtraRow({ raceId, packageId, currency, prices, onChanged }: { raceId: string; packageId: string; currency: string; prices: PackagePrices; onChanged: () => void }) {
  const [v, setV] = useState<ExtraDraft>({ name: '', kind: 'excursion', price: '' });
  const [progress, setProgress] = useState<ExtraProgress>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canPrice = prices.access === 'ok' && prices.canEdit;
  const set = (patch: Partial<ExtraDraft>) => {
    setV((prev) => ({ ...prev, ...patch }));
    // Another name or kind is another extra: what an earlier attempt made is not reused for it.
    if (patch.name !== undefined || patch.kind !== undefined) setProgress({});
    setDone(null);
  };

  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    setDone(null);
    const problem = newExtraProblem(v, canPrice);
    if (problem) {
      setFailure({ text: t(`${E}.newExtra.${problem}`), retry: false });
      return;
    }
    setFailure(null);
    setBusy(true);
    let out: AddExtraOutcome;
    try {
      out = await addExtraWithPrice(api, { raceId, packageId, extra: v, canPrice, progress, droppedShown: prices.dropped, draftLabel: draftLabelFor(new Date()) });
    } catch {
      setBusy(false);
      setFailure({ text: t('admin.pricing.errors.network'), retry: Object.keys(progress).length > 0 });
      return;
    }
    setBusy(false);
    setProgress(out.progress);
    onChanged();
    if (out.ok) {
      setDone(t(out.priced ? `${E}.newExtra.added` : `${E}.newExtra.addedNoPrice`, { name: v.name.trim() }));
      setV({ name: '', kind: v.kind, price: '' });
      setProgress({});
    } else setFailure(extraFailure(out, v.name.trim()));
  }

  const id = 'new-extra';
  return (
    <form className="form stack form--wide" aria-labelledby={`${id}-title`} onSubmit={(e) => void run(e)}>
      <h3 id={`${id}-title`}>{t(`${E}.newExtra.title`)}</h3>
      <div className="inline-row">
        <div className="field">
          <label htmlFor={`${id}-name`}>{t(`${E}.newExtra.name`)}</label>
          <input id={`${id}-name`} type="text" maxLength={150} value={v.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-kind`}>{t(`${E}.newExtra.kind`)}</label>
          <select id={`${id}-kind`} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>
            {EXTRA_KINDS.map((k) => <option key={k} value={k}>{t(`admin.catalogue.extraKinds.${k}`)}</option>)}
          </select>
        </div>
        {canPrice ? (
          <div className="field">
            <label htmlFor={`${id}-price`}>{t(`${E}.newExtra.price`, { currency })}</label>
            <input id={`${id}-price`} type="text" inputMode="decimal" autoComplete="off" size={8} value={v.price} onChange={(e) => { setV((prev) => ({ ...prev, price: e.target.value })); setDone(null); }} />
          </div>
        ) : null}
        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t(`${E}.newExtra.add`)}</button>
        </div>
      </div>
      <p className="field__hint">{t(`${E}.newExtra.hint`)}</p>
      {failure ? (
        <div className="stack">
          <Status message={failure.text} />
          {failure.retry ? <div className="actions"><button type="button" className="btn btn--plain" disabled={busy} onClick={() => void run()}>{t(`${E}.retry`)}</button></div> : null}
        </div>
      ) : null}
      {done ? <Status message={done} tone="info" /> : null}
    </form>
  );
}

/**
 * "New hotel in {city}" inside the hotels step (B-flows friction 5): city and country come from the race. It creates the
 * hotel and adds it to this package (`addHotelInCity`); a failed second step is said, and "Try again" adds the same hotel.
 */
export function NewHotelForm({ packageId, race, hotels, onChanged }: {
  packageId: string;
  race: { city: string; countryCode: string };
  hotels: ReadonlyArray<{ id: string; name: string; city: string; countryCode?: string }>;
  onChanged: () => void;
}) {
  const [v, setV] = useState<{ name: string; address: string; stars: string }>({ name: '', address: '', stars: '' });
  const [progress, setProgress] = useState<HotelProgress>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof v>) => {
    setV((prev) => ({ ...prev, ...patch }));
    if (patch.name !== undefined) setProgress({});
    setDone(null);
  };
  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    setDone(null);
    const draft: HotelDraft = { name: v.name, address: v.address, starRating: v.stars === '' ? null : Number(v.stars) };
    const problem = newHotelProblem(draft);
    if (problem) {
      setFailure({ text: t(`${E}.newHotel.${problem}`), retry: false });
      return;
    }
    setFailure(null);
    setBusy(true);
    let out: AddHotelOutcome;
    try {
      out = await addHotelInCity(api, { packageId, hotel: draft, race, hotels, progress });
    } catch {
      setBusy(false);
      setFailure({ text: t('admin.pricing.errors.network'), retry: Object.keys(progress).length > 0 });
      return;
    }
    setBusy(false);
    setProgress(out.progress);
    onChanged();
    const name = v.name.trim();
    if (out.ok) {
      setDone(t(`${E}.newHotel.added`, { name }));
      setV({ name: '', address: '', stars: '' });
      setProgress({});
      return;
    }
    const error = out.result ? catalogueError(out.result) : t('admin.pricing.errors.network');
    setFailure(out.step === 'link' ? { text: t(`${E}.newHotel.failLink`, { name, error }), retry: true } : { text: t(`${E}.newHotel.failCreate`, { error }), retry: false });
  }
  const id = 'new-hotel-here';
  return (
    <form className="form stack form--wide" aria-labelledby={`${id}-title`} onSubmit={(e) => void run(e)}>
      <h3 id={`${id}-title`}>{t(`${E}.newHotel.title`, { city: race.city })}</h3>
      <div className="inline-row">
        <div className="field">
          <label htmlFor={`${id}-name`}>{t(`${E}.newHotel.name`)}</label>
          <input id={`${id}-name`} type="text" maxLength={150} value={v.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-address`}>{t(`${E}.newHotel.address`)}</label>
          <input id={`${id}-address`} type="text" maxLength={300} value={v.address} onChange={(e) => set({ address: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-stars`}>{t('admin.catalogue.hotels.fields.starRating')} <span className="field__optional">{t('admin.kit.optional')}</span></label>
          <select id={`${id}-stars`} value={v.stars} onChange={(e) => set({ stars: e.target.value })}>
            <option value="">{t('admin.catalogue.common.notSet')}</option>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={String(n)}>{t('admin.catalogue.hotels.stars', { count: n })}</option>)}
          </select>
        </div>
        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t(`${E}.newHotel.add`)}</button>
        </div>
      </div>
      <p className="field__hint">{t(`${E}.newHotel.hint`, { city: race.city, country: race.countryCode })}</p>
      {failure ? (
        <div className="stack">
          <Status message={failure.text} />
          {failure.retry ? <div className="actions"><button type="button" className="btn btn--plain" disabled={busy} onClick={() => void run()}>{t(`${E}.retry`)}</button></div> : null}
        </div>
      ) : null}
      {done ? <Status message={done} tone="info" /> : null}
    </form>
  );
}
