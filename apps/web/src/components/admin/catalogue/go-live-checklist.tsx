'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { api } from '@/lib/api-client';
import {
  goLiveLines, lineKey, namesForPackage, packageLines, packageStepHref, priceReadKey, remaining, saleStatusTruth, summaryOf, tripLines, type GoLiveLine, type LineAction, type LineState, type PriceNames, type RequestAction,
} from '@/lib/go-live';
import { cellLabels, missingPrices, readMissingReports, type NamedPrice } from '@/lib/package-editor-panel';
import { t } from '@/lib/i18n-admin';
import { newTripHref } from '@/lib/new-trip-panel';
import { purgeAfterSaleStatus, requestPricesRefresh } from '@/lib/prices-refresh-client';
import { Status } from '../../auth/field';
import { SectionCard, StatusBadge, type Tone } from '../kit';
import { PayLineView } from '../pay-readiness-panel';
import { catalogueError, useLoad } from './kit';
import { gridGroups, type GridPackage } from './price-grid';

/**
 * Task 19.5: the go-live read of an edition, for the checklist and the package page's sale-status sentence. Task 19.6: a
 * package page passes its own id, so the read includes it even when it is not among the first packages of the edition.
 */
export function useGoLive(editionId: string | null | undefined, packageId?: string) {
  return useLoad<GoLiveView>(editionId ? `/admin/catalogue/editions/${editionId}/go-live${packageId ? `?packageId=${encodeURIComponent(packageId)}` : ''}` : null);
}
export type GoLiveData = ReturnType<typeof useGoLive>;

/** The package with this id among those the session may see, or null. */
function findPackage(view: GoLiveView, id: string): GoLivePackageView | null {
  return view.packages?.find((p) => { return p.id === id; }) ?? null;
}

const TONE: Record<LineState, Tone> = { done: 'good', todo: 'attention', blocked: 'bad', hidden: 'neutral' };

// The three requests the checklist can send. Each is the same request, with the same body, that the race, edition and
// package pages send (mutations.registry.ts: all three are `safe`, and opening keeps its server-side readiness gate).
// After each, the public pages are purged as those pages do.
async function publishRace(view: GoLiveView) {
  const r = await api(`/admin/catalogue/races/${view.race.id}/status`, { method: 'POST', body: { status: 'published', version: view.race.version } });
  if (r.status >= 200 && r.status < 300) void requestPricesRefresh();
  return r;
}
async function announceEdition(view: GoLiveView) {
  const r = await api(`/admin/catalogue/editions/${view.edition.id}/status`, { method: 'POST', body: { status: 'announced', version: view.edition.version } });
  if (r.status >= 200 && r.status < 300) void requestPricesRefresh();
  return r;
}
async function openPackage(pkg: GoLivePackageView) {
  const r = await api(`/admin/catalogue/packages/${pkg.id}/sale-status`, { method: 'POST', body: { status: 'open', version: pkg.version } });
  purgeAfterSaleStatus(r.status);
  return r;
}

/** One line's button: a link, one of the three requests above, or (task 19.fix-9) a price on this page. */
export function GoLiveActionControl({ action, view, pkg, onDone, onPrice }: { action: LineAction; view: GoLiveView; pkg: GoLivePackageView | null; onDone: () => void; onPrice?: (cell: string | null) => void }) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (action.kind === 'link') {
    return action.href.startsWith('/races/')
      ? <a className="btn btn--secondary" href={action.href} target="_blank" rel="noopener">{t(action.label)}<span className="visually-hidden"> {t('admin.catalogue.goLive.newTab')}</span></a>
      : <Link className="btn btn--secondary" href={action.href}>{t(action.label, action.labelValues)}</Link>;
  }
  if (action.kind === 'price') {
    return <button type="button" className="btn btn--secondary" onClick={() => onPrice?.(action.cell)}>{t(action.label, action.labelValues)}</button>;
  }
  const run = async (request: RequestAction) => {
    setBusy(true);
    const r = request === 'publishRace' ? await publishRace(view) : request === 'announceEdition' ? await announceEdition(view) : await openPackage(pkg!);
    setBusy(false);
    setMessage(r.status >= 200 && r.status < 300 ? null : catalogueError(r));
    onDone();
  };
  return (
    <span className="action">
      <button type="button" className="btn" disabled={busy} onClick={() => void run(action.request)}>{t(action.label)}</button>
      <Status message={message} />
    </span>
  );
}

