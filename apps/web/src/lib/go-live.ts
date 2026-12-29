// Task 19.5 (plan docs/plans/19.5.md): "What's left before this trip is on sale". Pure: it turns what
// GET /admin/catalogue/editions/:id/go-live reports into the twelve lines of docs/research/admin-audit/B-flows.md, each with
// its state and the one thing to do. Nothing about prices is worked out here: only the API's flags are read.
import type { GoLiveHiddenReason, GoLivePackageView, GoLiveView, PackageSetupStep } from '@mt/shared';
import { MISSING_PRICE_FRAGMENT, namesOf, priceCellId, type NamedPrice } from './package-editor-panel';
import { payReadinessLine, type PayLine } from './pay-readiness-panel';

export type LineKey =
  | 'race' | 'package' | 'entries' | 'hotels' | 'extras' | 'prices' | 'deposit'
  | 'racePublished' | 'editionShown' | 'payments' | 'open' | 'website';
/** The twelve lines, in the order B-flows gives them. */
export const LINE_ORDER: readonly LineKey[] = ['race', 'package', 'entries', 'hotels', 'extras', 'prices', 'deposit', 'racePublished', 'editionShown', 'payments', 'open', 'website'];
/** Lines about the trip as a whole; the others are about one package. */
export const TRIP_LINES: readonly LineKey[] = ['race', 'racePublished', 'editionShown', 'payments'];
export const PACKAGE_LINES: readonly LineKey[] = LINE_ORDER.filter((k) => !TRIP_LINES.includes(k));

/** `hidden`: the session may not read what this line needs, so it says so instead of a ✓ it cannot know. */
export type LineState = 'done' | 'todo' | 'blocked' | 'hidden';
/** A button that sends one of the existing requests (same classification as where it is sent today). */
export type RequestAction = 'publishRace' | 'announceEdition' | 'openPackage';
export type LineAction =
  | { kind: 'link'; href: string; label: string; labelValues?: Record<string, string> }
  | { kind: 'request'; request: RequestAction; label: string }
  /** Task 19.fix-9: a price on this same page (package page, or step 5 of the assistant); `cell` null: the grid itself. */
  | { kind: 'price'; cell: string | null; label: string; labelValues?: Record<string, string> };

/**
 * Task 19.fix-9: what the page knows about the prices that are missing. `missing`: by name, from the API's report (null
 * when it was not read or could not be). `inPlace`: the grid is on this page or in this assistant, so the line's button
 * moves focus there instead of linking away.
 */
export interface PriceNames {
  missing: readonly NamedPrice[] | null;
  inPlace: boolean;
  /**
   * The session may change prices. Without it the names are said as text, with no "Fill in": on the page itself nothing
   * to press, from elsewhere a plain link to the package's prices (review 19.fix-9 of the code, minor 4).
   */
  canFill: boolean;
}

export interface GoLiveLine {
  key: LineKey;
  state: LineState;
  /** Message key under admin.catalogue.goLive.text, with its values. */
  text: string;
  values?: Record<string, string | number>;
  action?: LineAction;
  /** Task 20.2: the payments line only, "Can customers pay?" with what to fix. */
  pay?: PayLine;
}

/** Why a package is not on the website, as the API reports it (the public catalogue's own rule). */
export type HiddenReason = GoLiveHiddenReason;

/** The setup step anchors of the package page (package-setup.tsx `stepAnchor`), kept in step with it by a test. */
export const packageStepHref = (packageId: string, step: PackageSetupStep) => `/admin/packages/${packageId}#${step === 'extras' ? 'package-extras-title' : `package-step-${step}-title`}`;
export const raceHref = (view: Pick<GoLiveView, 'race'>, anchor?: string) => `/admin/races/${view.race.id}${anchor ? `#${anchor}` : ''}`;
export const publicRaceHref = (view: Pick<GoLiveView, 'race'>) => `/races/${view.race.slug}`;
export const TERMS_HREF = '/admin/content/pages';
export const GATEWAYS_HREF = '/admin/gateways';
export const NEW_PACKAGE_HREF = '#edition-packages-title';

const L = (label: string) => `admin.catalogue.goLive.actions.${label}`;

/** Why the website does not show this package, or null: read from the API, never decided here. */
export const hiddenReason = (pkg: Pick<GoLivePackageView, 'hiddenReason'>): HiddenReason | null => pkg.hiddenReason;

