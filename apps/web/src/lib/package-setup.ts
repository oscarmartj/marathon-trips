import type { ApiResult } from './api-client';
import {
  cellsDiffer, cellsToBody, droppedRateCount, extraCell, participationCell, rateShapeOf, ratesToCells, roomCell,
  type CellFailure, type Cells, type RateShapeSource, type RatesJson, type SetRatesBody, type VersionDetail, type VersionList, type VersionRow,
} from './pricing-panel';

/**
 * Task 16.3 (plan docs/plans/16.3-package-setup-steps.md, section 5): prices typed on the package page, next to the room,
 * entry or extra they price. They go into a draft price version through the pricing API's own routes: the draft's rates
 * are read, only the cells of one item are changed, and the whole set is sent back (the PUT replaces every rate, with a
 * compare-and-set on the draft's version). Nothing here adds, multiplies or rounds an amount.
 */

/** Which draft the package page edits, and why. */
export type DraftChoice = { kind: 'draft'; draft: VersionRow } | { kind: 'stale'; draft: VersionRow } | { kind: 'none' };

/**
 * The newest draft created after every published version (plan review, point 1). An older draft was started from prices
 * that have since been replaced, so writing into it and publishing it would undo them: it is left alone and the next save
 * starts a new draft from the prices in force.
 */
export function chooseDraft(list: Pick<VersionList, 'items'>): DraftChoice {
  const lastPublished = list.items.reduce((at, v) => (v.publishedAt && Date.parse(v.publishedAt) > at ? Date.parse(v.publishedAt) : at), Number.NEGATIVE_INFINITY);
  const drafts = list.items.filter((v) => v.status === 'draft').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const fresh = drafts.find((d) => Date.parse(d.createdAt) > lastPublished);
  if (fresh) return { kind: 'draft', draft: fresh };
  return drafts[0] ? { kind: 'stale', draft: drafts[0] } : { kind: 'none' };
}

/** The saved cells with only the given ones replaced; an empty text removes that price. */
export function mergeCells(saved: Cells, changes: Cells): Cells {
  const out: Cells = { ...saved };
  for (const [cell, text] of Object.entries(changes)) {
    if (text.trim() === '') delete out[cell];
    else out[cell] = text;
  }
  return out;
}

/** True when a form's cells differ from the saved draft's ("250" and "250.00" are the same). */
export function itemDirty(saved: Cells, values: Cells): boolean {
  const keys = Object.keys(values);
  return cellsDiffer(Object.fromEntries(keys.map((k) => [k, values[k] ?? ''])), Object.fromEntries(keys.map((k) => [k, saved[k] ?? ''])));
}

/** How many of the draft's rates price something the package no longer has; saving drops them, as the full editor does. */
export const droppedOnSave = (rates: RatesJson | null, pkg: RateShapeSource): number => (rates ? droppedRateCount(rates, rateShapeOf(pkg)) : 0);

/**
 * The changes with, for every room price being removed on a package without extra nights, its extra-night cell removed
 * too. That cell is not shown there (the page has no input for it) but a saved room rate always carries one ('0.00'), and
 * a night price without a room price is refused (`price_needed`), so clearing the room price could never be saved.
 */
export function withHiddenNights(changes: Cells, offersExtraNights: boolean): Cells {
  if (offersExtraNights) return changes;
  const out: Cells = { ...changes };
  for (const [cell, text] of Object.entries(changes)) {
    const m = /^room\|(.+)\|(\d)\|price$/.exec(cell);
    if (m && text.trim() === '') {
      const night = roomCell(m[1]!, Number(m[2]), 'night');
      if (!(night in changes)) out[night] = '';
    }
  }
  return out;
}

/** The PUT body for one item's change: the draft's rates with only `changes` replaced. */
export function itemBody(draft: Pick<VersionDetail, 'rates' | 'version'>, pkg: RateShapeSource, changes: Cells) {
  const shape = rateShapeOf(pkg);
  return cellsToBody(mergeCells(ratesToCells(draft.rates), withHiddenNights(changes, shape.offersExtraNights)), shape, draft.version);
}

