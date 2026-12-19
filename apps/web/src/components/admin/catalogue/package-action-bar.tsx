'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { PackageReadinessView } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { barState, nameOf, namesOf, unpublishedChanges, type NamedPrice, type PriceChange } from '@/lib/package-editor-panel';
import { formatMinor, parseMoney, ratesToCells } from '@/lib/pricing-panel';
import { purgeAfterSaleStatus, requestPricesRefresh } from '@/lib/prices-refresh-client';
import { Status } from '../../auth/field';
import { ConfirmButton, ConfirmDialog } from '../kit';
import { useRunner } from '../pricing/pricing-kit';
import { catalogueError } from './kit';
import type { PackagePrices } from './package-setup';
import { focusPriceCell, type PriceGridState } from './price-grid';

const B = 'admin.catalogue.packages.editor.bar';
/** The DELETE of a draft, only at the version the page counted (compare-and-set in the API, task 19.6). */
export const discardPath = (draftId: string, version: number): string => `/admin/pricing/price-versions/${draftId}?version=${version}`;
const money = (text: string): string => {
  const r = parseMoney(text);
  return r.ok ? formatMinor(r.minor) : t(`${B}.noPrice`);
};

/** The price changes the bar counts: the fresh draft against the prices in force (nothing for a stale draft). */
export function pendingChanges(prices: PackagePrices, offersExtraNights: boolean): PriceChange[] {
  return unpublishedChanges(prices.draft ? ratesToCells(prices.draft.rates) : null, prices.inForce, { fresh: prices.choice.kind === 'draft', offersExtraNights });
}

/**
 * The list in the publish question: every price that changes, from what, to what (the API's saved texts, formatted), in
 * a scrollable box that the keyboard can reach. What is confirmed is exactly what is listed (review 19.6, round 1).
 */