/** The action that removes a hidden reason, when this session may take it. */
function reasonAction(view: GoLiveView, reason: HiddenReason, pkg: GoLivePackageView | null): LineAction | undefined {
  if (reason === 'raceDraft') return view.can.publishRace ? { kind: 'request', request: 'publishRace', label: L('publishRace') } : { kind: 'link', href: raceHref(view, 'race-status-title'), label: L('openRace') };
  if (reason === 'editionDraft') return view.can.announceEdition ? { kind: 'request', request: 'announceEdition', label: L('announceEdition') } : undefined;
  if (reason === 'raceArchived') return { kind: 'link', href: raceHref(view, 'race-status-title'), label: L('openRace') };
  if (reason === 'packageDraft' && pkg) return { kind: 'link', href: packageStepHref(pkg.id, 'publish'), label: L('openPublishStep') };
  return undefined;
}

function raceLine(view: GoLiveView): GoLiveLine {
  if (view.race.isDemo) return { key: 'race', state: 'blocked', text: 'raceDemo' };
  if (view.race.status === 'archived') return { key: 'race', state: 'blocked', text: 'raceArchived', action: { kind: 'link', href: raceHref(view, 'race-status-title'), label: L('openRace') } };
  if (view.race.distanceCount === 0) return { key: 'race', state: 'todo', text: 'raceNoDistance', action: { kind: 'link', href: raceHref(view, 'race-distances-title'), label: L('addDistance') } };
  return { key: 'race', state: 'done', text: 'raceDone', values: { count: view.race.distanceCount } };
}

function racePublishedLine(view: GoLiveView): GoLiveLine {
  if (view.race.isDemo) return { key: 'racePublished', state: 'blocked', text: 'raceDemo' };
  if (view.race.status === 'published') return { key: 'racePublished', state: 'done', text: 'racePublished' };
  if (view.race.status === 'archived') return { key: 'racePublished', state: 'blocked', text: 'raceArchived', action: reasonAction(view, 'raceArchived', null) };
  return { key: 'racePublished', state: 'todo', text: 'raceDraft', action: reasonAction(view, 'raceDraft', null) };
}

function editionShownLine(view: GoLiveView): GoLiveLine {
  const s = view.edition.status;
  if (s === 'announced' || s === 'active') return { key: 'editionShown', state: 'done', text: 'editionShown' };
  if (s === 'draft') return { key: 'editionShown', state: 'todo', text: 'editionDraft', action: reasonAction(view, 'editionDraft', null) };
  return { key: 'editionShown', state: 'blocked', text: s === 'completed' ? 'editionCompleted' : 'editionCancelled' };
}

/**
 * Task 20.2 (plan 20.2, section 1): "Can customers pay?" is one line, built by lib/pay-readiness.ts from the API's
 * `payReadiness` (null without payments read) and the public terms fact, for the currencies of the package (or of the
 * edition's packages). Its `text` is the line's own full message key; `pay` carries the things to fix, each with its link.
 */
function paymentsLine(view: GoLiveView, currencies: readonly string[]): GoLiveLine {
  const pay = payReadinessLine(view.payReadiness, view.termsPublished, currencies);
  const first = pay.items[0];
  const action: LineAction | undefined = first
    ? { kind: 'link', href: first.href, label: L(first.code === 'terms_unpublished' ? 'publishTerms' : 'setUpPayment') }
    : undefined;
  return { key: 'payments', state: pay.state, text: pay.key, ...(pay.values ? { values: pay.values } : {}), ...(action ? { action } : {}), pay };
}

/** A line's message key: the checklist's own, or (the payments line) the full key of "Can customers pay?". */
export const lineKey = (line: Pick<GoLiveLine, 'text'>): string =>
  line.text.startsWith('admin.') ? line.text : `admin.catalogue.goLive.text.${line.text}`;

/** A line built from one step of the package's readiness (the API's own check). */
function stepLine(key: LineKey, step: PackageSetupStep, pkg: GoLivePackageView): GoLiveLine {
  const s = pkg.steps[step];
  const go: LineAction = { kind: 'link', href: packageStepHref(pkg.id, step), label: L(`step.${step}`) };
  if (s === 'todo') return { key, state: 'todo', text: `${key}Todo`, action: go };
  if (s === 'not_needed') return { key, state: 'done', text: `${key}NotNeeded` };
  return { key, state: 'done', text: `${key}Done` };
}

/** The package page with focus on one price (`#grid-…`), or on the first missing one (`#grid-missing`). */
export const packagePriceHref = (packageId: string, cell: string | null): string => `/admin/packages/${packageId}#${cell ? priceCellId(cell) : MISSING_PRICE_FRAGMENT}`;

