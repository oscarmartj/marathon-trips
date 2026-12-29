import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { stepAnchor } from '@/components/admin/catalogue/package-setup';
import { t } from '@/lib/i18n-admin';
import { nobodyCanPay, readiness } from './pay-readiness.fixtures';
import { LINE_ORDER, lineKey, summaryOf, goLiveLines, hiddenReason, namesForPackage, packageLines, packagePriceHref, packageStepHref, priceReadKey, pricesLine, pricesTodo, remaining, saleStatusTruth, tripLines, type GoLiveLine, type LineKey, type LineState } from './go-live';

// Task 19.5 (plan docs/plans/19.5.md): every line of the go-live checklist in each state it can take, from what the API
// reports. The browser only reads flags; it never works out a price.

const pkg = (over: Partial<GoLivePackageView> = {}): GoLivePackageView => ({
  id: 'p1', slug: 'race-weekend', name: 'Race weekend', currency: 'AUD', saleStatus: 'draft', version: 3, extrasCount: 1,
  ready: true, canOpenNow: true, missing: [],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' },
  pricesDraftDiffers: false, publiclyVisible: false, hiddenReason: 'raceDraft', ...over,
});
const rawView = (over: Partial<GoLiveView> = {}, packages: GoLivePackageView[] | null = [pkg()]): GoLiveView => ({
  race: { id: 'r1', slug: 'gold-coast', name: 'Gold Coast Marathon', status: 'published', version: 4, isDemo: false, distanceCount: 1 },
  edition: { id: 'e1', year: 2027, status: 'announced', version: 2 },
  termsPublished: true,
  payReadiness: [readiness()],
  packages, packagesTotal: packages ? packages.length : null, packageLimit: 20,
  visibility: { packages: packages !== null, pricing: true, payments: true },
  can: { publishRace: true, announceEdition: true, openPackage: true },
  ...over,
});

// Fixture only: what the API reports about visibility and the publish step for a package in this view (the API's rule is
// tested against the public catalogue in apps/api/test/modules/dashboard/go-live.test.ts).
const fixtureFacts = (v: Pick<GoLiveView, 'race' | 'edition'>, p: GoLivePackageView): GoLivePackageView => {
  const reason = v.race.isDemo ? 'demo' : v.race.status === 'archived' ? 'raceArchived' : v.race.status !== 'published' ? 'raceDraft'
    : v.edition.status === 'draft' ? 'editionDraft' : ['draft'].includes(p.saleStatus) ? 'packageDraft' : null;
  const onSale = ['open', 'waitlist', 'sold_out'].includes(p.saleStatus);
  return { ...p, publiclyVisible: reason === null, hiddenReason: reason, steps: { ...p.steps, publish: onSale ? 'done' : 'todo' } };
};
const view = (over: Partial<GoLiveView> = {}, packages: GoLivePackageView[] | null = [pkg()]): GoLiveView => {
  const v = rawView(over, packages);
  return { ...v, packagesTotal: over.packagesTotal ?? v.packagesTotal, packages: v.packages ? v.packages.map((p) => fixtureFacts(v, p)) : null };
};
const live = (v: GoLiveView, p: GoLivePackageView | null = v.packages?.[0] ?? null) => goLiveLines(v, p);
const line = (lines: GoLiveLine[], key: LineKey) => lines.find((l) => l.key === key)!;
const race = (over: Partial<GoLiveView['race']>) => ({ ...view().race, ...over });
const edition = (over: Partial<GoLiveView['edition']>) => ({ ...view().edition, ...over });
const steps = (over: Partial<GoLivePackageView['steps']>) => ({ ...pkg().steps, ...over });