function LineItem({ line, view, pkg, onDone, onPrice }: { line: GoLiveLine; view: GoLiveView; pkg: GoLivePackageView | null; onDone: () => void; onPrice?: (cell: string | null) => void }) {
  return (
    <li className="go-live__line" data-line={line.key} data-state={line.state}>
      <span className="go-live__name">{t(`admin.catalogue.goLive.lines.${line.key}`)}</span>{' '}
      <StatusBadge tone={TONE[line.state]} label={t(`admin.catalogue.goLive.states.${line.state}`)} />{' '}
      {line.pay ? <PayLineView line={line.pay} /> : <span>{t(lineKey(line), line.values)}</span>}
      {line.action && line.state !== 'done' && !line.pay ? <> <GoLiveActionControl action={line.action} view={view} pkg={pkg} onDone={onDone} onPrice={onPrice} /></> : null}
      {line.action && line.state === 'done' && line.key === 'website' ? <> <GoLiveActionControl action={line.action} view={view} pkg={pkg} onDone={onDone} /></> : null}
      {line.key === 'website' && line.state === 'done' ? <p className="hint">{t('admin.catalogue.goLive.websiteDelay')}</p> : null}
    </li>
  );
}

/**
 * "What's left before this trip is on sale" (task 19.5). On the edition page (no `packageId`): the lines about the trip,
 * then the lines of each package. On a package page: the twelve lines for that package. Each line is ✓, "To do", "Blocked"
 * or "Not visible to you", with one button that does it or takes you to where it is done.
 */