/**
 * The "Prices" line. Its state comes from the API (`steps.prices`, `pricesDraftDiffers`). Task 19.fix-9: when the page knows
 * which prices are missing (the API's report on the draft or the prices in force), the line names them and its button
 * takes you to the first one, whatever the API's step says, because publishing would be refused until they are filled in.
 * With no names known, the texts are as before; the button stays in the assistant (`inPlace`) or opens the package page
 * on the first missing price.
 */
export function pricesLine(pkg: GoLivePackageView, names?: PriceNames): GoLiveLine {
  const named = names?.missing ?? [];
  const first = named[0];
  if (first) {
    const label = L('fillIn');
    const labelValues = { name: first.label };
    const fill: LineAction | undefined = names?.canFill
      ? (names.inPlace ? { kind: 'price', cell: first.cell, label, labelValues } : { kind: 'link', href: packagePriceHref(pkg.id, first.cell), label, labelValues })
      : (names?.inPlace ? undefined : { kind: 'link', href: packagePriceHref(pkg.id, null), label: L('step.prices') });
    return { key: 'prices', state: 'todo', text: named.length === 1 ? 'pricesMissingNamedOne' : 'pricesMissingNamed', values: { count: named.length, names: namesOf(named) }, ...(fill ? { action: fill } : {}) };
  }
  const go: LineAction = names?.inPlace ? { kind: 'price', cell: null, label: L('step.prices') } : { kind: 'link', href: packagePriceHref(pkg.id, null), label: L('step.prices') };
  if (pkg.steps.prices === 'todo') return { key: 'prices', state: 'todo', text: 'pricesTodo', action: go };
  if (pkg.pricesDraftDiffers === true) return { key: 'prices', state: 'todo', text: 'pricesNotPublished', action: go };
  return { key: 'prices', state: 'done', text: pkg.pricesDraftDiffers === null ? 'pricesDoneDraftHidden' : 'pricesDone' };
}

/** True when the "Prices" line is not done by the API's own facts (the edition page reads names only for these). */
export const pricesTodo = (pkg: GoLivePackageView): boolean => pkg.steps.prices === 'todo' || pkg.pricesDraftDiffers === true;

/**
 * The packages whose missing prices the edition page reads, as a key that changes only when that set or their price state
 * changes (not on every reload of the same facts). Empty when the API says this session cannot read prices.
 */
export function priceReadKey(view: Pick<GoLiveView, 'packages' | 'visibility'> | null | undefined): { key: string; ids: string[] } {
  if (!view || view.visibility.pricing === false) return { key: '', ids: [] };
  const todo = (view.packages ?? []).filter(pricesTodo);
  return { key: todo.map((p) => `${p.id}:${p.steps.prices}:${String(p.pricesDraftDiffers)}`).join('|'), ids: todo.map((p) => p.id) };
}

/** The names the edition page gives a package's "Prices" line: only while the API still says that line is to do. */
export function namesForPackage(pkg: GoLivePackageView, names: Readonly<Record<string, readonly NamedPrice[] | null>>, canFill: boolean): PriceNames {
  return { missing: pricesTodo(pkg) ? names[pkg.id] ?? null : null, inPlace: false, canFill };
}

/** Task 21.4: the API says the package's edition is called off or completed, so it cannot sell. */
const editionClosed = (pkg: Pick<GoLivePackageView, 'missing'>): boolean => pkg.missing.some((m) => m.code === 'edition_closed');

function openLine(view: GoLiveView, pkg: GoLivePackageView): GoLiveLine {
  if (editionClosed(pkg)) return { key: 'open', state: 'blocked', text: 'openEditionClosed' };
  const reason = hiddenReason(pkg);
  // Step "publish" is done while the package is on sale (open, waitlist or sold out), as the API's readiness says.
  if (pkg.steps.publish === 'done') {
    if (reason === null) return { key: 'open', state: 'done', text: 'openVisible', values: { status: pkg.saleStatus } };
    // On sale for the API, but nobody can see it: never say it is on the website.
    return { key: 'open', state: 'blocked', text: `openHidden.${reason}`, action: reasonAction(view, reason, pkg) };
  }
  if (pkg.canOpenNow) {
    return {
      key: 'open', state: 'todo', text: 'openReady',
      action: view.can.openPackage ? { kind: 'request', request: 'openPackage', label: L('openPackage') } : { kind: 'link', href: packageStepHref(pkg.id, 'publish'), label: L('openPublishStep') },
    };
  }
  return { key: 'open', state: 'blocked', text: pkg.ready ? 'openNotFromStatus' : 'openNotReady', action: { kind: 'link', href: packageStepHref(pkg.id, 'publish'), label: L('openPublishStep') } };
}

