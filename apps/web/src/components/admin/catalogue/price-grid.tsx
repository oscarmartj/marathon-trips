'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import {
  SUPPORTER_CELL, cellLabels, gridPending, scheduledAhead, missingPrices, nameOf, priceCellId, shownNotSaved, startCells, suggestedCells, suggestionAllowed, type NamedPrice, type PricedPackage,
} from '@/lib/package-editor-panel';
import { cellEdited, initPriceForm, priceFormSaved, reconcilePriceForm, typeInto, type PriceForm } from '@/lib/package-setup';
import { cellsDiffer, extraCell, formatMinor, parseMoney, participationCell, roomCell, type CellFailure, type Cells, type MissingJson } from '@/lib/pricing-panel';
import { Status } from '../../auth/field';
import type { PackagePrices } from './package-setup';

/** The package as the grid reads it: what can be priced, and which kinds of traveller the package takes. */
export interface GridPackage extends PricedPackage {
  currency: string;
  maxExtraNightsBefore: number;
  maxExtraNightsAfter: number;
  participationOptions: ReadonlyArray<{ type: string; enabled: boolean }>;
  extras: ReadonlyArray<{ id: string; name: unknown; pricingUnit?: string }>;
}

type Row =
  | { kind: 'room'; key: string; label: string; cells: Array<{ n: number; cell: string | null }> }
  | { kind: 'one'; key: string; label: string; cell: string; unit: 'person' | 'booking' | 'night' | 'runner' };
export interface GridGroup {
  key: 'rooms' | 'nights' | 'travellers' | 'extras';
  rows: Row[];
}

/** The rows of the grid, in groups: rooms by number of people, their extra nights, travellers, extras. */
export function gridGroups(pkg: GridPackage): { groups: GridGroup[]; columns: number; cells: string[] } {
  const kinds = new Set(pkg.participationOptions.filter((o) => o.enabled).map((o) => o.type));
  const nights = pkg.maxExtraNightsBefore + pkg.maxExtraNightsAfter > 0;
  const rooms = pkg.hotels.flatMap((h) => h.rooms.map((r) => ({ h, r })));
  const columns = Math.max(1, ...rooms.map(({ r }) => r.maxOccupancy));
  const roomRow = (field: 'price' | 'night') => ({ h, r }: (typeof rooms)[number]): Row => ({
    kind: 'room', key: `${field}-${r.id}`,
    label: field === 'price' ? t('admin.catalogue.packages.editor.grid.roomRow', { hotel: h.hotel.name, room: enAU(r.name) }) : t('admin.catalogue.packages.editor.grid.nightRow', { hotel: h.hotel.name, room: enAU(r.name) }),
    cells: Array.from({ length: columns }, (_v, i) => ({ n: i + 1, cell: i + 1 >= r.minOccupancy && i + 1 <= r.maxOccupancy ? roomCell(r.id, i + 1, field) : null })),
  });
  const travellers: Row[] = [
    ...(kinds.has('runner_with_entry') ? pkg.entryOptions.map((e): Row => ({ kind: 'one', key: `entry-${e.raceDistance.id}`, label: t('admin.catalogue.packages.editor.cells.entry', { distance: enAU(e.raceDistance.name) }), cell: participationCell('runner_with_entry', e.raceDistance.id), unit: 'runner' })) : []),
    ...(['runner_own_entry', 'supporter'] as const).filter((k) => kinds.has(k)).map((k): Row => ({ kind: 'one', key: k, label: t(`admin.catalogue.participation.${k}`), cell: participationCell(k, null), unit: 'person' })),
  ];
  // The same entry option twice (two lines for one distance) is one price.
  const seen = new Set<string>();
  const uniqueTravellers = travellers.filter((r) => (r.kind === 'one' && !seen.has(r.cell) ? (seen.add(r.cell), true) : false));
  const extras = pkg.extras.map((x): Row => ({ kind: 'one', key: `extra-${x.id}`, label: enAU(x.name), cell: extraCell(x.id), unit: x.pricingUnit === 'per_booking' ? 'booking' : 'person' }));
  const groups: GridGroup[] = [
    { key: 'rooms' as const, rows: rooms.map(roomRow('price')) },
    { key: 'nights' as const, rows: nights ? rooms.map(roomRow('night')) : [] },
    { key: 'travellers' as const, rows: uniqueTravellers },
    { key: 'extras' as const, rows: extras },
  ].filter((g) => g.rows.length > 0);
  const cells = groups.flatMap((g) => g.rows.flatMap((r) => (r.kind === 'room' ? r.cells.flatMap((c) => (c.cell ? [c.cell] : [])) : [r.cell])));
  return { groups, columns, cells };
}

