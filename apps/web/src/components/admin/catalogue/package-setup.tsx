'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PACKAGE_SETUP_STEPS, SALE_STATUSES, type PackageReadinessView, type PackageSetupStep } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import {
  cellEdited, chooseDraft, droppedOnSave, formDirty, initPriceForm, priceFormSaved, priceFormSubmission, publishBlock, reconcilePriceForm, saveItemPrices, typeInto,
  type PriceForm,
} from '@/lib/package-setup';
import { formatMinor, parseMoney, participationCell, ratesToCells, type CellFailure, type Cells, type RateShapeSource, type VersionDetail, type VersionList } from '@/lib/pricing-panel';
import { Status } from '../../auth/field';
import { PublishPanel } from '../pricing/publish-panel';
import { ActionButton, Section, catalogueError, useLoad } from './kit';
import { purgeAfterSaleStatus } from '@/lib/prices-refresh-client';
import { draftLabelFor } from '@/lib/package-editor-panel';

/** The id of a step's section heading on the package page (the checklist links to it). */
export const stepAnchor = (step: PackageSetupStep) => (step === 'extras' ? 'package-extras-title' : `package-step-${step}-title`);
export const stepSectionId = (step: PackageSetupStep) => `package-step-${step}`;

/** Task 16.3: the steps of the package page and their state, as the API reports them. */
export function SetupChecklist({ readiness }: { readiness: PackageReadinessView | null }) {
  return (
    <nav aria-labelledby="setup-checklist-title" className="card stack">
      <h2 id="setup-checklist-title">{t('admin.catalogue.packages.setup.checklistTitle')}</h2>
      <p>{t('admin.catalogue.packages.setup.checklistHelp')}</p>
      <ol>
        {PACKAGE_SETUP_STEPS.map((step, i) => (
          <li key={step}>
            {t('admin.catalogue.packages.setup.stepNumber', { number: i + 1 })} <a href={`#${stepAnchor(step)}`}>{t(`admin.catalogue.packages.setup.steps.${step}`)}</a>
            {readiness ? (
              <>
                {': '}
                <span className={readiness.steps[step] === 'todo' ? 'badge badge--warn' : 'badge'}>{t(`admin.catalogue.packages.setup.states.${readiness.steps[step]}`)}</span>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** What the package still lacks to open, one sentence per code (in the API's order). */
export function MissingList({ readiness, id }: { readiness: PackageReadinessView; id: string }) {
  if (readiness.missing.length === 0) {
    return <p id={id}>{readiness.canOpenNow ? t('admin.catalogue.packages.setup.readyToOpen') : t('admin.catalogue.packages.setup.cannotOpenFromStatus')}</p>;
  }
  return (
    <div id={id}>
      <p>{t('admin.catalogue.packages.setup.missingTitle')}</p>
      <ul>
        {readiness.missing.map((m) => (
          <li key={m.code}>{missingText(m.code, m.message)}</li>
        ))}
      </ul>
    </div>
  );
}

/** The panel's sentence for a readiness code, or the API's fixed text for a code the panel does not name yet. */
export function missingText(code: string, message: string): string {
  try {
    return t(`admin.catalogue.packages.setup.missing.${code}`);
  } catch {
    return message;
  }
}

/**
 * Step 7: the sale status, a sentence for the status the package is in, and the moves the table allows. "Open for booking"
 * stays focusable but inactive (aria-disabled) while the API says something is missing; the list comes before it.
 */
export function SaleStatusStep({ saleStatus, version, base, readiness, onDone, children, help, openInBar = false }: {
  saleStatus: string;
  version: number;
  base: string;
  readiness: PackageReadinessView | null;
  onDone: () => void;
  children?: React.ReactNode;
  /** Task 19.5: replaces the status sentence when the caller knows what the website really shows. */
  help?: React.ReactNode;
  /** Task 19.6: "Open for booking" is the page's sticky bar action; this step keeps the list and the other moves. */
  openInBar?: boolean;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const canOpen = readiness?.canOpenNow === true;
  return (
    <Section id={stepSectionId('publish')} title={t('admin.catalogue.packages.setup.stepTitles.publish')}>
      <p>{t('admin.catalogue.packages.saleNow', { status: t(`admin.catalogue.saleStatuses.${saleStatus}`) })}</p>
      {help ?? <p>{t(`admin.catalogue.packages.saleHelp.${saleStatus}`)}</p>}
      {readiness && saleStatus !== 'open' ? <MissingList readiness={readiness} id="open-missing" /> : null}
      {openInBar && saleStatus !== 'open' ? <p>{t('admin.catalogue.packages.editor.openInBar')}</p> : null}
      <div className="actions">
        {SALE_STATUSES.filter((s) => s !== saleStatus && !(openInBar && s === 'open')).map((s) => (
          s === 'open' ? (
            <span className="action" key={s}>
              <button
                type="button" className="btn" aria-disabled={canOpen ? undefined : true} aria-describedby={readiness ? 'open-missing' : undefined}
                onClick={async () => {
                  if (!canOpen) {
                    setMessage(t('admin.catalogue.packages.setup.openBlocked'));
                    return;
                  }
                  const r = await api(`${base}/sale-status`, { method: 'POST', body: { status: s, version } });
                  if (r.status >= 200 && r.status < 300) {
                    purgeAfterSaleStatus(r.status);
                    setMessage(null);
                    onDone();
                  } else {
                    setMessage(catalogueError(r));
                    onDone();
                  }
                }}
              >
                {t(`admin.catalogue.saleStatusActions.${s}`)}
              </button>
              <Status message={message} />
            </span>
          ) : (
            <ActionButton key={s} text={t(`admin.catalogue.saleStatusActions.${s}`)} run={async () => {
              const r = await api(`${base}/sale-status`, { method: 'POST', body: { status: s, version } });
              purgeAfterSaleStatus(r.status);
              return r;
            }} onDone={onDone} />
          )
        ))}
      </div>
      {children}
    </Section>
  );
}

// ---- Prices typed next to what they price ----

interface Session {
  isOwner?: boolean;
  permissions?: string[];
}
export interface PriceField {
  cell: string;
  label: string;
}
export interface SaveResult {
  ok: boolean;
  message: string;
  errors?: Array<{ cell: string; reason: CellFailure }>;
}
export interface SaveCells {
  /** `changes`: only the cells the person edited; `base`: what the form showed as saved for every cell of the item. */
  (changes: Cells, base: Cells): Promise<SaveResult>;
}
export interface MarkDirty {
  (formId: string, dirty: boolean): void;
}

/**
 * The package page's view of its prices: the version list, the draft being edited (see `chooseDraft`), the version in
 * force (read only, shown beside each input), and one save at a time into the draft.
 */
export function usePackagePrices(packageId: string, pkg: RateShapeSource | null, onSaved: () => unknown) {
  const { data: session, error: sessionError } = useLoad<Session>('/auth/staff/session');
  // Task 19.fix-9: `canEdit` is known only once the session was read (or failed): focus that waits for the grid waits for it.
  const sessionRead = session !== null || sessionError !== null;
  const [list, setList] = useState<VersionList | null>(null);
  const [access, setAccess] = useState<'loading' | 'ok' | 'forbidden' | 'failed'>('loading');
  const [draft, setDraft] = useState<VersionDetail | null>(null);
  const [current, setCurrent] = useState<VersionDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const sequence = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++sequence.current;
    const l = await api<VersionList>(`/admin/pricing/packages/${packageId}/price-versions`);
    if (mine !== sequence.current) return;
    if (l.status !== 200) {
      setAccess(l.status === 403 ? 'forbidden' : 'failed');
      return;
    }
    const choice = chooseDraft(l.body);
    const [d, c] = await Promise.all([
      choice.kind === 'draft' ? api<VersionDetail>(`/admin/pricing/price-versions/${choice.draft.id}`) : Promise.resolve(null),
      l.body.currentId ? api<VersionDetail>(`/admin/pricing/price-versions/${l.body.currentId}`) : Promise.resolve(null),
    ]);
    if (mine !== sequence.current) return;
    setAccess('ok');
    setList(l.body);
    setDraft(d && d.status === 200 ? d.body : null);
    setCurrent(c && c.status === 200 ? c.body : null);
  }, [packageId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const canEdit = access === 'ok' && (session?.isOwner === true || (session?.permissions ?? []).includes('pricing.priceVersion.manage'));
  const choice = list ? chooseDraft(list) : ({ kind: 'none' } as const);
  // What the inputs start from: the draft, or (no usable draft yet) the prices in force, which a new draft copies.
  const saved = useMemo<Cells>(() => (draft ? ratesToCells(draft.rates) : current ? ratesToCells(current.rates) : {}), [draft, current]);
  const inForce = useMemo<Cells | null>(() => (current ? ratesToCells(current.rates) : null), [current]);
  const dropped = pkg ? droppedOnSave(draft?.rates ?? null, pkg) : 0;

  const markDirty: MarkDirty = useCallback((formId, dirty) => {
    setUnsaved((prev) => {
      if (prev.has(formId) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(formId);
      else next.delete(formId);
      return next;
    });
  }, []);

  const save: SaveCells = async (changes, base) => {
    if (!pkg || busy) return { ok: false, message: t('admin.pricing.errors.network') };
    setBusy(true);
    let out;
    try {
      out = await saveItemPrices(api, { packageId, changes, base, droppedShown: dropped, draftLabel: draftLabelFor(new Date()) });
    } catch {
      setBusy(false);
      return { ok: false, message: t('admin.pricing.errors.network') };
    }
    setBusy(false);
    await reload();
    if (out.ok) {
      onSaved();
      return { ok: true, message: t('admin.catalogue.packages.setup.prices.saved') };
    }
    if (out.reason === 'cells') return { ok: false, message: t('admin.pricing.editor.fixErrors', { count: out.errors.length }), errors: out.errors };
    if (out.reason === 'conflict' || out.reason === 'stale') return { ok: false, message: t('admin.catalogue.packages.setup.prices.conflict') };
    if (out.reason === 'draft_gone') return { ok: false, message: t('admin.catalogue.packages.setup.prices.draftGone') };
    if (out.reason === 'forbidden') return { ok: false, message: t('admin.catalogue.packages.setup.prices.forbidden') };
    return { ok: false, message: out.result ? catalogueError(out.result) : t('admin.pricing.errors.network') };
  };

  return { list, access, draft, current, choice, saved, inForce, dropped, canEdit, sessionRead, busy, unsaved, markDirty, save, reload };
}
export type PackagePrices = ReturnType<typeof usePackagePrices>;

const moneyText = (text: string | undefined): string => {
  const r = parseMoney(text ?? '');
  return r.ok ? formatMinor(r.minor) : '';
};

/**
 * A few price inputs for one thing the package sells (a room, an entry, an extra, a kind of traveller). Saving sends only
 * these cells into the draft. A `suggestion` (the supporter's 0) is shown in an empty input, marked as suggested, and
 * written only when the person presses the confirm button.
 *
 * Code review round 3: the form keeps, per cell, the saved price the person saw when they started typing (`base`), and a
 * reload never moves it under typed text (`reconcilePriceForm`): a typed cell whose saved price changed elsewhere shows
 * the new price, marked "changed elsewhere", and the person enters theirs again.
 */
export function InlinePrices({ id, legend, fields, prices, suggestion }: { id: string; legend: string; fields: readonly PriceField[]; prices: PackagePrices; suggestion?: Cells }) {
  const savedHere = useMemo<Cells>(() => Object.fromEntries(fields.map((f) => [f.cell, prices.saved[f.cell] ?? ''])), [fields, prices.saved]);
  const suggested = useMemo(() => new Set(fields.filter((f) => (savedHere[f.cell] ?? '') === '' && suggestion?.[f.cell] !== undefined).map((f) => (f.cell))), [fields, savedHere, suggestion]);
  const start = useMemo<Cells>(() => Object.fromEntries(fields.map((f) => [f.cell, suggested.has(f.cell) ? suggestion![f.cell]! : savedHere[f.cell] ?? ''])), [fields, savedHere, suggested, suggestion]);
  const [form, setForm] = useState<PriceForm>(() => (initPriceForm(savedHere, start)));
  const [errors, setErrors] = useState<Map<string, CellFailure>>(new Map());
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  useEffect(() => {
    setForm((prev) => reconcilePriceForm(prev, fields.map((f) => f.cell), savedHere, start));
  }, [savedHere, start, fields]);

  const dirty = formDirty(form);
  const { markDirty } = prices;
  useEffect(() => markDirty(id, dirty), [id, dirty, markDirty]);
  useEffect(() => () => markDirty(id, false), [id, markDirty]);

  if (!prices.canEdit) {
    return (
      <div className="stack" role="group" aria-label={legend}>
        {fields.map((f) => (
          <p key={f.cell}>
            {f.label}: {moneyText(prices.saved[f.cell]) || t('admin.catalogue.common.notSet')}
          </p>
        ))}
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    // Only what the person changed (or the suggestion they confirm) is sent, compared with the prices they saw.
    const { changes, base } = priceFormSubmission(form, suggested);
    const r = await prices.save(changes, base);
    setErrors(new Map((r.errors ?? []).map((x) => [x.cell, x.reason])));
    setMessage({ text: r.message, tone: r.ok ? 'info' : 'error' });
    if (r.ok) setForm((prev) => priceFormSaved(prev, changes));
  }

  return (
    <InlinePricesForm
      id={id} legend={legend} fields={fields} prices={prices} form={form} suggested={suggested} errors={errors} message={message} onSubmit={submit}
      onType={(cell, text) => setForm((prev) => typeInto(prev, cell, text))}
    />
  );
}

/** The markup of `InlinePrices` for a given form state (kept apart so the states after a reload can be rendered in tests). */
export function InlinePricesForm({ id, legend, fields, prices, form, suggested, errors, message, onSubmit, onType }: {
  id: string;
  legend: string;
  fields: readonly PriceField[];
  prices: PackagePrices;
  form: PriceForm;
  suggested: ReadonlySet<string>;
  errors: ReadonlyMap<string, CellFailure>;
  message: { text: string; tone: 'error' | 'info' } | null;
  onSubmit: (e: React.FormEvent) => void;
  onType: (cell: string, text: string) => void;
}) {
  const dirty = formDirty(form);
  const pending = fields.some((f) => suggested.has(f.cell) && !form.touched.has(f.cell));
  const changedCount = fields.filter((f) => form.changed[f.cell]).length;
  const hintId = (cell: string) => `${id}-${cell.replace(/[^a-zA-Z0-9-]/g, '_')}`;
  return (
    <form method="post" className="form stack" onSubmit={onSubmit} aria-label={legend}>
      <fieldset className="field">
        <legend>{legend}</legend>
        {prices.dropped > 0 ? <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.dropped', { count: prices.dropped })}</p> : null}
        {fields.map((f) => {
          const fid = hintId(f.cell);
          const now = prices.inForce ? moneyText(prices.inForce[f.cell]) : '';
          const failure = errors.get(f.cell);
          const isSuggested = suggested.has(f.cell) && !form.touched.has(f.cell);
          const edited = cellEdited(form, f.cell);
          const showDraft = edited && prices.draft !== null;
          const draftAmount = moneyText(form.base[f.cell]);
          const changed = form.changed[f.cell];
          const described = [`${fid}-now`, showDraft ? `${fid}-draft` : '', changed ? `${fid}-changed` : '', isSuggested ? `${fid}-suggested` : '', failure ? `${fid}-error` : ''].filter(Boolean).join(' ');
          return (
            <div className="field" key={f.cell}>
              <label htmlFor={fid}>{f.label}</label>
              <input
                id={fid} type="text" inputMode="decimal" autoComplete="off" value={form.values[f.cell] ?? ''} aria-invalid={failure ? true : undefined} aria-describedby={described}
                onChange={(e) => onType(f.cell, e.target.value)}
              />
              <p id={`${fid}-now`} className="field__hint">{now ? t('admin.catalogue.packages.setup.prices.now', { amount: now }) : t('admin.catalogue.packages.setup.prices.nowNone')}</p>
              {showDraft ? <p id={`${fid}-draft`} className="field__hint">{draftAmount ? t('admin.catalogue.packages.setup.prices.draftNow', { amount: draftAmount }) : t('admin.catalogue.packages.setup.prices.draftNone')}</p> : null}
              {changed ? (
                <p id={`${fid}-changed`} className="form-error">
                  {t('admin.catalogue.packages.setup.prices.changedElsewhere', { from: moneyText(changed.was) || t('admin.catalogue.common.notSet'), to: moneyText(changed.now) || t('admin.catalogue.common.notSet') })}
                </p>
              ) : null}
              {isSuggested ? <p id={`${fid}-suggested`} className="field__hint">{t('admin.catalogue.packages.setup.prices.suggested')}</p> : null}
              {failure ? <p id={`${fid}-error`} className="form-error">{t(`admin.pricing.cellErrors.${failure}`)}</p> : null}
            </div>
          );
        })}
      </fieldset>
      <p role="status" className={changedCount > 0 ? 'form-error' : undefined}>{changedCount > 0 ? t('admin.catalogue.packages.setup.prices.changedSummary', { what: legend, count: changedCount }) : ''}</p>
      <div className="actions">
        <button className="btn" type="submit" disabled={prices.busy || (!dirty && !pending)}>
          {pending ? t('admin.catalogue.packages.setup.prices.confirmFor', { what: legend }) : t('admin.catalogue.packages.setup.prices.saveFor', { what: legend })}
        </button>
        {dirty ? <span>{t('admin.catalogue.packages.setup.prices.unsaved')}</span> : null}
      </div>
      {message ? <Status message={message.text} tone={message.tone} /> : null}
    </form>
  );
}

/**
 * Step 5: which prices are in force, which draft the page writes into, the prices per traveller that belong to no room,
 * entry or extra, what the draft still lacks (from the API), and publishing the draft (the pricing API's own route, with
 * its permission and authenticator check).
 */
export function PricesStep({ packageId, currency, prices, kinds, onPublished }: { packageId: string; currency: string; prices: PackagePrices; kinds: ReadonlySet<string>; onPublished: () => void }) {
  const [announce, setAnnounce] = useState<string | null>(null);
  const { list, draft, choice, access } = prices;
  const pricesPage = `/admin/packages/${packageId}/prices`;
  return (
    <Section id={stepSectionId('prices')} title={t('admin.catalogue.packages.setup.stepTitles.prices')}>
      {access === 'forbidden' ? <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.noAccess')}</p> : null}
      {access === 'ok' && list ? (
        <>
          <p>{t('admin.catalogue.packages.setup.prices.help')}</p>
          {!prices.canEdit ? <p className="notice" role="note">{t('admin.catalogue.packages.setup.prices.readOnly')}</p> : null}
          <p>{prices.current ? t('admin.catalogue.packages.setup.prices.inForce', { label: prices.current.label }) : t('admin.catalogue.packages.setup.prices.noneInForce')}</p>
          <p>
            {choice.kind === 'draft'
              ? t('admin.catalogue.packages.setup.prices.draftEditing', { label: choice.draft.label })
              : choice.kind === 'stale'
                ? t('admin.catalogue.packages.setup.prices.staleDraft', { label: choice.draft.label })
                : t('admin.catalogue.packages.setup.prices.noDraft')}
          </p>
          <p>
            {t('admin.catalogue.packages.setup.prices.more')} <Link href={pricesPage}>{t('admin.catalogue.packages.setup.prices.fullPage')}</Link>
            {draft ? (
              <>
                {' | '}
                <Link href={`${pricesPage}/${draft.id}`}>{t('admin.catalogue.packages.setup.prices.previewLink')}</Link>
              </>
            ) : null}
          </p>
          <h3>{t('admin.catalogue.packages.setup.prices.travellersTitle')}</h3>
          <p>{t('admin.catalogue.packages.setup.prices.travellersHelp')}</p>
          {(['runner_own_entry', 'supporter'] as const).filter((k) => kinds.has(k)).map((k) => {
            const cell = participationCell(k, null);
            const label = t(`admin.catalogue.participation.${k}`);
            return (
              <InlinePrices
                key={k} id={`price-${k}`} legend={label} prices={prices}
                fields={[{ cell, label: t('admin.catalogue.packages.setup.prices.travellerPrice', { currency }) }]}
                suggestion={k === 'supporter' ? { [cell]: '0.00' } : undefined}
              />
            );
          })}
          {draft ? <p role="status">{draft.missing.length === 0 ? t('admin.catalogue.packages.setup.prices.draftComplete') : t('admin.catalogue.packages.setup.prices.draftLacks', { count: draft.missing.length })}</p> : null}
          {announce ? <p role="status">{announce}</p> : null}
          {draft ? (
            <PublishPanel
              sectionId="package-publish-prices" title={t('admin.catalogue.packages.setup.prices.publishTitle')}
              version={draft} list={list} blocked={publishBlock(prices.unsaved.size, draft)}
              onPublished={async (text) => {
                setAnnounce(text);
                await prices.reload();
                onPublished();
              }}
              onReload={prices.reload}
            />
          ) : null}
        </>
      ) : null}
    </Section>
  );
}