function websiteLine(view: GoLiveView, pkg: GoLivePackageView): GoLiveLine {
  const reason = hiddenReason(pkg);
  if (reason === null) return { key: 'website', state: 'done', text: 'websiteVisible', action: { kind: 'link', href: publicRaceHref(view), label: L('seeWebsite') } };
  return { key: 'website', state: 'blocked', text: `websiteHidden.${reason}` };
}

/** The lines about one package, or the "no package yet" lines when there is none (or the session cannot see them). */
export function packageLines(view: GoLiveView, pkg: GoLivePackageView | null, names?: PriceNames): GoLiveLine[] {
  if (view.packages === null) return PACKAGE_LINES.map((key) => ({ key, state: 'hidden', text: 'packagesHidden' }));
  if (!pkg) {
    return PACKAGE_LINES.map((key) => key === 'package'
      ? { key, state: 'todo', text: 'packageMissing', action: { kind: 'link', href: NEW_PACKAGE_HREF, label: L('addPackage') } }
      : { key, state: 'blocked', text: 'needsPackage' });
  }
  return [
    stepLine('package', 'details', pkg),
    stepLine('entries', 'entries', pkg),
    stepLine('hotels', 'hotels', pkg),
    { key: 'extras', state: 'done', text: pkg.extrasCount === 0 ? 'extrasNone' : 'extrasSome', values: { count: pkg.extrasCount }, action: { kind: 'link', href: packageStepHref(pkg.id, 'extras'), label: L('step.extras') } },
    pricesLine(pkg, names),
    stepLine('deposit', 'deposit', pkg),
    openLine(view, pkg),
    websiteLine(view, pkg),
  ];
}

/** The lines about the whole trip. With a package given, "Customers can pay" looks at that package's currency only. */
export function tripLines(view: GoLiveView, pkg?: GoLivePackageView | null): GoLiveLine[] {
  const currencies = pkg ? [pkg.currency] : (view.packages ?? []).map((p) => p.currency);
  return [raceLine(view), racePublishedLine(view), editionShownLine(view), paymentsLine(view, currencies)];
}

/** All twelve lines for one package (or for "no package yet"), in B-flows order. */
export function goLiveLines(view: GoLiveView, pkg: GoLivePackageView | null, names?: PriceNames): GoLiveLine[] {
  const all = [...tripLines(view, pkg), ...packageLines(view, pkg, names)];
  return LINE_ORDER.map((k) => all.find((l) => l.key === k)!);
}

/** How many lines are not done yet, and how many the session cannot see (those are never counted as done). */
export const remaining = (lines: readonly GoLiveLine[]) => lines.filter((l) => l.state === 'todo' || l.state === 'blocked').length;
export const hiddenCount = (lines: readonly GoLiveLine[]) => lines.filter((l) => l.state === 'hidden').length;

/**
 * The checklist's one-line summary, as a message key and values. "Everything is done" only when every line is done:
 * a line the session cannot see, or a package left out by the API's limit, means it cannot say so (review 19.5, round 1).
 */
export function summaryOf(lines: readonly GoLiveLine[], view?: Pick<GoLiveView, 'packages' | 'packagesTotal'>): { key: string; values?: Record<string, number> } {
  const left = remaining(lines);
  const hidden = hiddenCount(lines);
  const cut = view && view.packages && view.packagesTotal !== null && view.packagesTotal > view.packages.length;
  if (hidden > 0) return { key: left === 0 ? 'admin.catalogue.goLive.noneLeftSomeHidden' : 'admin.catalogue.goLive.leftSomeHidden', values: { count: left, hidden } };
  if (left > 0) return { key: 'admin.catalogue.goLive.left', values: { count: left } };
  if (cut) return { key: 'admin.catalogue.goLive.noneLeftInShown' };
  return { key: 'admin.catalogue.goLive.allDone' };
}

/**
 * The truthful sentence for the package page's sale status (B-flows friction 2): null when the website shows the package
 * as its status says, else why it is hidden and the button that fixes it.
 */
export function saleStatusTruth(view: GoLiveView, pkg: GoLivePackageView): { text: string; action?: LineAction } | null {
  if (pkg.saleStatus === 'draft') return null; // the draft sentence already says "hidden"
  const reason = hiddenReason(pkg);
  if (reason === null) return editionClosed(pkg) && pkg.saleStatus !== 'closed' ? { text: 'admin.catalogue.goLive.text.openEditionClosed' } : null;
  return { text: `admin.catalogue.goLive.text.saleHidden.${reason}`, action: reasonAction(view, reason, pkg) };
}