const NO_ERRORS: ReadonlyMap<string, CellFailure> = new Map();
const NO_MESSAGE = null as { text: string; tone: 'error' | 'info' } | null;
function savedCells(cells: readonly string[], saved: Cells): Cells {
  return Object.fromEntries(cells.map((c) => [c, saved[c] ?? '']));
}

export { priceCellId };

/** Moves focus to a cell's input, scrolled to the middle of the screen. False when the page has no input for it. */
export function focusPriceCell(cell: string): boolean {
  const el = document.getElementById(priceCellId(cell));
  if (!(el instanceof HTMLInputElement)) return false;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  return true;
}

/** What the API says the prices the grid starts from still lack: the fresh draft's report, or else the version in force's. */
export function missingReport(prices: Pick<PackagePrices, 'choice' | 'draft' | 'current'>): readonly MissingJson[] | null {
  if (prices.choice.kind === 'draft') return prices.draft?.missing ?? null;
  return prices.current?.missing ?? null;
}

const moneyText = (text: string | undefined): string => {
  const r = parseMoney(text ?? '');
  return r.ok ? formatMinor(r.minor) : '';
};

/**
 * The state of the one price grid of a package page (task 19.6), shared by the grid and the sticky bar. It is the 16.3
 * form state (`PriceForm`) for every cell at once: a reload never moves the base under typed text (`reconcilePriceForm`),
 * and a save sends only the typed cells, compared with the prices the person saw (`saveItemPrices`, `stale` on any change
 * elsewhere: nothing is written and the cell is marked "changed elsewhere").
 */
export function usePriceGrid(prices: PackagePrices, pkg: GridPackage | null) {
  const shape = useMemo(() => (pkg ? gridGroups(pkg) : { groups: [], columns: 1, cells: [] as string[] }), [pkg]);
  const { cells } = shape;
  const labels = useMemo(function labelsOf() { return pkg ? cellLabels(pkg) : {}; }, [pkg]);
  const savedHere = useMemo(function savedOf() { return savedCells(cells, prices.saved); }, [cells, prices.saved]);
  // Task 19.fix-9: the supporter's free price shows in an empty cell only when the page read the prices it starts from,
  // and it is sent with every save of the grid, exactly as shown (no separate "Keep").
  const allowed = suggestionAllowed({
    canEdit: prices.canEdit, choice: prices.choice.kind, draftRead: prices.draft !== null, currentId: prices.list?.currentId ?? null, currentRead: prices.current !== null, lastId: prices.list?.lastId ?? null,
  });
  // Review 19.fix-9 (code, rounds 1 and 2): only at the first entry of prices (judged on everything the grid starts from)
  // and never when customers see a supporter price now. Nothing is remembered: the rule reads the API's prices only.
  const inForce = prices.inForce;
  const suggested = useMemo(function suggestedOf() { return suggestedCells(cells, prices.saved, allowed, inForce); }, [cells, prices.saved, allowed, inForce]);
  const start = useMemo(function startOf() { return startCells(cells, savedHere, suggested); }, [cells, savedHere, suggested]);
  const [form, setForm] = useState(function first(): PriceForm { return initPriceForm(savedHere, start); });
  const [errors, setErrors] = useState(NO_ERRORS);
  const [message, setMessage] = useState(NO_MESSAGE);
  useEffect(() => {
    setForm((prev) => reconcilePriceForm(prev, cells, savedHere, start));
  }, [savedHere, start, cells]);
  const pending = useMemo(function pendingOf() { return gridPending(form, suggested); }, [form, suggested]);
  const dirty = Object.keys(pending.changes).length > 0;
  const typed = cells.filter((c) => cellEdited(form, c)).length;
  const shown = useMemo(function shownOf(): NamedPrice[] {
    return shownNotSaved(form, suggested).map((cell) => ({ cell, label: labels[cell] ?? t('admin.catalogue.packages.editor.bar.gone') }));
  }, [form, suggested, labels]);
  const report = missingReport(prices);
  const missing = useMemo(function missingOf(): NamedPrice[] | null {
    return report ? missingPrices(report, labels, cells).map((m) => ({ ...m, pending: (pending.changes[m.cell] ?? '').trim() !== '' })) : null;
  }, [report, labels, cells, pending]);
  const { markDirty } = prices;
  useEffect(() => markDirty('price-grid', dirty), [dirty, markDirty]);
  useEffect(() => () => markDirty('price-grid', false), [markDirty]);

  /** Saves what the grid shows and is not saved (typed, or the suggestion) into the draft. True when nothing was left to save or it was saved. */
  const save = useCallback(async function saveGrid() {
    setMessage(null);
    const { changes, base } = pending;
    if (Object.keys(changes).length === 0) return true;
    const r = await prices.save(changes, base);
    setErrors(new Map((r.errors ?? []).map((x) => [x.cell, x.reason])));
    setMessage({ text: r.ok ? t('admin.catalogue.packages.editor.grid.saved') : r.message, tone: r.ok ? 'info' : 'error' });
    if (r.ok) setForm((prev) => priceFormSaved(prev, changes));
    return r.ok;
  }, [pending, prices]);
  const reset = useCallback(() => {
    setErrors(new Map());
    setMessage(null);
    setForm(initPriceForm(savedHere, start));
  }, [savedHere, start]);
  const type = useCallback((cell: string, text: string) => setForm((prev) => typeInto(prev, cell, text)), []);
  return { ...shape, labels, form, typed, dirty, pending: pending.changes, shown, missing, suggested, offerFree: allowed, errors, message, save, reset, type, setMessage };
}
export type PriceGridState = ReturnType<typeof usePriceGrid>;

