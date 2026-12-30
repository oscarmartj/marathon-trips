'use client';

import { useState } from 'react';
import { EXTRA_KINDS } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import {
  addExtraWithPrice, addHotelInCity, draftLabelFor, newExtraProblem, newHotelProblem,
  type AddExtraOutcome, type AddHotelOutcome, type ExistingExtra, type ExistingHotel, type ExtraDraft, type ExtraProgress, type HotelDraft, type HotelProgress,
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
export function OccupancyField({ ctx, open }: { ctx: CustomFieldContext; /** Opened by the caller, for example to show an error in it (task 19.9). */ open?: boolean }) {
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
    <details className="field" open={open || undefined}>
      <summary>{t(`${E}.occupancySummary`, { min, max })}</summary>
      {field('minOccupancy')}
      {field('maxOccupancy')}
    </details>
  );
}

type Failure = { text: string; retry: boolean };

/** The sentence for a failed "New extra", by the step that failed (an existing extra of that name is shown apart). */
export function extraFailure(out: Extract<AddExtraOutcome, { ok: false }>, name: string): Failure {
  if (out.gone) return { text: t(`${E}.newExtra.gone`, { name }), retry: false };
  if (out.step === 'price') return { text: t(`${E}.newExtra.failPrice`, { name, error: saveFailure(out.save) }), retry: true };
  const error = out.result ? catalogueError(out.result) : t('admin.pricing.errors.network');
  if (out.step === 'offer') return { text: t(out.progress.source === 'existing' ? `${E}.newExtra.failOfferExisting` : `${E}.newExtra.failOffer`, { name, error }), retry: true };
  return { text: t(`${E}.newExtra.failCreate`, { error }), retry: false };
}

/** "Transfer, charged per booking, for runners only": how an existing extra is sold, in the catalogue's words. */
export function extraTerms(x: Pick<ExistingExtra, 'kind' | 'pricingUnit' | 'availableTo'>): string {
  return t(`${E}.newExtra.terms`, { kind: t(`admin.catalogue.extraKinds.${x.kind}`), unit: t(`admin.catalogue.pricingUnits.${x.pricingUnit}`), audience: t(`${E}.newExtra.audience.${x.availableTo}`) });
}

/**
 * What the row shows when the race already has an extra with the name typed (review 19.6, round 1): what it is and on
 * what terms it is sold, and either that this package already offers it, or a price box labelled for its own terms and a
 * button to add that existing extra. Nothing is adopted until the person presses it.
 */
export function ExistingExtraChoice({ existing, currency, price, onPrice, canPrice, busy, onAdd }: {
  existing: ExistingExtra;
  currency: string;
  price: string;
  onPrice: (v: string) => void;
  canPrice: boolean;
  busy: boolean;
  onAdd: () => void;
}) {
  const id = 'new-extra-existing';
  return (
    <div className="notice stack" role="status">
      <p>{t(`${E}.newExtra.exists`, { name: existing.name, terms: extraTerms(existing) })}</p>
      {existing.offeredHere ? (
        <p>{t(`${E}.newExtra.already`, { name: existing.name })}</p>
      ) : (
        <>
          {canPrice ? (
            <div className="field">
              <label htmlFor={`${id}-price`}>{t(existing.pricingUnit === 'per_booking' ? `${E}.newExtra.priceBooking` : `${E}.newExtra.price`, { currency })}</label>
              <input id={`${id}-price`} type="text" inputMode="decimal" autoComplete="off" size={8} value={price} onChange={(e) => onPrice(e.target.value)} />
            </div>
          ) : null}
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={onAdd}>{t(`${E}.newExtra.addExisting`, { name: existing.name })}</button>
          </div>
          <p>{t(`${E}.newExtra.orRename`)}</p>
        </>
      )}
    </div>
  );
}

/**
 * "New extra" inside the extras step (B-flows friction 4): name, kind and price in one row. It creates the extra in the
 * race (per person, for everyone), offers it here and saves its price into the draft (`addExtraWithPrice`). An extra of
 * that name that already exists is shown, never taken silently. When a later step fails the message says what was made
 * and "Try again" carries on from that step, so no second extra is made.
 */
