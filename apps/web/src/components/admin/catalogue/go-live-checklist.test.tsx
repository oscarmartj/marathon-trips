import { readiness } from '@/lib/pay-readiness.fixtures';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { GoLiveChecklist, saleStatusHelp, type GoLiveData } from './go-live-checklist';

// Task 19.5: the checklist block on the edition and package pages. The whole flow runs in e2e/go-live.spec.ts.

const pkg = (over: Partial<GoLivePackageView> = {}): GoLivePackageView => ({
  id: 'p1', slug: 'race-weekend', name: 'Race weekend', currency: 'AUD', saleStatus: 'draft', version: 3, extrasCount: 0,
  ready: true, canOpenNow: true, missing: [],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' },
  pricesDraftDiffers: false, publiclyVisible: false, hiddenReason: 'raceDraft', ...over,
});
const rawView = (over: Partial<GoLiveView> = {}, packages: GoLivePackageView[] | null = [pkg()]): GoLiveView => ({
  race: { id: 'r1', slug: 'gold-coast', name: 'Gold Coast Marathon', status: 'draft', version: 4, isDemo: false, distanceCount: 1 },
  edition: { id: 'e1', year: 2027, status: 'draft', version: 2 },
  termsPublished: false, payReadiness: null, packages, packagesTotal: packages ? packages.length : null, packageLimit: 20,
  visibility: { packages: packages !== null, pricing: true, payments: false },
  can: { publishRace: true, announceEdition: true, openPackage: true }, ...over,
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
const data = (v: GoLiveView | null, error: string | null = null): GoLiveData => ({ data: v, error, reload: async () => undefined });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('GoLiveChecklist', () => {
  it('on a package page: twelve lines in order, each with its state, and buttons that do it', () => {
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(view())} packageId="p1" />);
    expect(html).toContain("What&#x27;s left before this trip is on sale");
    expect(html.match(/data-line="/g)).toHaveLength(12);
    const words = text(html);
    expect(words).toMatch(/Race published\s+! To do .*Publish race/);
    expect(words).toMatch(/Edition shown on the website\s+! To do .*Show this edition on the website/);
    expect(words).toMatch(/Can customers pay\?\s+! To do .*Your booking terms are not published: customers can send booking requests, but nobody can pay/);
    expect(html).toContain('href="/admin/content/pages"');
    expect(words).toMatch(/See it on the website\s+✕ Blocked/);
    expect(words).toMatch(/Prices\s+✓ Done/);
    expect(html).toContain('href="/admin/content/pages"');
    // Buttons are real buttons (keyboard), and links are links.
    expect(html).toMatch(/<button type="button" class="btn">Publish race<\/button>/);
    // Step 7 of the package page has the one "Open for booking" button: the line links to it instead.
    expect(html).not.toMatch(/>Open for booking<\/button>/);
    expect(html).toContain('href="/admin/packages/p1#package-step-publish-title"');
  });

  it('on the edition page the open line sends the request itself', () => {
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(view())} />)).toMatch(/<button type="button" class="btn">Open for booking<\/button>/);
  });

  it('on the edition page: the trip once, then each package by name', () => {
    const v = view({}, [pkg(), pkg({ id: 'p2', slug: 'long-weekend', name: 'Long weekend', saleStatus: 'open' })]);
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(v)} />);
    expect(html.match(/data-line="racePublished"/g)).toHaveLength(1);
    expect(html.match(/data-line="open"/g)).toHaveLength(2);
    expect(html).toContain('href="/admin/packages/p2"');
    expect(text(html)).toContain('Hidden: the race is still a draft.');
  });

  it('with no package: "Add a package", the rest blocked', () => {
    const words = text(renderToStaticMarkup(<GoLiveChecklist goLive={data(view({}, []))} />));
    expect(words).toMatch(/A package with dates and who can book\s+! To do This edition has no package yet\. Add a package/);
    expect(words).toMatch(/Deposit\s+✕ Blocked Add a package first\./);
  });

  it('says "Not visible to you" for what the session cannot read, never a tick', () => {
    const words = text(renderToStaticMarkup(<GoLiveChecklist goLive={data(view({ termsPublished: true }, null))} />));
    expect(words).toMatch(/Can customers pay\?\s+● Not visible to you/);
    expect(words).toMatch(/Open for booking\s+● Not visible to you/);
    expect(words).not.toMatch(/Open for booking\s+✓/);
  });

  it('loading and error', () => {
    expect(text(renderToStaticMarkup(<GoLiveChecklist goLive={data(null)} />))).toContain('Loading');
    expect(text(renderToStaticMarkup(<GoLiveChecklist goLive={data(null, 'x')} />))).toContain('could not be loaded');
  });
});

