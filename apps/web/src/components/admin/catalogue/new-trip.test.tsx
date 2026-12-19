import { payReadinessLine } from '@/lib/pay-readiness-panel';
import { nobodyCanPay, readiness } from '@/lib/pay-readiness.fixtures';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GoLivePackageView, GoLiveView } from '@mt/shared';
import { GoLiveChecklist, type GoLiveData } from './go-live-checklist';
import { ErrorSummary } from './new-trip';
import { ReviewBody, type Review } from './new-trip-go-live';
import { UnusedStockNotice } from './new-trip-stock';
import { PackageReadFailed } from './new-trip-stay';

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
  termsPublished: true, payReadiness: [], packages: [p], packagesTotal: 1, packageLimit: 20,
  visibility: { packages: true, pricing: true, payments: true }, can: { publishRace: true, announceEdition: true, openPackage: true },
});
const review = (over: Partial<Review> = {}): Review => ({
  view: view(), pkg: pkg(),
  plan: { steps: ['prices', 'race', 'edition', 'package'], block: null, live: false },
  changes: [{ cell: 'room|r1|2|price', was: '', now: '850.00' }, { cell: 'extra|x1', was: '80.00', now: '89.50' }],
  draft: { id: 'd1', version: 2 }, replacesVersionId: null, ...over,
});
const labels = { 'room|r1|2|price': 'Strand Hotel: Double room, 2 people', 'extra|x1': 'Recovery massage' };

/** Task 20.2: "Can customers pay?" with a way to pay and nothing to fix (the dialog then says nothing about payments). */
const PAY_DONE = payReadinessLine([readiness()], true);

describe('the "Go live" question', () => {
  it('lists every step in order, every price that will be published, and that it stops at a refusal', () => {
    const html = renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments={PAY_DONE} />);
    const steps = [...html.matchAll(/data-step="(\w+)"/g)].map((m) => m[1]);
    expect(steps).toEqual(['prices', 'race', 'edition', 'package']);
    expect(html).toContain('Publish 2 price changes:');
    expect(html).toContain('Strand Hotel: Double room, 2 people');
    expect(html).toContain('A$850.00');
    expect(html).toContain('A$89.50');
    expect(html).toContain('Refresh the website');
    expect(html).toContain('If a step is refused, the ones after it are not tried');
    expect(html).not.toContain('Customers cannot pay yet');
    // Task 20.2: the same "Can customers pay?" line as the checklist, and "Go live" says it does not switch payments on.
    const todo = renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments={payReadinessLine([nobodyCanPay()], true)} />);
    expect(todo).toContain('Customers cannot pay yet');
    expect(todo).toContain('Going live does not switch on payments.');
    expect(todo).toContain('href="/admin/gateways/connect"');
    // A session that may not read payments: it is said that it cannot be checked, never that customers cannot pay.
    const hidden = renderToStaticMarkup(<ReviewBody review={review()} labels={labels} order={[]} payments={payReadinessLine(null, true)} />);
    expect(hidden).not.toContain('Customers cannot pay yet');
    expect(hidden).toContain('is not visible to you (it needs access to payments)');
  });

  it('says why nothing can run, with the API\'s own list of what is missing', () => {
    const blocked = renderToStaticMarkup(<ReviewBody review={review({ plan: { steps: [], block: { reason: 'packageMissing', items: [{ code: 'no_room', message: 'Add a room with places' }] }, live: false } })} labels={labels} order={[]} payments={PAY_DONE} />);
    expect(blocked).toContain('The trip cannot open yet. Still to do:');
    expect(blocked).toContain('Add a room with places');
    expect(blocked).not.toContain('data-step');
    const typed = renderToStaticMarkup(<ReviewBody review={review({ plan: { steps: [], block: { reason: 'pricesTyped' }, live: false } })} labels={labels} order={[]} payments={PAY_DONE} />);
    expect(typed).toContain('typed but not saved');
  });
});