export function NewExtraRow({ raceId, packageId, currency, prices, onChanged }: { raceId: string; packageId: string; currency: string; prices: PackagePrices; onChanged: () => void }) {
  const [v, setV] = useState<ExtraDraft>({ name: '', kind: 'excursion', price: '' });
  const [progress, setProgress] = useState<ExtraProgress>({});
  const [existing, setExisting] = useState<ExistingExtra | null>(null);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canPrice = prices.access === 'ok' && prices.canEdit;
  const set = (patch: Partial<ExtraDraft>) => {
    setV((prev) => ({ ...prev, ...patch }));
    // Another name or kind is another extra: nothing an earlier attempt made or chose is reused for it.
    if (patch.name !== undefined || patch.kind !== undefined) {
      setProgress({});
      setExisting(null);
      setChosen(undefined);
    }
    setDone(null);
  };

  async function run(useExisting?: string) {
    setDone(null);
    const problem = newExtraProblem(v, canPrice);
    if (problem) {
      setFailure({ text: t(`${E}.newExtra.${problem}`), retry: false });
      return;
    }
    setFailure(null);
    setBusy(true);
    const pick = useExisting ?? chosen;
    let out: AddExtraOutcome;
    try {
      out = await addExtraWithPrice(api, { raceId, packageId, extra: v, canPrice, progress, droppedShown: prices.dropped, draftLabel: draftLabelFor(new Date()), useExisting: pick });
    } catch {
      setBusy(false);
      setFailure({ text: t('admin.pricing.errors.network'), retry: Object.keys(progress).length > 0 });
      return;
    }
    setBusy(false);
    setProgress(out.progress);
    if (pick) setChosen(pick);
    const name = v.name.trim();
    if (!out.ok && out.existing && !out.progress.raceExtraId) {
      setExisting(out.existing);
      return;
    }
    setExisting(null);
    onChanged();
    if (out.ok) {
      const key = out.source === 'existing' ? (out.priced ? 'addedExisting' : 'addedExistingNoPrice') : out.priced ? 'added' : 'addedNoPrice';
      setDone(t(`${E}.newExtra.${key}`, { name }));
      setV({ name: '', kind: v.kind, price: '' });
      setProgress({});
      setChosen(undefined);
    } else setFailure(extraFailure(out, name));
  }

  const id = 'new-extra';
  return (
    <form method="post" className="form stack form--wide" aria-labelledby={`${id}-title`} onSubmit={(e) => { e.preventDefault(); void run(); }}>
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
        {/* Review 19.6: while an existing extra of that name is shown, its own price box (labelled for its terms) is the only one. */}
        {canPrice && !existing ? (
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
      {existing ? (
        <ExistingExtraChoice
          existing={existing} currency={currency} price={v.price} canPrice={canPrice} busy={busy}
          onPrice={(price) => setV((prev) => ({ ...prev, price }))} onAdd={() => void run(existing.id)}
        />
      ) : null}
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
 * hotel and adds it to this package (`addHotelInCity`). A hotel of that name already in the city is shown with a button to
 * add it as it is (its address and stars are not changed), never taken silently or called new; a failed second step is
 * said, and "Try again" adds the same hotel.
 */
export function NewHotelForm({ packageId, race, hotels, onChanged }: {
  packageId: string;
  race: { city: string; countryCode: string };
  hotels: ReadonlyArray<{ id: string; name: string; city: string; countryCode?: string; address?: string }>;
  onChanged: () => void;
}) {
  const [v, setV] = useState<{ name: string; address: string; stars: string }>({ name: '', address: '', stars: '' });
  const [progress, setProgress] = useState<HotelProgress>({});
  const [existing, setExisting] = useState<ExistingHotel | null>(null);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof v>) => {
    setV((prev) => ({ ...prev, ...patch }));
    if (patch.name !== undefined) {
      setProgress({});
      setExisting(null);
      setChosen(undefined);
    }
    setDone(null);
  };
  async function run(useExisting?: string) {
    setDone(null);
    const draft: HotelDraft = { name: v.name, address: v.address, starRating: v.stars === '' ? null : Number(v.stars) };
    const pick = useExisting ?? chosen;
    const problem = newHotelProblem(draft);
    // Adding an existing hotel needs no address: its own is kept.
    if (problem && !(pick && problem === 'addressNeeded')) {
      setFailure({ text: t(`${E}.newHotel.${problem}`), retry: false });
      return;
    }
    setFailure(null);
    setBusy(true);
    let out: AddHotelOutcome;
    try {
      out = await addHotelInCity(api, { packageId, hotel: draft, race, hotels, progress, useExisting: pick });
    } catch {
      setBusy(false);
      setFailure({ text: t('admin.pricing.errors.network'), retry: Object.keys(progress).length > 0 });
      return;
    }
    setBusy(false);
    setProgress(out.progress);
    if (pick) setChosen(pick);
    const name = v.name.trim();
    if (!out.ok && out.existing) {
      setExisting(out.existing);
      return;
    }
    setExisting(null);
    onChanged();
    if (out.ok) {
      setDone(t(out.source === 'existing' ? `${E}.newHotel.addedExisting` : `${E}.newHotel.added`, { name }));
      setV({ name: '', address: '', stars: '' });
      setProgress({});
      setChosen(undefined);
      return;
    }
    const error = out.result ? catalogueError(out.result) : t('admin.pricing.errors.network');
    if (out.step === 'link') setFailure({ text: t(out.progress.source === 'existing' ? `${E}.newHotel.failLinkExisting` : `${E}.newHotel.failLink`, { name, error }), retry: true });
    else setFailure({ text: t(`${E}.newHotel.failCreate`, { error }), retry: false });
  }
  const id = 'new-hotel-here';
  return (
    <form method="post" className="form stack form--wide" aria-labelledby={`${id}-title`} onSubmit={(e) => { e.preventDefault(); void run(); }}>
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
      {existing ? (
        <div className="notice stack" role="status">
          <p>{existing.address ? t(`${E}.newHotel.existsAt`, { name: existing.name, city: existing.city, address: existing.address }) : t(`${E}.newHotel.exists`, { name: existing.name, city: existing.city })}</p>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void run(existing.id)}>{t(`${E}.newHotel.addExisting`, { name: existing.name })}</button>
          </div>
          <p>{t(`${E}.newHotel.orRename`)}</p>
        </div>
      ) : null}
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