export function ChangeList({ changes, labels, order = [] }: { changes: readonly PriceChange[]; labels: Readonly<Record<string, string>>; order?: readonly string[] }) {
  // In the grid's order (rooms, extra nights, travellers, extras); anything the grid no longer shows comes last.
  function at(cell: string): number {
    return order.includes(cell) ? order.indexOf(cell) : order.length;
  }
  const shown = [...changes].sort(function byGrid(a, b) { return at(a.cell) - at(b.cell); });
  return (
    <div className="change-list" tabIndex={0} role="region" aria-label={t(`${B}.changesLabel`)}>
      <ul className="stack">
        {shown.map((c) => (
          <li key={c.cell}>{t(`${B}.change`, { what: labels[c.cell] ?? t(`${B}.gone`), was: c.was ? money(c.was) : t(`${B}.noPrice`), now: c.now ? money(c.now) : t(`${B}.noPrice`) })}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Task 19.6: the package page's sticky bar, at the bottom of the screen. One main action that follows the state
 * (`barState`): "Publish changes" while prices are typed or saved in the draft and not published, else "Open for
 * booking" until the package is open. Publishing is never one click: typed prices are saved first (the 16.3 save, which
 * stops on any change made elsewhere), then a question lists every price that changes before the pricing API's publish
 * route is called (its authenticator check included). "Discard" asks first. "More" holds the rest.
 */
export function PackageActionBar({ base, saleStatus, version, readiness, prices, grid, offersExtraNights, onDone, onDuplicate, packageId }: {
  base: string;
  packageId: string;
  saleStatus: string;
  version: number;
  readiness: PackageReadinessView | null;
  prices: PackagePrices;
  grid: PriceGridState;
  offersExtraNights: boolean;
  onDone: () => void;
  onDuplicate: () => void;
}) {
  const runner = useRunner();
  const [reviewing, setReviewing] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [busy, setBusy] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const changes = prices.access === 'ok' ? pendingChanges(prices, offersExtraNights) : [];
  const state = barState({
    saleStatus, canOpenNow: readiness?.canOpenNow === true, missingCount: readiness?.missing.length ?? 0,
    canEditPrices: prices.access === 'ok' && prices.canEdit, typed: grid.typed, unpublished: changes.length,
    shown: grid.shown.length, shownNames: namesOf(grid.shown),
  });
  // Task 19.fix-9: "Fill in …" in the publish question closes it, then (after the dialog's own effect has closed it) moves
  // focus to the price that is missing.
  const [focusCell, setFocusCell] = useState<string | null>(null);
  useEffect(() => {
    if (!focusCell) return;
    setFocusCell(null);
    focusPriceCell(focusCell);
  }, [focusCell]);
  const canOpen = readiness?.canOpenNow === true;

  // WCAG 2.4.11: the bar never covers what has focus. The page scrolls focused controls clear of its height.
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const set = () => { root.style.scrollPaddingBottom = `${el.offsetHeight + 16}px`; };
    set();
    const watch = new ResizeObserver(set);
    watch.observe(el);
    return () => { watch.disconnect(); root.style.scrollPaddingBottom = ''; };
  }, []);

  async function startPublish() {
    setMessage(null);
    runner.clear();
    if (grid.dirty) {
      setBusy(true);
      const saved = await grid.save();
      setBusy(false);
      if (!saved) {
        setMessage({ text: t(`${B}.saveFailed`), tone: 'error' });
        return;
      }
    }
    setReviewing(true);
  }

  async function publishNow() {
    setReviewing(false);
    const draft = prices.draft;
    const list = prices.list;
    if (!draft || !list) return;
    const r = await runner.run(() => api(`/admin/pricing/price-versions/${draft.id}/publish`, { method: 'POST', body: { version: draft.version, replacesVersionId: list.lastId } }), t('admin.pricing.publish.published'));
    if (r) void requestPricesRefresh();
    await prices.reload();
    onDone();
  }

  async function open() {
    setMessage(null);
    if (!canOpen) {
      setMessage({ text: t('admin.catalogue.packages.setup.openBlocked'), tone: 'error' });
      return;
    }
    const r = await api(`${base}/sale-status`, { method: 'POST', body: { status: 'open', version } });
    purgeAfterSaleStatus(r.status);
    if (!(r.status >= 200 && r.status < 300)) setMessage({ text: catalogueError(r), tone: 'error' });
    onDone();
  }

  const openButton = (primary: boolean) => (
    <button
      key="open" type="button" className={primary ? 'btn' : 'btn btn--plain'} aria-disabled={canOpen ? undefined : true}
      aria-describedby={readiness && !canOpen ? 'open-missing' : undefined} onClick={() => void open()}
    >
      {t(`${B}.open`)}
    </button>
  );
  const draft = prices.draft;
  const missing = draft?.missing.length ?? 0;

  return (
    <div ref={bar} className="sticky-bar" role="region" aria-label={t(`${B}.region`)}>
      <p className="sticky-bar__state" role="status" id="package-bar-state">
        {t(`${B}.states.${state.message}`, state.values ?? {})}
        {state.notice ? <> {t(`${B}.states.${state.notice.key}`, state.notice.values)}</> : null}
      </p>
      <div className="actions">
        {state.primary === 'publish' ? (
          <button type="button" className="btn" disabled={busy || runner.busy || prices.busy} onClick={() => void startPublish()}>{t(`${B}.publish`)}</button>
        ) : state.primary === 'open' ? openButton(true) : state.primary === 'none' ? null : (
          <button type="button" className="btn" aria-disabled="true" aria-describedby="package-bar-state" onClick={() => setMessage({ text: t(`${B}.nothingToPublish`), tone: 'info' })}>{t(`${B}.publish`)}</button>
        )}
        {state.secondary.includes('discard') ? (
          <ConfirmButton
            text={t(`${B}.discard`)} title={t(`${B}.discardTitle`)} body={t(`${B}.discardBody`)} className="btn btn--plain" disabled={busy || runner.busy}
            onConfirm={async () => {
              setMessage(null);
              if (changes.length > 0 && draft) {
                // Only the draft this page counted: read it again, and the API checks the version once more (409).
                const fresh = await api<{ version: number; status: string }>(`/admin/pricing/price-versions/${draft.id}`);
                const seen = draft.version;
                if (fresh.status !== 200 || (fresh.body as { version: number }).version !== seen || (fresh.body as { status: string }).status !== 'draft') {
                  await prices.reload();
                  setMessage({ text: t(`${B}.discardChanged`), tone: 'error' });
                  return;
                }
                let answered = 0;
                const r = await runner.run(async () => {
                  const res = await api(discardPath(draft.id, seen), { method: 'DELETE' });
                  answered = res.status;
                  return res;
                }, t(`${B}.discarded`));
                if (!r) {
                  if (answered === 409) {
                    runner.clear();
                    setMessage({ text: t(`${B}.discardChanged`), tone: 'error' });
                  }
                  await prices.reload();
                  return;
                }
              } else setMessage({ text: t(`${B}.discarded`), tone: 'info' });
              grid.reset();
              await prices.reload();
              onDone();
            }}
          />
        ) : null}
        {state.secondary.includes('open') ? openButton(false) : null}
        <details className="bar-menu" ref={menu}>
          <summary className="btn btn--plain">{t(`${B}.more`)}</summary>
          <ul className="bar-menu__list">
            <li>
              <button type="button" className="link-button" onClick={() => { if (menu.current) menu.current.open = false; onDuplicate(); }}>{t(`${B}.duplicate`)}</button>
            </li>
            <li><Link href={`/admin/packages/${packageId}/preview`}>{t(`${B}.preview`)}</Link></li>
            {prices.access === 'ok' ? <li><Link href={`/admin/packages/${packageId}/prices`}>{t(`${B}.history`)}</Link></li> : null}
          </ul>
        </details>
      </div>
      {runner.prompt}
      {runner.status}
      {message ? <Status message={message.text} tone={message.tone} /> : null}
      <ConfirmDialog
        data-mutation="price-publish-review"
        open={reviewing}
        title={changes.length === 1 ? t(`${B}.reviewTitleOne`) : t(`${B}.reviewTitle`, { count: changes.length })}
        confirmLabel={t(`${B}.publishNow`)}
        confirmDisabled={changes.length === 0 || missing > 0 || !draft}
        busy={runner.busy}
        onCancel={() => setReviewing(false)}
        onConfirm={() => void publishNow()}
      >
        {changes.length === 0 ? <p>{t(`${B}.nothingToPublish`)}</p> : <ChangeList changes={changes} labels={grid.labels} order={grid.cells} />}
        {missing > 0 ? (
          <MissingPrices
            count={missing} names={grid.missing ?? []}
            onGo={(cell) => { setReviewing(false); setFocusCell(cell); }}
          />
        ) : <p>{t(`${B}.reviewHelp`)}</p>}
      </ConfirmDialog>
    </div>
  );
}

/**
 * Task 19.fix-9: in the publish question, which prices are still missing, by name, and a real button that closes the
 * question and takes you to the first of them (publishing would be refused until they are filled in).
 */
export function MissingPrices({ count, names, onGo }: { count: number; names: readonly NamedPrice[]; onGo: (cell: string) => void }) {
  const first = names[0];
  return (
    <div className="notice stack" role="note" data-testid="missing-prices">
      <p>{count === 1 ? t(`${B}.missingOne`) : t(`${B}.missing`, { count })}{names.length > 0 ? <> {t('admin.catalogue.packages.editor.grid.stillToPrice')}</> : null}</p>
      {names.length > 0 ? <ul>{names.map((n) => <li key={n.cell}>{nameOf(n)}</li>)}</ul> : null}
      {first ? <p><button type="button" className="btn" onClick={() => onGo(first.cell)}>{t(`${B}.fillIn`, { name: first.label })}</button></p> : null}
    </div>
  );
}
