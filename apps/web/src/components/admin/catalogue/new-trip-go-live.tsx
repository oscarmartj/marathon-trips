'use client';

import { useEffect, useState } from 'react';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { api, type ApiResult } from '@/lib/api-client';
import { goLiveLines } from '@/lib/go-live';
import { t } from '@/lib/i18n-admin';
import type { PayLine } from '@/lib/pay-readiness-panel';
import { PayLineView } from '../pay-readiness-panel';
import { PRICE_CODES, goLivePlan, reportOf, unusedStock, type GoLivePlan, type StepResult } from '@/lib/new-trip-panel';
import { nameOf, type NamedPrice, type PriceChange } from '@/lib/package-editor-panel';
import { requestPricesRefresh } from '@/lib/prices-refresh-client';
import { Status } from '../../auth/field';
import { ConfirmDialog } from '../kit';
import { pricingError } from '../pricing/pricing-kit';
import { useStepUp } from '../step-up';
import { GoLiveChecklist, useGoLive } from './go-live-checklist';
import { catalogueError, useLoad } from './kit';
import { UnusedStockNotice, type UnusedPool } from './new-trip-stock';
import { ChangeList, pendingChanges } from './package-action-bar';
import type { usePackagePrices } from './package-setup';
import { priceCellId, type usePriceGrid } from './price-grid';
import type { StepProps } from './new-trip';

const G = 'admin.newTrip.goLive';
type Prices = ReturnType<typeof usePackagePrices>;
type Grid = ReturnType<typeof usePriceGrid>;

/** What the dialog shows and the run uses: read when "Go live" is pressed, so exactly what was reviewed is sent. */
export interface Review {
  view: GoLiveView;
  pkg: GoLivePackageView;
  plan: GoLivePlan;
  changes: PriceChange[];
  draft: { id: string; version: number } | null;
  replacesVersionId: string | null;
}

function ok(r: ApiResult): boolean {
  return r.status >= 200 && r.status < 300;
}
function anyFailed(report: readonly StepResult[]): boolean {
  return report.some(function failed(r) { return r.state === 'failed'; });
}

/**
 * Step 6: the "What's left" list of 19.5 for this package, and one "Go live". It reads everything again and asks first,
 * listing exactly what will happen and every price that will be published. Then, in order: publish the prices, publish
 * the race, show the edition, open the package (each the existing request, each asking for an authenticator code when
 * the API wants one), and refresh the public pages. It stops at the first refusal with the API's message; pressing "Go
 * live" again reads everything afresh and only does what is still left, so nothing is done twice.
 */