describe('the "Go live" question names the prices in the way, with a button back to them (task 19.fix-9)', () => {
  const supporter = { cell: 'part|supporter|-', label: 'Supporter (not racing)' };
  const room = { cell: 'room|r1|2|price', label: 'Strand Hotel: Double room, 2 people' };
  const blocked = (block: Review['plan']['block']) => review({ plan: { steps: [], block, live: false } });
  const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  it('missing prices: named, singular or plural, and "Fill in" the first one, a real button outside the dialog\'s actions', () => {
    const one = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesMissing' })} labels={labels} order={[]} payments={PAY_DONE} missing={[supporter]} onGo={() => undefined} />);
    expect(words(one)).toContain('1 price is still missing. Still to price: Supporter (not racing)');
    expect(one).not.toContain('1 prices');
    expect(one).toMatch(/<button type="button" class="btn" data-testid="go-live-fill-in">Fill in Supporter \(not racing\)<\/button>/);
    expect(one).not.toContain('class="actions"');
    const two = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesMissing' })} labels={labels} order={[]} payments={PAY_DONE} missing={[room, supporter]} onGo={() => undefined} />);
    expect(words(two)).toContain('2 prices are still missing.');
    expect(two).toContain('Fill in Strand Hotel: Double room, 2 people');
  });
  it('the package cannot open because of prices (API codes): named the same way', () => {
    const html = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'packageMissing', items: [{ code: 'no_current_price_version', message: 'Publish prices' }] })} labels={labels} order={[]} payments={PAY_DONE} missing={[supporter]} onGo={() => undefined} />);
    expect(words(html)).toContain('Still to price: Supporter (not racing)');
    expect(html).toContain('Fill in Supporter (not racing)');
    // Not about prices: no button to them.
    const room0 = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'packageMissing', items: [{ code: 'no_room', message: 'Add a room' }] })} labels={labels} order={[]} payments={PAY_DONE} missing={[supporter]} onGo={() => undefined} />);
    expect(room0).not.toContain('go-live-fill-in');
  });
  it('typed or shown and not saved: named, with the button to the first', () => {
    const html = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesTyped' })} labels={labels} order={[]} payments={PAY_DONE} notSaved={[supporter]} onGo={() => undefined} />);
    expect(words(html)).toContain('Not saved yet: Supporter (not racing)');
    expect(html).toContain('Fill in Supporter (not racing)');
  });
  it('names waiting to be saved say so; without leave to change prices there is no button', () => {
    const html = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesMissing' })} labels={labels} order={[]} payments={PAY_DONE} missing={[{ ...supporter, pending: true }]} />);
    expect(words(html)).toContain('Supporter (not racing) (not saved yet)');
    expect(html).not.toContain('go-live-fill-in');
  });
  it('only shown and not saved (nobody typed it): its own words, the name, and the button', () => {
    const html = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesShown' })} labels={labels} order={[]} payments={PAY_DONE} notSaved={[supporter]} onGo={() => undefined} />);
    expect(words(html)).toContain('A price shown under Prices and deposit is not saved yet.');
    expect(words(html)).not.toContain('typed');
    expect(words(html)).toContain('Not saved yet: Supporter (not racing)');
    expect(html).toContain('Fill in Supporter (not racing)');
  });
  it('no names known: "Go to Prices and deposit" (it stays in the assistant)', () => {
    const html = renderToStaticMarkup(<ReviewBody review={blocked({ reason: 'pricesMissing' })} labels={labels} order={[]} payments={PAY_DONE} missing={null} onGo={() => undefined} />);
    expect(html).toContain('>Go to Prices and deposit</button>');
    expect(html).not.toContain('href=');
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

describe('stock that nothing uses', () => {
  const pools = [{ id: 'q', kind: 'room', label: 'Quad rooms - Strand', capacity: 6 }, { id: 'm', kind: 'entry', label: 'Marathon entries', capacity: 40 }];
  const remove = async () => undefined;
  it('names each one, offers "Use" for room stock while a room is added, removal after a question, and the edition\'s places', () => {
    const html = renderToStaticMarkup(<UnusedStockNotice pools={pools} editionId="e1" busy={false} onUse={() => undefined} onRemove={remove} />);
    expect(html).toContain('2 lists of places in this edition are not used by any entry or room.');
    expect(html).toContain('“Quad rooms - Strand” (6 places)');
    expect(html.match(/data-testid="new-trip-stock-use"/g)).toHaveLength(1);
    expect(html).toContain('Use the places “Quad rooms - Strand” for this room');
    expect(html).toContain('Remove the places “Marathon entries”');
    expect(html).toContain('href="/admin/editions/e1#edition-pools-title"');
  });
  it('offers no "Use" where no room is being added, and says nothing when all stock is used', () => {
    expect(renderToStaticMarkup(<UnusedStockNotice pools={pools} editionId="e1" busy={false} onRemove={remove} />)).not.toContain('new-trip-stock-use');
    expect(renderToStaticMarkup(<UnusedStockNotice pools={[]} editionId="e1" busy={false} onRemove={remove} />)).toBe('');
  });
});

describe('a package saved but not read back', () => {
  it('says so with the error and offers "Try again"', () => {
    const html = renderToStaticMarkup(<PackageReadFailed error="Something went wrong." onRetry={() => undefined} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('The trip is saved, but it could not be read back: Something went wrong.');
    expect(html).toMatch(/<button type="button" class="btn btn--plain">Try again<\/button>/);
  });
});