export interface Caller {
  <T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>>;
}

/** An API answer, as far as these functions read it. */
export interface Answer {
  status: number;
  body: { code?: string; message?: string; fields?: unknown };
}

export type SaveOutcome =
  | { ok: true; draftId: string }
  | { ok: false; reason: 'cells'; errors: Array<{ cell: string; reason: CellFailure }>; draftId: string | null }
  | { ok: false; reason: 'conflict' | 'draft_gone' | 'forbidden' | 'failed'; draftId: string | null; result?: Answer }
  /** Code review round 2: the draft or the package changed since this page read them; nothing was written. */
  | { ok: false; reason: 'stale'; draftId: string | null };

/** The cells of `values` that differ from `base` ("250" and "250.00" are the same; empty and missing are the same). */
export function editedCells(base: Cells, values: Cells): Cells {
  const out: Cells = {};
  for (const [cell, text] of Object.entries(values)) if (itemDirty({ [cell]: base[cell] ?? '' }, { [cell]: text })) out[cell] = text;
  return out;
}

/**
 * Saves the cells a person edited in one item's form. The version list is read again on every save and the draft is
 * chosen from it (`chooseDraft`), never from what this page remembers: a draft that was published (here or in another
 * tab), or that newer prices in force have made stale, is never written; the save starts a new draft instead. A draft
 * made by a POST whose PUT then failed is the newest draft after the last publish, so the next save picks it.
 *
 * Code review round 2: the PUT replaces every rate, so nothing may be written from a stale view. The draft and the
 * package are read fresh; if the draft's cells for this item are no longer the ones the form started from (`base`), or
 * saving would now drop a different number of rates than the page warned about (`droppedShown`), nothing is sent and
 * the page reloads. Only `changes` (the edited cells) replace cells of the fresh draft; every other rate is kept as read.
 */
export async function saveItemPrices(call: Caller, args: { packageId: string; changes: Cells; base: Cells; droppedShown: number; draftLabel: string }): Promise<SaveOutcome> {
  const listed = await call<VersionList>(`/admin/pricing/packages/${args.packageId}/price-versions`);
  if (listed.status === 403) return { ok: false, reason: 'forbidden', draftId: null, result: listed };
  if (listed.status !== 200) return { ok: false, reason: 'failed', draftId: null, result: listed };
  const choice = chooseDraft(listed.body);
  let draftId: string;
  if (choice.kind === 'draft') draftId = choice.draft.id;
  else {
    const created = await call<{ id: string }>(`/admin/pricing/packages/${args.packageId}/price-versions`, { method: 'POST', body: { label: args.draftLabel, copyCurrent: listed.body.currentId !== null } });
    if (created.status === 403) return { ok: false, reason: 'forbidden', draftId: null, result: created };
    if (created.status !== 201 && created.status !== 200) return { ok: false, reason: 'failed', draftId: null, result: created };
    draftId = created.body.id;
  }
  const got = await call<VersionDetail>(`/admin/pricing/price-versions/${draftId}`);
  if (got.status === 404) return { ok: false, reason: 'draft_gone', draftId: null, result: got };
  if (got.status === 403) return { ok: false, reason: 'forbidden', draftId, result: got };
  if (got.status !== 200) return { ok: false, reason: 'failed', draftId, result: got };
  if (got.body.status !== 'draft') return { ok: false, reason: 'draft_gone', draftId: null, result: got };
  const fresh = await call<RateShapeSource & Record<string, unknown>>(`/admin/catalogue/packages/${args.packageId}`);
  if (fresh.status === 403) return { ok: false, reason: 'forbidden', draftId, result: fresh };
  if (fresh.status !== 200) return { ok: false, reason: 'failed', draftId, result: fresh };
  const freshCells = ratesToCells(got.body.rates);
  if (itemDirty(Object.fromEntries(Object.keys(args.base).map((c) => [c, freshCells[c] ?? ''])), args.base)) return { ok: false, reason: 'stale', draftId };
  if (droppedOnSave(got.body.rates, fresh.body) !== args.droppedShown) return { ok: false, reason: 'stale', draftId };
  const body = itemBody(got.body, fresh.body, args.changes);
  if (!body.ok) return { ok: false, reason: 'cells', errors: body.errors, draftId };
  const put = await call(`/admin/pricing/price-versions/${draftId}/rates`, { method: 'PUT', body: body.body });
  if (put.status === 200) return { ok: true, draftId };
  const code = put.body?.code;
  if (put.status === 422 && code === 'validation_failed') {
    const rejected = rejectedCells(body.body, (put.body as Answer['body']).fields, rateShapeOf(fresh.body).offersExtraNights);
    if (rejected.length > 0) return { ok: false, reason: 'cells', errors: rejected, draftId };
  }
  if (put.status === 404 || code === 'price_version_not_draft') return { ok: false, reason: 'draft_gone', draftId: null, result: put };
  if (put.status === 409 && code === 'version_conflict') return { ok: false, reason: 'conflict', draftId, result: put };
  if (put.status === 403) return { ok: false, reason: 'forbidden', draftId, result: put };
  return { ok: false, reason: 'failed', draftId, result: put };
}