export function GoLiveStep({ trip, back, goTo, prices, grid }: StepProps & { prices: Prices; grid: Grid }) {
  const pkg = trip.pkg!;
  const goLive = useGoLive(pkg.editionId, pkg.id);
  const { data: pools, reload: reloadPools } = useLoad<UnusedPool[]>(`/admin/catalogue/editions/${pkg.editionId}/pools`);
  const [stockDone, setStockDone] = useState<string | null>(null);

  /** Removes stock nothing uses, after its question (the API refuses stock in use, 16.2). */
  async function removeStock(id: string): Promise<string | void> {
    setStockDone(null);
    let answer: ApiResult | null = null;
    try {
      answer = await api(`/admin/catalogue/pools/${id}`, { method: 'DELETE' });
    } catch {
      answer = null;
    }
    try {
      await reloadPools();
    } catch {
      /* the list keeps what it showed */
    }
    if (!answer) return t('admin.kit.actionFailed');
    if (answer.status >= 200 && answer.status < 300) setStockDone(t('admin.newTrip.rooms.stockRemoved'));
    else if (answer.status !== 404) return catalogueError(answer);
  }
  const stepUp = useStepUp();
  const [review, setReview] = useState<Review | null>(null);
  const [report, setReport] = useState<StepResult[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const offersNights = pkg.maxExtraNightsBefore + pkg.maxExtraNightsAfter > 0;

  /**
   * "Go live" reads everything again (the go-live facts and the prices) and only then builds the question, in the effect
   * below: the plan is made from the state those reads left, never from what the page held before (review 19.9, round 1).
   */
  async function startReview() {
    if (busy) return;
    setMessage(null);
    setBusy(true);
    try {
      await Promise.all([prices.reload(), goLive.reload()]);
    } finally {
      setPending(true);
    }
  }
  useEffect(() => {
    if (!pending) return;
    setPending(false);
    setBusy(false);
    const view = goLive.data;
    if (!view || goLive.error) {
      setMessage(goLive.error ?? t('admin.pricing.errors.network'));
      return;
    }
    const here = view.packages?.find((p) => p.id === pkg.id) ?? null;
    if (!here) {
      setMessage(t(`${G}.notVisible`));
      return;
    }
    const changes = prices.access === 'ok' ? pendingChanges(prices, offersNights) : [];
    const draft = prices.choice.kind === 'draft' && prices.draft ? { id: prices.draft.id, version: prices.draft.version } : null;
    const plan = goLivePlan(view, here, {
      access: prices.access === 'ok', canPublish: prices.canEdit, changes: changes.length, missing: prices.draft?.missing.length ?? 0, typed: grid.typed, shown: grid.shown.length, draft, replacesVersionId: prices.list?.lastId ?? null,
    });
    setReview({ view, pkg: here, plan, changes, draft, replacesVersionId: prices.list?.lastId ?? null });
  }, [pending, goLive.data, goLive.error, prices, grid.typed, grid.shown.length, pkg.id, offersNights]);

  async function goLiveNow() {
    const rv = review;
    setReview(null);
    if (!rv || rv.plan.block || rv.plan.steps.length === 0) return;
    setBusy(true);
    setReport(null);
    let done = 0;
    let failure: string | null = null;
    for (const step of rv.plan.steps) {
      let r: ApiResult;
      try {
        if (step === 'prices') {
          // The draft and version shown in the question: if it changed since, the API refuses (compare-and-set).
          r = await stepUp.run(() => api(`/admin/pricing/price-versions/${rv.draft!.id}/publish`, { method: 'POST', body: { version: rv.draft!.version, replacesVersionId: rv.replacesVersionId } }));
        } else if (step === 'race') {
          r = await stepUp.run(() => api(`/admin/catalogue/races/${rv.view.race.id}/status`, { method: 'POST', body: { status: 'published', version: rv.view.race.version } }));
        } else if (step === 'edition') {
          r = await stepUp.run(() => api(`/admin/catalogue/editions/${rv.view.edition.id}/status`, { method: 'POST', body: { status: 'announced', version: rv.view.edition.version } }));
        } else {
          r = await stepUp.run(() => api(`/admin/catalogue/packages/${rv.pkg.id}/sale-status`, { method: 'POST', body: { status: 'open', version: rv.pkg.version } }));
        }
      } catch {
        failure = t('admin.pricing.errors.network');
        break;
      }
      if (!ok(r)) {
        failure = step === 'prices' ? pricingError(r) : catalogueError(r);
        break;
      }
      done += 1;
    }
    // The public pages are refreshed after any change that went through, as each of these requests does on its own pages.
    const refreshed = done > 0 ? await requestPricesRefresh() : null;
    setReport(reportOf(rv.plan.steps, done, failure, failure === null ? refreshed : null));
    // "Go live" is pressed again only once the page shows what the run changed.
    try {
      await Promise.all([goLive.reload(), prices.reload(), trip.reload()]);
    } finally {
      setBusy(false);
    }
  }

  /** Task 19.fix-9: back to step 5, with focus on a price (or on the grid's first price when none is named). */
  function toPrices(cell: string | null) {
    setReview(null);
    goTo('prices', priceCellId(cell ?? grid.cells[0] ?? ''));
  }

  const view = goLive.data;
  const here = view?.packages?.find((p) => p.id === pkg.id) ?? null;
  const visible = here?.publiclyVisible === true;
  const payments = view && here ? goLiveLines(view, here).find(function isPayments(l) { return l.key === 'payments'; }) : null;
  const rv = review;

  return (
    <div className="stack">
      <UnusedStockNotice pools={unusedStock(pools ?? [])} editionId={pkg.editionId} busy={busy} onRemove={removeStock} />
      <Status message={stockDone} tone="info" />
      <GoLiveChecklist
        goLive={goLive} packageId={pkg.id} wizardLink={false} onChanged={() => { void trip.reload(); void prices.reload(); }}
        prices={{ missing: grid.missing, onGo: toPrices, canFill: prices.canEdit }}
      />
      {stepUp.prompt}
      {visible ? (
        <div className="notice stack" role="status" data-testid="go-live-live">
          <p>{t(`${G}.live`)}</p>
          {view ? <p><a className="btn btn--secondary" href={`/races/${view.race.slug}`} target="_blank" rel="noopener">{t(`${G}.see`)}<span className="visually-hidden"> {t('admin.catalogue.goLive.newTab')}</span></a></p> : null}
        </div>
      ) : (
        <div className="actions wizard__actions">
          <button type="button" className="btn" data-testid="go-live" disabled={busy || prices.access === 'loading' || !view} onClick={() => void startReview()}>{t(`${G}.button`)}</button>
          <button className="btn btn--plain" type="button" onClick={back}>{t('admin.newTrip.back')}</button>
        </div>
      )}
      <Status message={message} />
      {report ? (
        <div className="stack" role="status">
          <h3>{t(`${G}.reportTitle`)}</h3>
          <ul className="stack" data-testid="go-live-report">
            {report.map((r) => (
              <li key={r.step} data-step={r.step} data-state={r.state}>
                {r.step === 'refresh' && r.state === 'failed' ? t(`${G}.refreshLate`) : t(`${G}.result.${r.state}`, { what: t(`${G}.steps.${r.step}`) })}
                {r.message ? <> {r.message}</> : null}
              </li>
            ))}
          </ul>
          {anyFailed(report) ? <p>{t(`${G}.retryHelp`)}</p> : null}
          {!anyFailed(report) && here && !visible ? <p>{t(`admin.catalogue.goLive.text.websiteHidden.${here.hiddenReason ?? 'packageDraft'}`)}</p> : null}
        </div>
      ) : null}
      <ConfirmDialog
        data-mutation="trip-go-live"
        open={rv !== null}
        title={t(`${G}.reviewTitle`)}
        confirmLabel={t(`${G}.confirm`)}
        confirmDisabled={!rv || rv.plan.block !== null || rv.plan.steps.length === 0}
        busy={busy}
        onCancel={() => setReview(null)}
        onConfirm={() => void goLiveNow()}
      >
        {rv ? <ReviewBody review={rv} labels={grid.labels} order={grid.cells} payments={payments?.pay ?? null} missing={grid.missing} notSaved={[...grid.shown, ...typedNames(grid)]} onGo={prices.canEdit ? toPrices : undefined} /> : null}
      </ConfirmDialog>
    </div>
  );
}

/** The question's body: every step that will run, in order, with the list of prices; or why it cannot run. */
export function ReviewBody({ review, labels, order, payments, missing = null, notSaved = [], onGo }: {
  review: Review;
  labels: Readonly<Record<string, string>>;
  order: readonly string[];
  /** Task 20.2: the line "Can customers pay?" (the same one as the checklist and Today), or null while it is not read. */
  payments: PayLine | null;
  /** Task 19.fix-9: the prices the API says are missing, by name (null when it did not say). */
  missing?: readonly NamedPrice[] | null;
  /** Task 19.fix-9: prices typed or shown in the grid and not saved yet, by name. */
  notSaved?: readonly NamedPrice[];
  /** Back to step 5, with focus on that price (null: the grid's first price). */
  onGo?: (cell: string | null) => void;
}) {
  const { plan } = review;
  if (plan.block) {
    const reason = plan.block.reason;
    const aboutPrices = reason === 'pricesMissing' || (reason === 'packageMissing' && plan.block.items.some(isPriceItem));
    const unsaved = reason === 'pricesTyped' || reason === 'pricesShown';
    const names = unsaved ? notSaved : aboutPrices ? missing ?? [] : [];
    const first = names[0];
    const offerGo = onGo && (unsaved || aboutPrices);
    return (
      <div className="stack" data-testid="go-live-blocked">
        <p>{t(`${G}.blocked.${reason}`)}</p>
        {plan.block.reason === 'packageMissing' ? <ul>{plan.block.items.map((m) => <li key={m.code}>{m.message}</li>)}</ul> : null}
        {names.length > 0 ? (
          <div className="stack" data-testid="go-live-prices">
            <p>{unsaved ? t(`${G}.notSavedYet`) : names.length === 1 ? t('admin.catalogue.packages.editor.grid.missingOne') : t('admin.catalogue.packages.editor.grid.missing', { count: names.length })}{unsaved ? null : <> {t('admin.catalogue.packages.editor.grid.stillToPrice')}</>}</p>
            <ul>{names.map((n) => <li key={n.cell}>{nameOf(n)}</li>)}</ul>
          </div>
        ) : null}
        {offerGo ? (
          <p><button type="button" className="btn" data-testid="go-live-fill-in" onClick={() => onGo(first?.cell ?? null)}>{first ? t(`${G}.fillIn`, { name: first.label }) : t(`${G}.goToPrices`)}</button></p>
        ) : null}
      </div>
    );
  }
  if (plan.steps.length === 0) return <p>{t(`${G}.nothingLeft`)}</p>;
  return (
    <div className="stack" data-testid="go-live-plan">
      <p>{t(`${G}.reviewHelp`)}</p>
      <ol className="stack">
        {plan.steps.map((s) => (
          <li key={s} data-step={s}>
            {s === 'prices' ? (
              <>
                {review.changes.length === 1 ? t(`${G}.plan.pricesOne`) : t(`${G}.plan.prices`, { count: review.changes.length })}
                <ChangeList changes={review.changes} labels={labels} order={order} />
              </>
            ) : t(`${G}.plan.${s}`)}
          </li>
        ))}
        <li>{t(`${G}.plan.refresh`)}</li>
      </ol>
      {payments && payments.state !== 'done' ? (
        <div className="notice stack" role="note" data-testid="go-live-payments">
          <PayLineView line={payments} />
          <p>{t(`${G}.paymentsNotSwitchedOn`)}</p>
        </div>
      ) : null}
      <p>{t(`${G}.stopsAtRefusal`)}</p>
    </div>
  );
}

/** The cells typed into the grid and not saved yet, by name, in the grid's order. */
function typedNames(grid: Grid): NamedPrice[] {
  return grid.cells.filter((c) => c in grid.pending && !grid.shown.some((x) => x.cell === c)).map((cell) => ({ cell, label: grid.labels[cell] ?? t('admin.catalogue.packages.editor.bar.gone') }));
}

/** A readiness item that publishing prices settles. */
function isPriceItem(item: { code: string }): boolean {
  return PRICE_CODES.has(item.code);
}