export function GoLiveChecklist({ goLive, packageId, onChanged, wizardLink = true, prices }: {
  goLive: GoLiveData;
  packageId?: string;
  onChanged?: () => void;
  wizardLink?: boolean;
  /**
   * Task 19.fix-9: on a page that holds the package's prices (package page, assistant), the prices the API says are
   * missing, by name, and where its button takes you (focus on that price; null: the grid).
   */
  prices?: { missing: readonly NamedPrice[] | null; onGo: (cell: string | null) => void; canFill: boolean };
}) {
  const { data: view, error, reload } = goLive;
  const edition = useEditionPriceNames(packageId ? null : view);
  const done = () => {
    void reload();
    onChanged?.();
  };
  const title = t('admin.catalogue.goLive.title');
  if (!view) {
    return (
      <SectionCard id="go-live" title={title}>
        {error ? <Status message={t('admin.catalogue.goLive.loadError')} /> : <p role="status">{t('admin.common.loading')}</p>}
      </SectionCard>
    );
  }
  if (packageId) {
    const pkg = findPackage(view, packageId);
    // Task 19.6 (19.5 review): the read can see packages but not this one (deleted meanwhile, or not readable): say so,
    // never "This edition has no package yet", and show only the lines about the trip.
    if (!pkg && view.packages !== null) {
      const trip = tripLines(view);
      return (
        <SectionCard id="go-live" title={title} help={summary(trip, view)}>
          <p role="note">{t('admin.catalogue.goLive.packageNotListed')}</p>
          <ol className="go-live stack">{trip.map((l) => <LineItem key={l.key} line={l} view={view} pkg={null} onDone={done} />)}</ol>
        </SectionCard>
      );
    }
    // On the package page, step 7 below already has the "Open for booking" button (with its list of what is missing):
    // the line takes you there instead of showing a second button with the same name.
    const names: PriceNames | undefined = prices ? { missing: prices.missing, inPlace: true, canFill: prices.canFill } : undefined;
    const lines = goLiveLines(view, pkg, names).map((l) => {
      return l.action?.kind === 'request' && l.action.request === 'openPackage' && pkg ? { ...l, action: { kind: 'link' as const, href: packageStepHref(pkg.id, 'publish'), label: 'admin.catalogue.goLive.actions.openPublishStep' } } : l;
    });
    return (
      <SectionCard id="go-live" title={title} help={summary(lines)}>
        <ol className="go-live stack">{lines.map((l) => <LineItem key={l.key} line={l} view={view} pkg={pkg} onDone={done} onPrice={prices?.onGo} />)}</ol>
        {wizardLink && pkg && remaining(lines) > 0 ? <ResumeLink href={newTripHref({ package: pkg.id })} /> : null}
      </SectionCard>
    );
  }
  const packages = view.packages ?? [];
  const trip = tripLines(view);
  const groups = view.packages !== null && packages.length === 0 ? [null] : view.packages === null ? [null] : packages;
  // Names only for a package whose "Prices" line the API still says is to do (never left over from an earlier read).
  const namesFor = (p: GoLivePackageView | null): PriceNames | undefined => (p ? namesForPackage(p, edition.names, edition.canFill) : undefined);
  const all = [...trip, ...groups.flatMap((p) => { return packageLines(view, p, namesFor(p)); })];
  return (
    <SectionCard id="go-live" title={title} help={summary(all, view)}>
      {packagesCut(view) ? (
        <p role="note">{t('admin.catalogue.goLive.packagesCut', { count: view.packages?.length ?? 0, number: view.packagesTotal ?? 0 })}</p>
      ) : null}
      <h3 id="go-live-trip">{t('admin.catalogue.goLive.tripHeading')}</h3>
      <ul aria-labelledby="go-live-trip" className="go-live stack">{trip.map((l) => <LineItem key={l.key} line={l} view={view} pkg={null} onDone={done} />)}</ul>
      {groups.map((p) => (
        <div key={p?.id ?? 'none'} className="stack">
          <h3 id={`go-live-pkg-${p?.id ?? 'none'}`}>
            {p ? <Link className="link-block" href={`/admin/packages/${p.id}`}>{p.name || p.slug}</Link> : t(view.packages === null ? 'admin.catalogue.goLive.packagesHeading' : 'admin.catalogue.goLive.noPackageHeading')}
          </h3>
          <ul aria-labelledby={`go-live-pkg-${p?.id ?? 'none'}`} className="go-live stack">
            {packageLines(view, p, namesFor(p)).map((l) => <LineItem key={l.key} line={l} view={view} pkg={p} onDone={done} />)}
          </ul>
        </div>
      ))}
      {wizardLink && view.packages !== null && packages.length <= 1 && remaining(all) > 0 ? <ResumeLink href={newTripHref(packages[0] ? { package: packages[0].id } : { edition: view.edition.id })} /> : null}
    </SectionCard>
  );
}

/**
 * Task 19.fix-9: on the edition page, which prices each package still lacks, by name. Only when the API says this session
 * may read prices, only for packages whose "Prices" line is not done (the list shows at most 20), at most 4 packages read
 * at a time, with the package page's own reads (only GETs). Read again after every reload of the list (a price completed
 * in another tab is seen then), still only for those; after a refusal (403) nothing more is read. A package whose reads fail
 * keeps the general wording. `canFill`: the session may change prices (else the line has no "Fill in").
 */