/**
 * Task 19.fix-9: the cells a 422 `validation_failed` names, from the fields of the body that was sent
 * (`participationRates.1.amountPerPersonMinor`). A night price of a package without extra nights is not drawn, so it is
 * marked on that room's price. Empty (a general error) when any field names no cell: an error is never left unshown.
 */
export function rejectedCells(sent: SetRatesBody, fields: unknown, offersExtraNights: boolean): Array<{ cell: string; reason: 'rejected' | 'rejected_night' }> {
  if (!Array.isArray(fields) || fields.length === 0) return [];
  const out: Array<{ cell: string; reason: 'rejected' | 'rejected_night' }> = [];
  for (const f of fields) {
    const m = typeof f === 'string' ? /^(roomRates|participationRates|extraRates)\.(\d+)(?:\.(\w+))?$/.exec(f) : null;
    if (!m) return [];
    const i = Number(m[2]);
    let cell: string | null = null;
    let reason: 'rejected' | 'rejected_night' = 'rejected';
    if (m[1] === 'roomRates') {
      const r = sent.roomRates[i];
      const night = m[3] === 'extraNightPerPersonMinor';
      // A night price the grid does not draw (no extra nights) is said on the room's price, as the night's refusal.
      if (night && !offersExtraNights) reason = 'rejected_night';
      if (r) cell = roomCell(r.roomOptionId, r.occupancy, night && offersExtraNights ? 'night' : 'price');
    } else if (m[1] === 'participationRates') {
      const r = sent.participationRates[i];
      if (r) cell = participationCell(r.participationType, r.raceDistanceId);
    } else {
      const r = sent.extraRates[i];
      if (r) cell = extraCell(r.extraId);
    }
    if (!cell) return [];
    if (!out.some((x) => x.cell === cell)) out.push({ cell, reason });
  }
  return out;
}

/** What blocks publishing the draft from the package page (plan review, point 3). */
export function publishBlock(unsavedItems: number, draft: Pick<VersionDetail, 'missing'> | null): 'unsaved' | 'incomplete' | null {
  if (unsavedItems > 0) return 'unsaved';
  if (!draft || draft.missing.length > 0) return 'incomplete';
  return null;
}

// ---- The state of one item's price inputs (code review round 3) ----

/** A cell whose saved price changed elsewhere while the person was typing into it. Amounts are the saved cell texts. */
export interface ChangedElsewhere {
  was: string;
  now: string;
}

/**
 * One item's price inputs. `base` is, for every cell, the saved price the person saw when they started typing into it
 * (for a cell they have not typed into, the latest saved price): it is what a save compares the fresh draft with, so a
 * save never writes over a price the person did not see.
 */
export interface PriceForm {
  values: Cells;
  base: Cells;
  touched: ReadonlySet<string>;
  changed: Readonly<Record<string, ChangedElsewhere>>;
}

