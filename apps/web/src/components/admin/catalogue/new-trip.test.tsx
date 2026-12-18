import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { GoLiveChecklist, type GoLiveData } from './go-live-checklist';
import { ErrorSummary } from './new-trip';
import { ReviewBody, type Review } from './new-trip-go-live';

// Task 19.9: pieces of the New trip assistant that are plain markup. The whole flow runs in e2e/new-trip.spec.ts.

const pkg = (over: Partial<GoLivePackageView> = {}): GoLivePackageView => ({
  id: 'p1', slug: 'race-weekend', name: 'Race weekend', currency: 'AUD', saleStatus: 'draft', version: 3, extrasCount: 0,
  ready: false, canOpenNow: false, missing: [{ code: 'no_current_price_version', step: 'prices', message: 'Publish a price version first' }],
  steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'todo', deposit: 'done', publish: 'todo' },
  pricesDraftDiffers: true, publiclyVisible: false, hiddenReason: 'raceDraft', ...over,
});
const view = (p: GoLivePackageView = pkg()): GoLiveView => ({
  race: { id: 'r1', slug: 'noosa', name: 'Noosa Marathon', status: 'draft', version: 4, isDemo: false, distanceCount: 1 },
  edition: { id: 'e1', year: 2027, status: 'draft', version: 2 },
  termsPublished: true, paymentCoverage: [], packages: [p], packagesTotal: 1, packageLimit: 20,
  visibility: { packages: true, pricing: true, payments: true }, can: { publishRace: true, announceEdition: true, openPackage: true },
});
const review = (over: Partial<Review> = {}): Review => ({
  view: view(), pkg: pkg(),
  plan: { steps: ['prices', 'race', 'edition', 'package'], block: null, live: false },
  changes: [{ cell: 'room|r1|2|price', was: '', now: '850.00' }, { cell: 'extra|x1', was: '80.00', now: '89.50' }],
  draft: { id: 'd1', version: 2 }, replacesVersionId: null, ...over,
});
const labels = { 'room|r1|2|price': 'Strand Hotel: Double room, 2 people', 'extra|x1': 'Recovery massage' };

describe('the "Go live" question', () => {
  it('lists every step in order, every price that will be published, and that it stops at a refusal', () => {
    const html = renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments="done" />);
    const steps = [...html.matchAll(/data-step="(\w+)"/g)].map((m) => m[1]);
    expect(steps).toEqual(['prices', 'race', 'edition', 'package']);
    expect(html).toContain('Publish 2 price changes:');
    expect(html).toContain('Strand Hotel: Double room, 2 people');
    expect(html).toContain('A$850.00');
    expect(html).toContain('A$89.50');
    expect(html).toContain('Refresh the website');
    expect(html).toContain('If a step is refused, the ones after it are not tried');
    expect(html).not.toContain('Customers cannot pay yet');
    expect(renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments="todo" />)).toContain('Customers cannot pay yet');
    // A session that may not read payments: it is said that it cannot be checked, never that customers cannot pay.
    const hidden = renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments="hidden" />);
    expect(hidden).not.toContain('Customers cannot pay yet');
    expect(hidden).toContain('cannot be checked from your account');
  });

  it('says why nothing can run, with the API\'s own list of what is missing', () => {
    const blocked = renderToStaticMarkup(<ReviewBody review={review({ plan: { steps: [], block: { reason: 'packageMissing', items: [{ code: 'no_room', message: 'Add a room with places' }] }, live: false } })} labels={labels} order={[]} payments="done" />);
    expect(blocked).toContain('The trip cannot open yet. Still to do:');
    expect(blocked).toContain('Add a room with places');
    expect(blocked).not.toContain('data-step');
    const typed = renderToStaticMarkup(<ReviewBody review={review({ plan: { steps: [], block: { reason: 'pricesTyped' }, live: false } })} labels={labels} order={[]} payments="done" />);
    expect(typed).toContain('typed but not saved');
  });
});

describe('the error summary', () => {
  it('is an alert that names how many things to fix and links each to its field', () => {
    const html = renderToStaticMarkup(<ErrorSummary problems={[{ field: 'new-trip-name', text: 'Enter the race name.' }, { field: 'new-trip-date', text: 'Enter the race date.' }]} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('There are 2 things to fix');
    expect(html).toContain('<a href="#new-trip-name">Enter the race name.</a>');
    expect(html).toContain('<a href="#new-trip-date">Enter the race date.</a>');
    expect(renderToStaticMarkup(<ErrorSummary problems={[]} />)).toBe('');
  });
});

describe('the "What\'s left" list leads back into the assistant', () => {
  const data = (v: GoLiveView): GoLiveData => ({ data: v, error: null, reload: async () => undefined });
  it('on the package page and the edition page, while something is left', () => {
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(view())} packageId="p1" />)).toContain('href="/admin/new-trip?package=p1"');
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(view())} />)).toContain('href="/admin/new-trip?package=p1"');
    const none = { ...view(), packages: [], packagesTotal: 0 };
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(none)} />)).toContain('href="/admin/new-trip?edition=e1"');
  });

  it('not inside the assistant itself, and not with two packages (which one would be a guess)', () => {
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(view())} packageId="p1" wizardLink={false} />)).not.toContain('/admin/new-trip');
    const two = { ...view(), packages: [pkg(), pkg({ id: 'p2', slug: 'other' })], packagesTotal: 2 };
    expect(renderToStaticMarkup(<GoLiveChecklist goLive={data(two)} />)).not.toContain('/admin/new-trip');
  });
});