describe('the sale-status sentence of the package page', () => {
  it('open on a draft race: "Hidden: the race is still a draft" and "Publish race", not "shown on the website"', () => {
    const help = saleStatusHelp(data(view({}, [pkg({ saleStatus: 'open' })])), 'p1', 'open');
    const words = text(renderToStaticMarkup(<>{help}</>));
    expect(words).toContain('Hidden: the race is still a draft.');
    expect(words).toContain('Publish race');
    expect(words).not.toMatch(/package is shown on the website/);
  });

  it('while loading: a sentence that says nothing about the website', () => {
    const words = text(renderToStaticMarkup(<>{saleStatusHelp(data(null), 'p1', 'open')}</>));
    expect(words).toContain('Open for booking: travellers can send booking requests once the website shows it.');
  });

  it('once the website shows it: the usual sentence (undefined keeps it)', () => {
    const v = view({ race: { ...view().race, status: 'published' }, edition: { ...view().edition, status: 'announced' } }, [pkg({ saleStatus: 'open' })]);
    expect(saleStatusHelp(data(v), 'p1', 'open')).toBeUndefined();
  });
});

describe('the summary never says "everything is done" when it cannot know (review 19.5, round 1)', () => {
  const shown = { race: { ...rawView().race, status: 'published' as const }, edition: { ...rawView().edition, status: 'announced' as const }, termsPublished: true };
  it.each([
    ['packages not readable', view({ ...shown, payReadiness: [readiness()] }, null), undefined],
    ['ways to pay not readable', view({ ...shown, payReadiness: null }, [pkg({ saleStatus: 'open' })]), undefined],
    ['ways to pay not readable, package page', view({ ...shown, payReadiness: null }, [pkg({ saleStatus: 'open' })]), 'p1'],
    ['both not readable', view({ ...shown, payReadiness: null }, null), undefined],
  ] as const)('%s', (_name, v, packageId) => {
    const words = text(renderToStaticMarkup(<GoLiveChecklist goLive={data(v)} packageId={packageId} />));
    expect(words).not.toContain('Everything is done');
    expect(words).toMatch(/not visible to you, so this list cannot tell whether the trip is on sale/);
  });

  it('everything visible and done: then, and only then, "Everything is done"', () => {
    const v = view({ ...shown, payReadiness: [readiness()] }, [pkg({ saleStatus: 'open' })]);
    expect(text(renderToStaticMarkup(<GoLiveChecklist goLive={data(v)} />))).toContain('Everything is done');
  });

  it('packages left out by the limit: says so, and never "Everything is done"', () => {
    const v = view({ ...shown, payReadiness: [readiness()], packagesTotal: 25 }, [pkg({ saleStatus: 'open' })]);
    const words = text(renderToStaticMarkup(<GoLiveChecklist goLive={data(v)} />));
    expect(words).toContain('Showing the first 1 of 25 packages.');
    expect(words).not.toContain('Everything is done');
  });
});

describe('what the website shows comes from the API', () => {
  it('the package lines follow publiclyVisible and hiddenReason as reported', () => {
    const v = rawView({}, [pkg({ saleStatus: 'open', publiclyVisible: true, hiddenReason: null, steps: { ...pkg().steps, publish: 'done' } })]);
    const words = text(renderToStaticMarkup(<GoLiveChecklist goLive={data(v)} packageId="p1" />));
    expect(words).toMatch(/See it on the website\s+✓ Done/);
  });
});

describe('the "Prices" line names what is missing (task 19.fix-9)', () => {
  const todo = pkg({ steps: { ...pkg().steps, prices: 'todo' }, pricesDraftDiffers: true });
  it('on a page that holds the prices: names and a button that stays on the page', () => {
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(view({}, [todo]))} packageId="p1" prices={{ missing: [{ cell: 'part|supporter|-', label: 'Supporter (not racing)' }], onGo: () => undefined, canFill: true }} />);
    expect(text(html)).toContain('1 price is still missing: Supporter (not racing).');
    expect(html).toMatch(/<button type="button" class="btn btn--secondary">Fill in Supporter \(not racing\)<\/button>/);
  });
  it('on the package page while its prices are loading or failed: "Go to Prices" is a button on the page, never a dead link (review 19.fix-9 of the code, round 2)', () => {
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(view({}, [todo]))} packageId="p1" prices={{ missing: null, onGo: () => undefined, canFill: false }} />);
    expect(html).toMatch(/<button type="button" class="btn btn--secondary">Go to Prices<\/button>/);
    expect(html).not.toContain('#grid-missing');
  });
  it('without leave to change prices: the names as text and no "Fill in" button', () => {
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(view({}, [todo]))} packageId="p1" prices={{ missing: [{ cell: 'part|supporter|-', label: 'Supporter (not racing)' }], onGo: () => undefined, canFill: false }} />);
    expect(text(html)).toContain('1 price is still missing: Supporter (not racing).');
    expect(html).not.toContain('Fill in');
  });
  it('names not known yet on the edition page: the general wording, linking to the first missing price on the package page', () => {
    const html = renderToStaticMarkup(<GoLiveChecklist goLive={data(view({}, [todo]))} />);
    expect(text(html)).toContain('Some prices are missing or not published yet.');
    expect(html).toContain('href="/admin/packages/p1#grid-missing"');
  });
});