const sameCell = (a: string | undefined, b: string | undefined) => !itemDirty({ c: a ?? '' }, { c: b ?? '' });

/** A form showing `start` (the saved prices, or a suggestion in an empty cell) with nothing typed. */
export function initPriceForm(saved: Cells, start: Cells): PriceForm {
  return { values: { ...start }, base: { ...saved }, touched: new Set(), changed: {} };
}

/** True when the person typed into `cell` and it no longer shows the price they saw saved. */
export const cellEdited = (form: PriceForm, cell: string): boolean => form.touched.has(cell) && !sameCell(form.values[cell], form.base[cell]);

/** True when any cell of the form is edited. */
export const formDirty = (form: PriceForm): boolean => Object.keys(form.values).some((c) => cellEdited(form, c));

/** The form after the person types `text` into `cell`. */
export function typeInto(form: PriceForm, cell: string, text: string): PriceForm {
  return { ...form, values: { ...form.values, [cell]: text }, touched: new Set(form.touched).add(cell) };
}

/**
 * The form after the page has read the prices again (after any save, here or in another item, or any reload).
 *
 * - A cell nobody typed into takes the new saved price.
 * - A typed cell whose saved price did not change keeps the typed text and the price the person saw.
 * - A typed cell whose saved price changed (another tab, another person) is never rebased silently: it shows the new
 *   saved price, is no longer counted as typed, and is marked "changed elsewhere: was X, now Y", so the person sees the
 *   new price and has to enter theirs again. A typed cell whose new saved price is exactly what was typed (this page's
 *   own save) simply takes it.
 *
 * Returns the same object when nothing changed.
 */
export function reconcilePriceForm(form: PriceForm, cells: readonly string[], saved: Cells, start: Cells): PriceForm {
  const values: Cells = {};
  const base: Cells = {};
  const touched = new Set<string>();
  const changed: Record<string, ChangedElsewhere> = {};
  let differs = cells.length !== Object.keys(form.values).length;
  for (const cell of cells) {
    const now = saved[cell] ?? '';
    const moved = !sameCell(form.base[cell], now);
    const edited = cellEdited(form, cell);
    const flag = form.changed[cell];
    if (!moved && form.touched.has(cell)) {
      values[cell] = form.values[cell] ?? '';
      base[cell] = form.base[cell] ?? '';
      touched.add(cell);
      if (flag) changed[cell] = flag;
    } else if (!moved) {
      values[cell] = start[cell] ?? '';
      base[cell] = now;
      if (flag) changed[cell] = flag;
    } else {
      values[cell] = start[cell] ?? '';
      base[cell] = now;
      if (edited && !sameCell(form.values[cell], now)) changed[cell] = { was: form.base[cell] ?? '', now };
      else if (!edited && flag) changed[cell] = { was: form.base[cell] ?? '', now };
    }
    if (values[cell] !== form.values[cell] || base[cell] !== form.base[cell] || touched.has(cell) !== form.touched.has(cell) || changed[cell] !== form.changed[cell]) differs = true;
  }
  return differs ? { values, base, touched, changed } : form;
}

/**
 * What a save sends: the edited cells, and any suggestion the person confirms by saving (a `suggested` cell they have
 * not typed into), with the price the person saw for every cell of the item as the comparison base.
 */
export function priceFormSubmission(form: PriceForm, suggested: ReadonlySet<string>): { changes: Cells; base: Cells } {
  const changes: Cells = {};
  for (const cell of Object.keys(form.values)) {
    if (cellEdited(form, cell) || (suggested.has(cell) && !form.touched.has(cell))) changes[cell] = form.values[cell] ?? '';
  }
  return { changes, base: { ...form.base } };
}

/** The form after a successful save of `sent`: those cells are no longer typed, and no cell is marked changed elsewhere. */
export function priceFormSaved(form: PriceForm, sent: Cells): PriceForm {
  const touched = new Set([...form.touched].filter((c) => !(c in sent && sameCell(form.values[c], sent[c]))));
  return { ...form, touched, changed: {} };
}