function useEditionPriceNames(view: GoLiveView | null | undefined): { names: Readonly<Record<string, readonly NamedPrice[] | null>>; canFill: boolean } {
  const [names, setNames] = useState<Readonly<Record<string, readonly NamedPrice[] | null>>>({});
  const forbidden = useRef({ forbidden: false });
  const readable = view ? view.visibility.pricing !== false : false;
  const { data: session } = useLoad<{ isOwner?: boolean; permissions?: string[] }>(view && readable ? '/auth/staff/session' : null);
  const canFill = session?.isOwner === true || (session?.permissions ?? []).includes('pricing.priceVersion.manage');
  const { key, ids: pending } = priceReadKey(view);
  const ids = useRef<string[]>([]);
  ids.current = pending;
  useEffect(() => {
    const wanted = key === '' ? [] : ids.current;
    if (wanted.length === 0 || forbidden.current.forbidden) {
      setNames({});
      return;
    }
    let live = true;
    // A 403 stops the reads not yet started at once; leaving the page (or a newer read) stops them too.
    void readMissingReports(api, wanted, 4, forbidden.current, () => !live).then((reports) => {
      if (!live) return;
      setNames(Object.fromEntries(wanted.map((id, i) => {
        const r = reports[i];
        if (!r) return [id, null];
        const priced = r.pkg as unknown as GridPackage;
        return [id, missingPrices(r.missing, cellLabels(priced), gridGroups(priced).cells)];
      })));
    });
    return () => { live = false; };
    // `view` changes only when the list is read again: the names are read again with it (review 19.fix-9, round 2).
  }, [key, view]);
  return { names, canFill };
}

/** Task 19.9: the same trip in the "New trip" assistant, which walks through what is left step by step. */
function ResumeLink({ href }: { href: string }) {
  return <p><Link className="link-block" href={href}>{t('admin.newTrip.resume')}</Link></p>;
}

/** The API left some packages out (more than its limit). */
function packagesCut(view: GoLiveView): boolean {
  return view.packages !== null && view.packagesTotal !== null && view.packagesTotal > view.packages.length;
}

const summary = (lines: readonly GoLiveLine[], view?: GoLiveView) => {
  const s = summaryOf(lines, view);
  return t(s.key, s.values);
};

/**
 * The package page's sale-status sentence, made truthful (B-flows friction 2): when the website does not show the package
 * this says why, with the button that fixes it, instead of "shown on the website". Null while loading or when it is shown.
 */
export function SaleStatusTruth({ goLive, packageId, onChanged }: { goLive: GoLiveData; packageId: string; onChanged?: () => void }) {
  const view = goLive.data;
  const pkg = (view ? findPackage(view, packageId) : null);
  if (!view || !pkg) return null;
  const truth = saleStatusTruth(view, pkg);
  if (!truth) return null;
  return (
    <p className="notice" role="note">
      {t(truth.text)}
      {truth.action ? <> <GoLiveActionControl action={truth.action} view={view} pkg={pkg} onDone={() => { void goLive.reload(); onChanged?.(); }} /></> : null}
    </p>
  );
}

/** True while the go-live read is known and says the package is hidden (the sale-status help must not claim otherwise). */
export function packageHidden(goLive: GoLiveData, packageId: string): boolean | null {
  const view = goLive.data;
  const pkg = (view ? findPackage(view, packageId) : null);
  if (!view || !pkg) return null;
  return saleStatusTruth(view, pkg) !== null;
}

/**
 * The help of the package page's sale-status step (task 19.5): the usual sentence only once the go-live read confirms the
 * website shows the package; until then a sentence that says nothing about the website; when hidden, why and the fix.
 */
export function saleStatusHelp(goLive: GoLiveData, packageId: string, saleStatus: string, onChanged?: () => void): ReactNode | undefined {
  const hidden = packageHidden(goLive, packageId);
  if (hidden === false) return undefined;
  return (
    <>
      <p>{t(`admin.catalogue.goLive.salePlain.${saleStatus}`)}</p>
      {hidden ? <SaleStatusTruth goLive={goLive} packageId={packageId} onChanged={onChanged} /> : null}
    </>
  );
}