/** [line, case, view, package (default: the view's first), state, text] */
const rows: Array<[LineKey, string, GoLiveView, GoLivePackageView | null | undefined, LineState, string]> = [
  ['race', 'details and a distance', view(), undefined, 'done', 'raceDone'],
  ['race', 'no distance', view({ race: race({ distanceCount: 0 }) }), undefined, 'todo', 'raceNoDistance'],
  ['race', 'demo data', view({ race: race({ isDemo: true }) }), undefined, 'blocked', 'raceDemo'],
  ['race', 'archived', view({ race: race({ status: 'archived' }) }), undefined, 'blocked', 'raceArchived'],
  ['package', 'details done', view(), undefined, 'done', 'packageDone'],
  ['package', 'who can book missing', view({}, [pkg({ steps: steps({ details: 'todo' }) })]), undefined, 'todo', 'packageTodo'],
  ['package', 'no package', view({}, []), null, 'todo', 'packageMissing'],
  ['package', 'packages not readable', view({}, null), null, 'hidden', 'packagesHidden'],
  ['entries', 'done', view(), undefined, 'done', 'entriesDone'],
  ['entries', 'not needed', view({}, [pkg({ steps: steps({ entries: 'not_needed' }) })]), undefined, 'done', 'entriesNotNeeded'],
  ['entries', 'missing', view({}, [pkg({ steps: steps({ entries: 'todo' }) })]), undefined, 'todo', 'entriesTodo'],
  ['entries', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['entries', 'not readable', view({}, null), null, 'hidden', 'packagesHidden'],
  ['hotels', 'done', view(), undefined, 'done', 'hotelsDone'],
  ['hotels', 'missing', view({}, [pkg({ steps: steps({ hotels: 'todo' }) })]), undefined, 'todo', 'hotelsTodo'],
  ['hotels', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['extras', 'some', view(), undefined, 'done', 'extrasSome'],
  ['extras', 'none (optional)', view({}, [pkg({ extrasCount: 0 })]), undefined, 'done', 'extrasNone'],
  ['extras', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['extras', 'not readable', view({}, null), null, 'hidden', 'packagesHidden'],
  ['prices', 'complete and published', view(), undefined, 'done', 'pricesDone'],
  ['prices', 'changes not published', view({}, [pkg({ pricesDraftDiffers: true })]), undefined, 'todo', 'pricesNotPublished'],
  ['prices', 'drafts not readable', view({}, [pkg({ pricesDraftDiffers: null })]), undefined, 'done', 'pricesDoneDraftHidden'],
  ['prices', 'missing', view({}, [pkg({ steps: steps({ prices: 'todo' }), pricesDraftDiffers: true })]), undefined, 'todo', 'pricesTodo'],
  ['prices', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['deposit', 'done', view(), undefined, 'done', 'depositDone'],
  ['deposit', 'missing', view({}, [pkg({ steps: steps({ deposit: 'todo' }) })]), undefined, 'todo', 'depositTodo'],
  ['deposit', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['racePublished', 'published', view(), undefined, 'done', 'racePublished'],
  ['racePublished', 'draft', view({ race: race({ status: 'draft' }) }), undefined, 'todo', 'raceDraft'],
  ['racePublished', 'archived', view({ race: race({ status: 'archived' }) }), undefined, 'blocked', 'raceArchived'],
  ['racePublished', 'demo', view({ race: race({ isDemo: true }) }), undefined, 'blocked', 'raceDemo'],
  ['editionShown', 'announced', view(), undefined, 'done', 'editionShown'],
  ['editionShown', 'active', view({ edition: edition({ status: 'active' }) }), undefined, 'done', 'editionShown'],
  ['editionShown', 'draft', view({ edition: edition({ status: 'draft' }) }), undefined, 'todo', 'editionDraft'],
  ['editionShown', 'completed', view({ edition: edition({ status: 'completed' }) }), undefined, 'blocked', 'editionCompleted'],
  ['editionShown', 'cancelled', view({ edition: edition({ status: 'cancelled' }) }), undefined, 'blocked', 'editionCancelled'],
  // Task 20.2: "Can customers pay?" is the line of lib/pay-readiness.ts, its text the full key of its summary.
  ['payments', 'terms and a way to pay (test mode)', view(), undefined, 'done', 'admin.payReadiness.summary.testOnly'],
  ['payments', 'no terms', view({ termsPublished: false }), undefined, 'todo', 'admin.payReadiness.summary.nobody'],
  ['payments', 'no way to pay', view({ payReadiness: [nobodyCanPay()] }), undefined, 'todo', 'admin.payReadiness.summary.nobody'],
  ['payments', 'neither', view({ termsPublished: false, payReadiness: [nobodyCanPay()] }), undefined, 'todo', 'admin.payReadiness.summary.nobody'],
  ['payments', 'payments not readable, terms published', view({ payReadiness: null }), undefined, 'hidden', 'admin.payReadiness.summary.hidden'],
  ['payments', 'payments not readable, no terms', view({ payReadiness: null, termsPublished: false }), undefined, 'todo', 'admin.payReadiness.summary.hidden'],
  ['payments', 'another currency lacks a way to pay', view({ payReadiness: [readiness(), nobodyCanPay('NZD')] }), undefined, 'done', 'admin.payReadiness.summary.testOnly'],
  ['open', 'open and shown', view({}, [pkg({ saleStatus: 'open' })]), undefined, 'done', 'openVisible'],
  ['open', 'ready, not open', view(), undefined, 'todo', 'openReady'],
  ['open', 'the edition is called off or completed (task 21.4)', view({ edition: edition({ status: 'cancelled' }) }, [pkg({ saleStatus: 'open', ready: false, canOpenNow: false, missing: [{ code: 'edition_closed', step: 'publish', message: 'x' }] })]), undefined, 'blocked', 'openEditionClosed'],
  ['open', 'not ready', view({}, [pkg({ ready: false, canOpenNow: false, steps: steps({ deposit: 'todo' }) })]), undefined, 'blocked', 'openNotReady'],
  ['open', 'open but the race is a draft', view({ race: race({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]), undefined, 'blocked', 'openHidden.raceDraft'],
  ['open', 'open but the edition is hidden', view({ edition: edition({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]), undefined, 'blocked', 'openHidden.editionDraft'],
  ['open', 'open but demo', view({ race: race({ isDemo: true }) }, [pkg({ saleStatus: 'open' })]), undefined, 'blocked', 'openHidden.demo'],
  ['open', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['website', 'shown', view({}, [pkg({ saleStatus: 'open' })]), undefined, 'done', 'websiteVisible'],
  ['website', 'coming soon is shown too', view({}, [pkg({ saleStatus: 'coming_soon' })]), undefined, 'done', 'websiteVisible'],
  ['website', 'package still a draft', view(), undefined, 'blocked', 'websiteHidden.packageDraft'],
  ['website', 'race still a draft', view({ race: race({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]), undefined, 'blocked', 'websiteHidden.raceDraft'],
  ['website', 'no package', view({}, []), null, 'blocked', 'needsPackage'],
  ['website', 'not readable', view({}, null), null, 'hidden', 'packagesHidden'],
];

describe('goLiveLines: each line in its states', () => {
  it.each(rows)('%s: %s', (key, _case, v, p, state, text) => {
    const l = line(live(v, p === undefined ? v.packages?.[0] ?? null : p), key);
    expect([l.state, l.text]).toEqual([state, text]);
    // Every text exists in en-AU.admin.json, with no key showing.
    expect(t(lineKey(l), l.values)).not.toMatch(/admin\.|\{/);
    if (l.action) expect(t(l.action.label)).not.toMatch(/admin\./);
  });

  it('covers done, to do and blocked for every line that can be blocked, and all twelve lines', () => {
    const seen = new Map<LineKey, Set<LineState>>();
    for (const [key, , , , state] of rows) seen.set(key, (seen.get(key) ?? new Set()).add(state));
    expect([...seen.keys()].sort()).toEqual([...LINE_ORDER].sort());
    for (const key of ['race', 'entries', 'hotels', 'prices', 'deposit', 'racePublished', 'editionShown', 'open', 'package'] as const) {
      expect([...seen.get(key)!].filter((s) => s !== 'hidden').length, key).toBeGreaterThanOrEqual(2);
    }
    for (const key of ['entries', 'hotels', 'prices', 'deposit', 'racePublished', 'editionShown', 'open'] as const) {
      expect(seen.get(key)!.has('done') && seen.get(key)!.has('todo') && seen.get(key)!.has('blocked'), key).toBe(true);
    }
  });

  it('gives the twelve lines in the order of B-flows', () => {
    expect(live(view()).map((l) => l.key)).toEqual([...LINE_ORDER]);
    expect(LINE_ORDER).toHaveLength(12);
  });
});

describe('buttons', () => {
  it('sends a request only where the session may, and otherwise takes you there', () => {
    const draft = view({ race: race({ status: 'draft' }), edition: edition({ status: 'draft' }) });
    expect(line(live(draft), 'racePublished').action).toMatchObject({ kind: 'request', request: 'publishRace' });
    expect(line(live(draft), 'editionShown').action).toMatchObject({ kind: 'request', request: 'announceEdition' });
    expect(line(live(view()), 'open').action).toMatchObject({ kind: 'request', request: 'openPackage' });
    const cannot = { ...draft, can: { publishRace: false, announceEdition: false, openPackage: false } };
    expect(line(live(cannot), 'racePublished').action).toMatchObject({ kind: 'link', href: '/admin/races/r1#race-status-title' });
    expect(line(live(cannot), 'editionShown').action).toBeUndefined();
    expect(line(live(cannot), 'open').action).toMatchObject({ kind: 'link', href: '/admin/packages/p1#package-step-publish-title' });
  });

  it('an open package hidden by a draft race offers "Publish race", never a claim that it is on the website', () => {
    const v = view({ race: race({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]);
    const open = line(live(v), 'open');
    expect(open.action).toMatchObject({ kind: 'request', request: 'publishRace' });
    expect(t(`admin.catalogue.goLive.text.${open.text}`)).toBe('Hidden: the race is still a draft.');
    for (const l of packageLines(v, v.packages![0]!)) expect(t(`admin.catalogue.goLive.text.${l.text}`, l.values)).not.toMatch(/shown on the website|website shows|can book it on the website/i);
  });

  it('links go to the package step anchors the package page has', () => {
    for (const step of ['details', 'entries', 'hotels', 'extras', 'prices', 'deposit', 'publish'] as const) {
      expect(packageStepHref('p1', step)).toBe(`/admin/packages/p1#${stepAnchor(step)}`);
    }
    expect(line(live(view({ termsPublished: false })), 'payments').action).toMatchObject({ href: '/admin/content/pages' });
    expect(line(live(view({ payReadiness: [nobodyCanPay()] })), 'payments').action).toMatchObject({ href: '/admin/gateways/connect' });
    expect(line(live(view({}, [pkg({ saleStatus: 'open' })])), 'website').action).toMatchObject({ href: '/races/gold-coast' });
  });
});

describe('edition and package views', () => {
  it('trip lines once, package lines per package; the package page uses its own currency', () => {
    expect(tripLines(view()).map((l) => l.key)).toEqual(['race', 'racePublished', 'editionShown', 'payments']);
    expect(packageLines(view(), pkg()).map((l) => l.key)).toEqual(['package', 'entries', 'hotels', 'extras', 'prices', 'deposit', 'open', 'website']);
    const nzd = view({ payReadiness: [readiness(), nobodyCanPay('NZD', ['NZ'])] }, [pkg(), pkg({ id: 'p2', currency: 'NZD' })]);
    expect(line(tripLines(nzd), 'payments').state).toBe('todo');
    expect(line(tripLines(nzd, nzd.packages![0]), 'payments').state).toBe('done');
  });

  it('counts what is left', () => {
    expect(remaining(live(view({}, [pkg({ saleStatus: 'open' })])))).toBe(0);
    expect(remaining(live(view({ race: race({ status: 'draft' }) })))).toBeGreaterThan(0);
  });
});

describe('the truthful sale-status sentence', () => {
  it('task 21.4: an open package of an edition that closed is never said to take bookings', () => {
    const missing = [{ code: 'edition_closed', step: 'publish' as const, message: 'x' }];
    const v = view({ edition: edition({ status: 'cancelled' }) }, [pkg({ saleStatus: 'open', ready: false, canOpenNow: false, missing })]);
    const truth = saleStatusTruth(v, v.packages![0]!);
    expect(t(truth!.text)).toMatch(/do not sell/);
    const closed = view({ edition: edition({ status: 'cancelled' }) }, [pkg({ saleStatus: 'closed', ready: false, canOpenNow: false, missing })]);
    expect(saleStatusTruth(closed, closed.packages![0]!)).toBeNull();
  });

  it.each([
    ['shown', view({}, [pkg({ saleStatus: 'open' })]), null],
    ['draft package (its own sentence already says hidden)', view(), null],
    ['race a draft', view({ race: race({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]), 'raceDraft'],
    ['edition hidden', view({ edition: edition({ status: 'draft' }) }, [pkg({ saleStatus: 'open' })]), 'editionDraft'],
    ['demo', view({ race: race({ isDemo: true }) }, [pkg({ saleStatus: 'coming_soon' })]), 'demo'],
  ] as const)('%s', (_name, v, reason) => {
    const truth = saleStatusTruth(v, v.packages![0]!);
    if (reason === null) expect(truth).toBeNull();
    else {
      expect(truth!.text).toBe(`admin.catalogue.goLive.text.saleHidden.${reason}`);
      expect(t(truth!.text)).toMatch(/^Hidden:/);
    }
    expect(hiddenReason(v.packages![0]!)).toBe(reason === null && v.packages![0]!.saleStatus === 'draft' ? 'packageDraft' : reason);
  });

  it('the plain sale sentences never claim the website shows the package', () => {
    for (const s of ['draft', 'coming_soon', 'open', 'waitlist', 'sold_out', 'closed']) {
      expect(t(`admin.catalogue.goLive.salePlain.${s}`)).not.toMatch(/package is shown on the website|shown on the website as/);
    }
  });

  it('no line text claims an accreditation', () => {
    for (const [, , v, p] of rows) for (const l of live(v, p === undefined ? v.packages?.[0] ?? null : p)) {
      expect(t(lineKey(l), l.values)).not.toMatch(/official|accredit|guarantee/i);
    }
  });
});

describe('summaryOf', () => {
  const l = (state: LineState): GoLiveLine => ({ key: 'race', state, text: 'raceDone' });
  it.each([
    [[l('done'), l('done')], 'admin.catalogue.goLive.allDone'],
    [[l('done'), l('todo')], 'admin.catalogue.goLive.left'],
    [[l('done'), l('hidden')], 'admin.catalogue.goLive.noneLeftSomeHidden'],
    [[l('blocked'), l('hidden')], 'admin.catalogue.goLive.leftSomeHidden'],
  ] as const)('%#', (lines, key) => expect(summaryOf(lines).key).toBe(key));
  it('a cut list of packages is never "all done"', () => {
    expect(summaryOf([l('done')], { packages: [pkg()], packagesTotal: 21 }).key).toBe('admin.catalogue.goLive.noneLeftInShown');
  });
});

// ---- Task 19.fix-9: the "Prices" line names the missing prices and takes you to the first ----

describe('the "Prices" line with the names of what is missing', () => {
  const supporter = { cell: 'part|supporter|-', label: 'Supporter (not racing)' };
  const room = { cell: 'room|r1|2|price', label: 'Old Camp: Twin room, 2 people' };
  const todo = pkg({ steps: steps({ prices: 'todo' }), pricesDraftDiffers: true });
  const say = (l: GoLiveLine) => t(`admin.catalogue.goLive.text.${l.text}`, l.values);
  it.each([
    ['API "to do", one named, in this page', todo, [supporter], true, 'todo', '1 price is still missing: Supporter (not racing).', { kind: 'price', cell: supporter.cell }],
    ['API "to do", two named, from the edition page', todo, [room, supporter], false, 'todo', '2 prices are still missing: Old Camp: Twin room, 2 people; Supporter (not racing).', { kind: 'link', href: '/admin/packages/p1#grid-room_r1_2_price' }],
    // Review 19.fix-9 round 2, M2 (b): the prices in force are complete but the draft lacks one: named, still to do.
    ['API "complete", draft lacks one', pkg({ pricesDraftDiffers: true }), [supporter], true, 'todo', '1 price is still missing: Supporter (not racing).', { kind: 'price', cell: supporter.cell }],
    ['API "complete and published", a name known anyway', pkg(), [supporter], false, 'todo', '1 price is still missing: Supporter (not racing).', { kind: 'link', href: '/admin/packages/p1#grid-part_supporter_-' }],
    // M2 (a): no names (an empty list: the draft is complete, or nothing known): the general wording and its way there.
    ['API "to do", empty list, in the assistant', todo, [], true, 'todo', t('admin.catalogue.goLive.text.pricesTodo'), { kind: 'price', cell: null }],
    ['API "to do", names unknown, from the edition page', todo, null, false, 'todo', t('admin.catalogue.goLive.text.pricesTodo'), { kind: 'link', href: '/admin/packages/p1#grid-missing' }],
    ['not published, empty list', pkg({ pricesDraftDiffers: true }), [], false, 'todo', t('admin.catalogue.goLive.text.pricesNotPublished'), { kind: 'link', href: '/admin/packages/p1#grid-missing' }],
    ['done, empty list', pkg(), [], true, 'done', t('admin.catalogue.goLive.text.pricesDone'), undefined],
  ] as const)('%s', (_n, p, missing, inPlace, state, text, action) => {
    const l = pricesLine(p, { missing: missing as never, inPlace, canFill: true });
    expect(l.state).toBe(state);
    expect(say(l)).toBe(text);
    expect(say(l)).not.toMatch(/^0 prices|: \.$/);
    if (action) expect(l.action).toMatchObject(action);
    else expect(l.action).toBeUndefined();
  });
  it('the button says which price', () => {
    const l = pricesLine(todo, { missing: [supporter], inPlace: true, canFill: true });
    expect(t(l.action!.label, (l.action as { labelValues?: Record<string, string> }).labelValues)).toBe('Fill in Supporter (not racing)');
  });
  it('without names given at all, the line is as it was, with a link to the first missing price', () => {
    expect(pricesLine(todo)).toMatchObject({ state: 'todo', text: 'pricesTodo', action: { kind: 'link', href: '/admin/packages/p1#grid-missing' } });
    expect(packagePriceHref('p1', null)).toBe('/admin/packages/p1#grid-missing');
  });
  it('a name waiting to be saved says so, as the grid does', () => {
    const l = pricesLine(todo, { missing: [{ ...supporter, pending: true }], inPlace: true, canFill: true });
    expect(say(l)).toBe('1 price is still missing: Supporter (not racing) (not saved yet).');
  });
  it('without leave to change prices: the names as text, no "Fill in" (review 19.fix-9 of the code, minor 4)', () => {
    const here = pricesLine(todo, { missing: [supporter], inPlace: true, canFill: false });
    expect(say(here)).toBe('1 price is still missing: Supporter (not racing).');
    expect(here.action).toBeUndefined();
    const away = pricesLine(todo, { missing: [supporter], inPlace: false, canFill: false });
    expect(away.action).toEqual({ kind: 'link', href: '/admin/packages/p1#grid-missing', label: 'admin.catalogue.goLive.actions.step.prices' });
  });
  it('the edition page keeps no name the API no longer backs (review 19.fix-9 of the code, minor 1)', () => {
    const names = { p1: [supporter] };
    expect(namesForPackage(todo, names, true).missing).toEqual([supporter]);
    // Completed in another tab: the API says the line is done, so the old name is dropped and the line is done.
    const done = pkg();
    expect(namesForPackage(done, names, true).missing).toBeNull();
    expect(pricesLine(done, namesForPackage(done, names, true)).state).toBe('done');
  });
  it('the edition page reads again only when the packages to read or their price state change, and never without leave to read prices (minor 3)', () => {
    const v = view({}, [todo, pkg({ id: 'p2' })]);
    const again = view({}, [todo, pkg({ id: 'p2' })]);
    expect(priceReadKey(v)).toEqual({ key: 'p1:todo:true', ids: ['p1'] });
    expect(priceReadKey(again).key).toBe(priceReadKey(v).key);
    expect(priceReadKey(view({}, [pkg({ ...todo, pricesDraftDiffers: false })])).key).not.toBe(priceReadKey(v).key);
    expect(priceReadKey(view({ visibility: { packages: true, pricing: false, payments: true } }, [todo]))).toEqual({ key: '', ids: [] });
    expect(priceReadKey(null)).toEqual({ key: '', ids: [] });
  });
  it('the edition page reads names only for packages whose line is not done', () => {
    expect(pricesTodo(todo)).toBe(true);
    expect(pricesTodo(pkg({ pricesDraftDiffers: true }))).toBe(true);
    expect(pricesTodo(pkg())).toBe(false);
    expect(pricesTodo(pkg({ pricesDraftDiffers: null }))).toBe(false);
  });
});
