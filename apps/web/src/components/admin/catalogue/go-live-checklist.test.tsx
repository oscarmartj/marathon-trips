import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { GoLiveChecklist, saleStatusHelp, type GoLiveData } from './go-live-checklist';

// Task 19.5: the checklist block on the edition and package pages. The whole flow runs in e2e/go-live.spec.ts.

const pkg = (over: Partial<GoLivePackageView> = {}): GoLivePackageView => ({
  id: 'p1', slug: 'race-weekend', name: 'Race weekend', currency: 'AUD', saleStatus: 'draft', version: 3, extrasCount: 0,
  ready: true, canOpenNow: true, missing: [],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' },
  pricesDraftDiffers: false, ...over,
});
const view = (over: Partial<GoLiveView> = {}, packages: GoLivePackageView[] | null = [pkg()]): GoLiveView => ({
  race: { id: 'r1', slug: 'gold-coast', name: 'Gold Coast Marathon', status: 'draft', version: 4, isDemo: false, distanceCount: 1 },
  edition: { id: 'e1', year: 2027, status: 'draft', version: 2 },
  termsPublished: false, paymentCoverage: null, packages,
  visibility: { packages: packages !== null, pricing: true, payments: false },
  can: { publishRace: true, announceEdition: true, openPackage: true }, ...over,
});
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
    expect(words).toMatch(/Customers can pay\s+! To do .*Publish the booking terms/);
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
    expect(words).toMatch(/Customers can pay\s+● Not visible to you/);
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
    expect(words).toContain('Open for booking: travellers can book it once the website shows it.');
  });

  it('once the website shows it: the usual sentence (undefined keeps it)', () => {
    const v = view({ race: { ...view().race, status: 'published' }, edition: { ...view().edition, status: 'announced' } }, [pkg({ saleStatus: 'open' })]);
    expect(saleStatusHelp(data(v), 'p1', 'open')).toBeUndefined();
  });
});
