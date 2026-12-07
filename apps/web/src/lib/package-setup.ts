import type { ApiResult } from './api-client';
import {
  cellsDiffer, cellsToBody, droppedRateCount, rateShapeOf, ratesToCells,
  type CellFailure, type Cells, type RateShapeSource, type RatesJson, type VersionDetail, type VersionList, type VersionRow,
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

/** The PUT body for one item's change: the draft's rates with only `changes` replaced. */
export function itemBody(draft: Pick<VersionDetail, 'rates' | 'version'>, pkg: RateShapeSource, changes: Cells) {
  return cellsToBody(mergeCells(ratesToCells(draft.rates), changes), rateShapeOf(pkg), draft.version);
}

export interface Caller {
  <T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>>;
}

/** An API answer, as far as these functions read it. */
export interface Answer {
  status: number;
  body: { code?: string; message?: string };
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
  if (put.status === 404 || code === 'price_version_not_draft') return { ok: false, reason: 'draft_gone', draftId: null, result: put };
  if (put.status === 409 && code === 'version_conflict') return { ok: false, reason: 'conflict', draftId, result: put };
  if (put.status === 403) return { ok: false, reason: 'forbidden', draftId, result: put };
  return { ok: false, reason: 'failed', draftId, result: put };
}

/** What blocks publishing the draft from the package page (plan review, point 3). */
export function publishBlock(unsavedItems: number, draft: Pick<VersionDetail, 'missing'> | null): 'unsaved' | 'incomplete' | null {
  if (unsavedItems > 0) return 'unsaved';
  if (!draft || draft.missing.length > 0) return 'incomplete';
  return null;
}