/**
 * Step 5: one grid of prices per person (rooms by number of people, extra nights, race entries, travellers, extras), one
 * "Save prices". Publishing is the sticky bar's main action. Nothing is worked out here: the cells hold dollars typed by
 * the person or the API's saved prices, converted to cents by cutting text (`parseMoney`) when saved.
 */
export function PriceGrid({ grid, prices, currency, packageId }: { grid: PriceGridState; prices: PackagePrices; currency: string; packageId: string }) {
  const { groups, columns, form, errors, suggested } = grid;
  const G = 'admin.catalogue.packages.editor.grid';
  const { labels } = grid;
  if (prices.access === 'forbidden') return <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.noAccess')}</p>;
  if (prices.access !== 'ok') return prices.access === 'failed' ? <Status message={t('admin.pricing.errors.network')} /> : <p role="status">{t('admin.common.loading')}</p>;
  if (groups.length === 0) return <p>{t(`${G}.noRows`)}</p>;
  const draft = prices.choice.kind === 'draft' ? prices.choice.draft : null;
  const hintId = priceCellId;
  const live = prices.inForce;
  // Review 19.fix-9 (code, round 2): when the prices customers see could not be read, never say "Customers see no price now".
  const liveUnread = prices.list?.currentId != null && prices.current === null;
  // Review 19.fix-9 (code, round 3): "Customers see …" is about the prices in force now; a later scheduled list is said.
  const scheduled = prices.list ? scheduledAhead({ currentId: prices.list.currentId, lastId: prices.list.lastId }) : false;

  const input = (cell: string, unit: 'person' | 'booking' | 'night' | 'runner', what: string) => {
    const fid = hintId(cell);
    const value = form.values[cell] ?? '';
    const liveText = live ? moneyText(live[cell]) : '';
    const differsFromLive = !liveUnread && cellsDiffer({ c: value }, { c: live?.[cell] ?? '' });
    const failure = errors.get(cell);
    const changed = form.changed[cell];
    const isSuggested = suggested.has(cell) && !form.touched.has(cell);
    const described = [differsFromLive ? `${fid}-live` : '', changed ? `${fid}-changed` : '', isSuggested ? `${fid}-suggested` : '', failure ? `${fid}-error` : ''].filter(Boolean).join(' ') || undefined;
    const label = t(`${G}.input.${unit}`, { what, currency });
    if (!prices.canEdit) return <span>{moneyText(value) || t(`${G}.empty`)}<span className="visually-hidden"> {label}</span></span>;
    return (
      <div className="price-cell">
        <label className="visually-hidden" htmlFor={fid}>{label}</label>
        <input id={fid} type="text" inputMode="decimal" autoComplete="off" size={8} value={value} aria-invalid={failure ? true : undefined} aria-describedby={described} onChange={(e) => grid.type(cell, e.target.value)} />
        {differsFromLive ? <p id={`${fid}-live`} className="field__hint">{liveText ? t(`${G}.live`, { amount: liveText }) : t(`${G}.liveNone`)}</p> : null}
        {changed ? (
          <p id={`${fid}-changed`} className="form-error">
            {t('admin.catalogue.packages.setup.prices.changedElsewhere', { from: moneyText(changed.was) || t('admin.catalogue.common.notSet'), to: moneyText(changed.now) || t('admin.catalogue.common.notSet') })}
          </p>
        ) : null}
        {isSuggested ? <p id={`${fid}-suggested`} className="field__hint">{t(`${G}.supporterFree`)}</p> : null}
        {grid.offerFree && cell === SUPPORTER_CELL && !isSuggested && value.trim() === '' ? (
          // Task 19.fix-9: a real button that only fills the box; the price is saved with the next save, like one typed.
          <button type="button" className="btn btn--plain" data-testid="use-free-supporter" onClick={() => { grid.type(cell, '0.00'); focusPriceCell(cell); }}>{t(`${G}.useFree`, { amount: formatMinor('0', currency) })}</button>
        ) : null}
        {failure ? <p id={`${fid}-error`} className="form-error">{t(`admin.pricing.cellErrors.${failure}`)}</p> : null}
      </div>
    );
  };

  const changedCount = Object.keys(form.changed).length;
  return (
    <form method="post" className="form stack price-grid-form" aria-labelledby="price-grid-caption" onSubmit={(e) => { e.preventDefault(); void grid.save(); }}>
      {!prices.canEdit ? <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.readOnly')}</p> : null}
      {liveUnread ? <p className="notice" role="note">{t(`${G}.liveUnread`)}</p> : null}
      {scheduled ? <p className="notice" role="note">{t(`${G}.liveScheduled`)}</p> : null}
      {prices.dropped > 0 ? <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.dropped', { count: prices.dropped })}</p> : null}
      <div className="table-wrap">
        <table className="table price-grid">
          <caption id="price-grid-caption">{t(`${G}.caption`, { currency })}</caption>
          <thead>
            <tr>
              <th scope="col">{t(`${G}.what`)}</th>
              {Array.from({ length: columns }, (_v, i) => <th scope="col" key={i}>{i === 0 ? t(`${G}.onePerson`) : t(`${G}.people`, { count: i + 1 })}</th>)}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <tr>
                <th scope="rowgroup" colSpan={columns + 1} className="price-grid__group">{t(`${G}.groups.${g.key}`)}</th>
              </tr>
              {g.rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  {r.kind === 'room'
                    ? r.cells.map((c) => (
                        <td key={c.n}>{c.cell ? input(c.cell, g.key === 'nights' ? 'night' : 'person', labels[c.cell] ?? r.label) : <span><span aria-hidden="true">–</span><span className="visually-hidden">{t(`${G}.notOffered`)}</span></span>}</td>
                      ))
                    : <td colSpan={columns}>{input(r.cell, r.unit, r.label)}</td>}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      <p role="status" className={changedCount > 0 ? 'form-error' : undefined}>{changedCount > 0 ? t(`${G}.changedSummary`, { count: changedCount }) : ''}</p>
      {prices.canEdit ? (
        <div className="actions">
          <button className="btn btn--plain" type="submit" disabled={prices.busy || !grid.dirty}>{t(`${G}.save`)}</button>
          {grid.dirty ? <span>{t('admin.catalogue.packages.setup.prices.unsaved')}</span> : null}
        </div>
      ) : null}
      {grid.message ? <Status message={grid.message.text} tone={grid.message.tone} /> : null}
      <p className="field__hint">{prices.current ? t(`${G}.liveList`, { label: prices.current.label }) : t(`${G}.liveListNone`)}</p>
      <p className="field__hint">
        {draft ? t(`${G}.draftNamed`, { label: draft.label }) : prices.choice.kind === 'stale' ? t(`${G}.staleDraft`, { label: prices.choice.draft.label }) : t(`${G}.noDraft`)}
        {prices.draft && grid.missing && grid.missing.length === 0 ? <> {t('admin.catalogue.packages.setup.prices.draftComplete')}</> : null}
      </p>
      {grid.missing && grid.missing.length > 0 ? <MissingSummary missing={grid.missing} /> : null}
      {prices.draft ? <p><Link className="link-block" href={`/admin/packages/${packageId}/prices/${prices.draft.id}`}>{t(`${G}.preview`)}</Link></p> : null}
    </form>
  );
}

/**
 * Task 19.fix-9: which prices the API says are still missing, by name ("1 price is still missing. Still to price:
 * Supporter (not racing)"). A name whose cell holds a price waiting to be saved says so.
 */
export function MissingSummary({ missing }: { missing: readonly NamedPrice[] }) {
  const G = 'admin.catalogue.packages.editor.grid';
  return (
    <div className="stack" data-testid="price-grid-missing">
      <p>{missing.length === 1 ? t(`${G}.missingOne`) : t(`${G}.missing`, { count: missing.length })} {t(`${G}.stillToPrice`)}</p>
      <ul>
        {missing.map((m) => <li key={m.cell}>{nameOf(m)}</li>)}
      </ul>
    </div>
  );
}
