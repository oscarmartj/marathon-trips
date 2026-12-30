// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3 and 6.3): the embedded page in each of its states, the page
// left behind by another tab, checkout with a payment that waits, and the way back. Without a browser.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutTermsView, PaymentMethod, PaymentPlanView } from '@mt/shared';
import NotFound from './[locale]/pay/embedded/not-found';
import SimulatorPage from './[locale]/pay/embedded/simulator/[ref]/page';
import StripePage from './[locale]/pay/embedded/stripe/[ref]/page';
import { CheckoutForm } from '@/components/checkout/checkout-form';
import { EmbeddedPaymentPanel } from '@/components/pay/embedded-payment';
import { canCarryOn, REFRESH_MAX_TRIES } from '@/lib/checkout';
import { EMBEDDED_LOAD_TIMEOUT_MS, WAYS, embeddedPageDecision, embeddedPageErrorKey, frameHasPage, referenceInEmbeddedPath, titleFrames, viewState, waysFor, withinDeadline } from '@/lib/embedded-page';
import type { Way } from '@/lib/embedded-page';
import { messageCatalogue } from '@/lib/i18n';
import { reloadOnReturn } from '@/lib/use-reload-on-return';

const REF = 'MT-4YRAQQ';
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => 'mt_session=abc' }) }));
vi.mock('next/navigation', () => ({ notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); }) }));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

function stubPlan(liveAttempt: unknown, methods: string[] = ['card', 'payid_transfer']) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ reference: REF, liveAttempt, methods }), { status: 200, headers: { 'content-type': 'application/json' } })));
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const panel = (state: string, over: Partial<Parameters<typeof EmbeddedPaymentPanel>[0]> = {}) => renderToStaticMarkup(
  <EmbeddedPaymentPanel reference={REF} state={state} busy={false} method="card" methods={['card', 'payid_transfer']} note="note" form={state === 'mounted' ? <div id="form" /> : null} start={() => undefined} retry={() => undefined} {...over} />,
);
/** What a person can do on the rendered page. */
function waysOn(html: string): Way[] {
  const s = text(html);
  const seen: Array<[Way, boolean]> = [
    ['provider', s.includes("Pay on the payment provider's page")], ['transfer', s.includes('Pay by PayID or bank transfer')], ['checkout', html.includes(`href="/checkout/${REF}"`)],
    ['retry', s.includes('Try loading the form again')], ['result', html.includes(`href="/payments/return?ref=${REF}"`)], ['contact', s.includes('Need help? Contact us: hello@tabisorun.com')],
    ['booking', html.includes(`href="/account/bookings/${REF}"`)], ['signIn', html.includes('href="/account/sign-in"')],
  ];
  return seen.filter(([, on]) => on).map(([w]) => w);
}

describe('each state and what it offers (review point 6)', () => {
  // Written out, not read from WAYS: a change there has to be made here too.
  const table: Array<[string, Way[], RegExp]> = [
    ['mounted', ['provider', 'transfer', 'checkout'], /If the form does not appear/],
    ['pending', ['result'], /We are checking your payment/],
    ['stuck', ['provider', 'transfer', 'checkout', 'contact'], /can't be shown right now/],
    ['settled', ['result'], /not waiting for you/],
    ['ended', ['checkout', 'booking'], /This payment has ended/],
    ['componentFailed', ['provider', 'transfer', 'checkout', 'retry', 'contact'], /could not load/],
    ['componentUnavailable', ['provider', 'transfer', 'checkout', 'contact'], /can't be shown on this page/],
    ['notEmbedded', ['provider', 'transfer', 'checkout'], /continues on the payment provider's page/],
    ['unavailable', ['provider', 'transfer', 'checkout', 'retry'], /not answering/],
    ['notAvailable', ['provider', 'transfer', 'checkout', 'retry', 'contact'], /can't continue right now/],
    ['tooMany', ['provider', 'transfer', 'checkout', 'retry'], /Too many attempts/],
    ['network', ['retry'], /could not reach the server/],
    ['generic', ['provider', 'transfer', 'checkout', 'retry', 'contact'], /Something went wrong/],
    ['notOpen', ['checkout', 'result'], /no longer open/],
    ['notPayable', ['booking'], /cannot take a payment/],
    ['underReview', ['contact', 'booking'], /being reviewed/],
    ['beingChecked', ['contact', 'booking'], /already come in and we are checking it/],
    ['notFound', ['booking'], /could not find/],
    ['signedOut', ['signIn'], /session has ended/],
    ['start.processing', ['result'], /being processed/],
    ['start.waiting', ['checkout'], /still open/],
    ['start.closing', ['checkout', 'contact'], /ran out of time/],
    ['start.unconfirmed', ['retry', 'contact'], /could be charged twice/],
    ['start.unconfirmed_expired', ['contact', 'booking'], /don't need to repeat it/],
    ['start.instantUnavailable', ['retry', 'contact', 'booking'], /can't be confirmed straight away/],
    ['start.instantExpired', ['retry', 'contact', 'booking'], /isn't enough time left/],
    ['start.startLimit', ['retry', 'contact'], /in an hour/],
    ['start.terms_not_accepted', ['checkout'], /accept the booking terms/],
    ['start.no_payment_method_available', ['checkout', 'retry', 'contact'], /not available/],
    ['start.provider_unavailable', ['provider', 'transfer', 'checkout', 'retry'], /not answering/],
    ['start.payment_attempt_in_progress', ['checkout', 'retry', 'contact'], /already in progress/],
    ['start.underReview', ['contact', 'booking'], /being reviewed/],
    ['start.beingChecked', ['contact', 'booking'], /received a payment for this booking and we are checking it/],
    ['start.approval_expired', ['booking'], /has run out/],
    ['start.edition_closed', ['contact', 'booking'], /this race are closed/],
    ['start.booking_not_payable', ['booking'], /cannot take a payment/],
    ['start.nothing_to_pay', ['booking'], /nothing to pay/],
    ['start.signedOut', ['signIn'], /session has ended/],
    ['start.network', ['provider', 'transfer', 'checkout', 'retry'], /could not reach/],
    ['start.busy', ['provider', 'transfer', 'checkout', 'retry'], /at once/],
  ];
  it.each(table)('%s', (state, ways, words) => {
    const html = panel(state);
    expect(waysOn(html)).toEqual(ways);
    expect(text(html)).toMatch(words);
    expect(text(html).toLowerCase()).not.toMatch(/\bpaid\b|payment received|guaranteed/);
  });

  it('the table is complete, and a state nobody listed still leaves a way on', () => {
    expect(table.map(([s]) => s).sort()).toEqual(Object.keys(WAYS).sort());
    expect(waysFor('start.something_new')).toEqual(['retry', 'checkout', 'contact']);
    // Every message the read route can lead to is a row.
    for (const [s, c] of [[401], [404], [429], [503], [409, 'payment_not_open'], [409, 'payment_not_embedded'], [409, 'embedded_component_unavailable'], [409, 'booking_payment_under_review'], [409, 'payment_being_checked'], [409, 'approval_expired'], [409, 'payment_attempt_in_progress'], [500]] as Array<[number, string?]>) {
      expect(WAYS[embeddedPageErrorKey(s, c)], `${s} ${c}`).toBeDefined();
    }
  });

  it('offers only what the plan has: no provider page without the method, except for a payment already there; each transfer method by name', () => {
    const none: PaymentMethod[] = [];
    expect(waysOn(panel('stuck', { methods: none }))).toEqual(['checkout', 'contact']);
    expect(waysOn(panel('mounted', { methods: none }))).toEqual(['checkout']);
    expect(waysOn(panel('notEmbedded', { methods: none }))).toEqual(['provider', 'checkout']);
    const other = text(panel('mounted', { methods: ['manual_other'] }));
    expect(other).toContain('Pay by Other method');
    expect(other).not.toContain('PayID');
  });

  it('each button asks for exactly what it says: the fallback, the payment already there, and the transfer the plan has', () => {
    const press = (state: string, methods: PaymentMethod[], label: RegExp): unknown => {
      const start = vi.fn();
      // The panel has no state of its own, so its tree can be read and its buttons pressed without a browser.
      const buttons: Array<{ text: string; onClick: () => void }> = [];
      const walk = (n: unknown): void => {
        if (Array.isArray(n)) return n.forEach(walk);
        const el = n as { type?: unknown; props?: { children?: unknown; onClick?: () => void } } | null;
        if (!el?.props) return;
        if (el.type === 'button') buttons.push({ text: String(el.props.children), onClick: el.props.onClick! });
        walk(el.props.children);
      };
      walk(EmbeddedPaymentPanel({ reference: REF, state, busy: false, method: 'card', methods, note: '', form: null, start, retry: () => undefined }));
      const found = buttons.filter((b) => label.test(b.text));
      expect(found).toHaveLength(1);
      found[0]!.onClick();
      expect(start).toHaveBeenCalledTimes(1);
      return start.mock.calls[0]![0];
    };
    for (const state of ['mounted', 'componentFailed', 'unavailable']) expect(press(state, ['card'], /provider's page/)).toEqual({ method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    // Already on the provider's page: carried on, with nothing that could close it (C9).
    expect(press('notEmbedded', ['card'], /provider's page/)).toEqual({ method: 'card', presentation: 'embedded' });
    expect(press('stuck', ['manual_other'], /^Pay by/)).toEqual({ method: 'manual_other', replaceLiveAttempt: true });
    expect(press('stuck', ['payid_transfer'], /^Pay by/)).toEqual({ method: 'payid_transfer', replaceLiveAttempt: true });
  });

  it('says the payment is closed first only where a button closes it: not beside the one that carries on (code review, point 3)', () => {
    expect(text(panel('notEmbedded'))).not.toMatch(/close this payment/i);
    for (const state of ['mounted', 'componentFailed', 'stuck', 'unavailable']) expect(text(panel(state)), state).toMatch(/We close this payment first/);
  });

  it('one live region from the first render, the amount as the API sent it, buttons off while one is on its way', () => {
    for (const state of ['loading', 'leaving', ...Object.keys(WAYS)]) expect(panel(state).match(/role="status" aria-live="polite"/g), state).toHaveLength(1);
    expect(waysOn(panel('leaving'))).toEqual([]);
    expect(panel('leaving')).not.toContain('id="form"');
    expect(panel('mounted')).toContain('id="form"');
    const view = { status: 'requires_action' as const, amountMinor: '98765', currency: 'AUD', component: 'stripe' as const };
    expect(text(panel('mounted', { view }))).toContain('Amount to pay: $987.65');
    expect(text(panel('ended', { view: { ...view, status: 'cancelled' } }))).not.toContain('987.65');
    for (const b of panel('componentFailed', { busy: true }).match(/<button[^>]*>/g)!) expect(b).toContain('disabled');
  });

  it('view_state: only a mount is a form; on its way is only waited for; what waits without one is stuck, not lost', () => {
    expect(viewState({ status: 'requires_action' }, true)).toBe('mounted');
    expect(['pending', 'requires_action', 'created', 'succeeded', 'cancelled', 'failed', 'expired'].map((status) => viewState({ status }, false))).toEqual(['pending', 'stuck', 'stuck', 'settled', 'ended', 'ended', 'ended']);
  });
});

describe('a form that does not come (section 3.2)', () => {
  it('fails at the deadline and destroys a form that comes late', async () => {
    vi.useFakeTimers();
    const destroy = vi.fn();
    let mount!: (d: () => void) => void;
    const late = withinDeadline(new Promise((r) => { mount = r; }));
    const failed = expect(late).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(EMBEDDED_LOAD_TIMEOUT_MS - 1);
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    mount(destroy);
    await vi.advanceTimersByTimeAsync(0);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('gives the form when it comes in time, never fails afterwards, and passes a refusal on at once', async () => {
    vi.useFakeTimers();
    const destroy = vi.fn();
    await expect(withinDeadline(Promise.resolve(destroy))).resolves.toBe(destroy);
    await vi.advanceTimersByTimeAsync(EMBEDDED_LOAD_TIMEOUT_MS * 2);
    expect(destroy).not.toHaveBeenCalled();
    await expect(withinDeadline(Promise.reject(new Error('blocked')))).rejects.toThrow('blocked');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a_frame_without_our_page is a failure: unreadable, empty or absent', () => {
    expect(frameHasPage({ contentDocument: { querySelector: () => ({}) } as unknown as Document })).toBe(true);
    expect(frameHasPage({ contentDocument: { querySelector: () => null } as unknown as Document })).toBe(false);
    expect(frameHasPage({ contentDocument: null })).toBe(false);
    expect(frameHasPage({ get contentDocument(): Document { throw new Error('cross-origin'); } })).toBe(false);
  });

  it('every_frame_gets_a_title, now and later; the provider\'s own is kept', () => {
    const frame = (title: string | null) => ({ title, getAttribute() { return this.title; }, setAttribute(_: string, v: string) { this.title = v; } });
    const frames = [frame(null), frame('  '), frame('Secure form')];
    let later: () => void = () => undefined;
    const disconnect = vi.fn();
    class Observer { constructor(cb: () => void) { later = cb; } observe() {} disconnect = disconnect; }
    const stop = titleFrames({ querySelectorAll: () => frames } as unknown as HTMLElement, 'Card payment', Observer as unknown as typeof MutationObserver);
    expect(frames.map((f) => f.title)).toEqual(['Card payment', 'Card payment', 'Secure form']);
    frames.push(frame(null));
    later();
    expect(frames[3]!.title).toBe('Card payment');
    stop();
    expect(disconnect).toHaveBeenCalled();
  });
});

describe('the page left in another tab (section 3.1)', () => {
  const live = (over: object) => ({ status: 'requires_action', method: 'card', amountMinor: '100', currency: 'AUD', embeddedComponent: null, ...over });

  it('elsewhere_after_the_fallback: 200 with the way on, on its own component\'s page only', async () => {
    for (const [Page, mine, other] of [[SimulatorPage, 'simulator', 'stripe'], [StripePage, 'stripe', 'simulator']] as const) {
      stubPlan(live({ hostedComponent: mine }));
      const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ ref: REF }) }));
      expect(text(html)).toContain("This payment continues on the payment provider's page.");
      expect(html).toContain(`href="/checkout/${REF}"`);
      expect(html).not.toContain('Getting your payment ready');
      stubPlan(live({ hostedComponent: other }));
      await expect(Page({ params: Promise.resolve({ ref: REF }) })).rejects.toThrow('NEXT_NOT_FOUND');
    }
    expect(embeddedPageDecision('stripe', { status: 404 })).toBe('notFound');
  });

  it('another gateway is still a real 404, whose page leads to checkout and says nothing about the booking', () => {
    expect(embeddedPageDecision('stripe', { status: 200, plan: { liveAttempt: live({ hostedComponent: null }) as unknown as PaymentPlanView['liveAttempt'] } })).toBe('notFound');
    const html = renderToStaticMarkup(<NotFound />);
    expect(text(html)).toContain('This payment is not here');
    expect(html).toContain('href="/account"');
    expect(referenceInEmbeddedPath(`/pay/embedded/stripe/${REF}`)).toBe(REF);
    expect(referenceInEmbeddedPath(`/es-ES/pay/embedded/stripe/${REF}/`)).toBe(REF);
    for (const bad of ['/pay/embedded/stripe/x', `/pay/card/${REF}`, `/pay/embedded/stripe/${REF}/x`, '/pay/embedded/stripe/javascript:1']) expect(referenceInEmbeddedPath(bad), bad).toBeNull();
  });

  it('the title can take the focus, and the page gives the form the method and the methods of the plan', async () => {
    stubPlan({ ...live({}), embeddedComponent: 'stripe' });
    const html = renderToStaticMarkup(await StripePage({ params: Promise.resolve({ ref: REF }) }));
    expect(html).toMatch(/<h1 id="payment-title" tabindex="-1">Pay by card<\/h1>/);
    expect(html).toContain('<noscript>');
    for (const c of ['simulator', 'stripe']) {
      const src = readFileSync(join(__dirname, `[locale]/pay/embedded/${c}/[ref]/page.tsx`), 'utf8');
      expect(src).toContain('method={method} methods={methods}');
      expect(src).toContain('<FocusHeading id="payment-title" />');
    }
  });
});

describe('checkout with a payment that waits (section 3.4)', () => {
  const plan = (over: Partial<PaymentPlanView> = {}): PaymentPlanView => ({
    reference: REF, currency: 'AUD', payable: true, items: [{ kind: 'deposit', sequence: 1, amountMinor: '100000', dueDate: '2027-01-10', paidMinor: '0' }],
    collectedMinor: '0', outstandingMinor: '100000', overpaidMinor: '0', depositDueBy: null, nextPayable: { sequence: 1, amountMinor: '100000' }, methods: ['card', 'payid_transfer'], liveAttempt: null, manualIntent: null, ...over,
  });
  const terms = { slug: 'terms', version: 7, digest: 'a'.repeat(64), title: 'Terms', intro: '', body: 'One.', acceptedAt: null, cancellationPolicy: null } as unknown as CheckoutTermsView;
  const live = { status: 'requires_action' as const, method: 'card' as const, amountMinor: '100000', currency: 'AUD', embeddedComponent: 'stripe' as const, hostedComponent: null, resumable: true };
  const render = (p: PaymentPlanView) => renderToStaticMarkup(<CheckoutForm plan={p} initialTerms={terms} />);
  const radios = (html: string) => (html.match(/<input[^>]*type="radio"[^>]*>/g) ?? []).map((r) => [/value="([a-z_]+)"/.exec(r)![1], /checked/.test(r)]);

  it('always_offers_to_carry_on, chosen, even when no method is open', () => {
    const html = render(plan({ methods: [], liveAttempt: live }));
    expect(radios(html)).toEqual([['card', true]]);
    expect(text(html)).toContain('(the payment that is waiting)');
    expect(html).toMatch(/<button[^>]*type="submit"/);
  });

  it('says where it waits and what another method does; one that cannot be carried on is said, not promised', () => {
    expect(text(render(plan({ liveAttempt: live })))).toContain('If you choose another method, we close that payment first.');
    expect(text(render(plan({ liveAttempt: { ...live, embeddedComponent: null, hostedComponent: 'stripe' } })))).toContain("waiting for you on the payment provider's page");
    const stuck = text(render(plan({ liveAttempt: { ...live, resumable: false } })));
    expect(stuck).toContain("can't be carried on from here");
    expect(stuck).not.toContain('(the payment that is waiting)');
  });

  it('on_its_way_starts_nothing: no methods, no button, only the result', () => {
    const html = render(plan({ liveAttempt: { ...live, status: 'pending', resumable: false } }));
    expect(radios(html)).toEqual([]);
    expect(html).not.toContain('type="submit"');
    expect(html).toContain(`href="/payments/return?ref=${REF}"`);
  });

  it('the return page leads back only to a payment the API says still waits, once it has stopped asking', () => {
    const view = (status: string | null) => ({ bookingStatus: 'approved', attempt: status ? { status, method: 'card', amountMinor: '1', currency: 'AUD' } : null }) as Parameters<typeof canCarryOn>[0];
    expect(['requires_action', 'created', 'pending', 'succeeded', 'failed', null].map((s) => canCarryOn(view(s), REFRESH_MAX_TRIES))).toEqual([true, true, false, false, false, false]);
    expect(canCarryOn(view('requires_action'), REFRESH_MAX_TRIES - 1)).toBe(false);
  });
});

describe('a page the browser brings back (section 3.6)', () => {
  it('is loaded again if it was frozen, not on a normal load, and no longer once the page is left', () => {
    const page = Object.assign(new EventTarget(), { location: { reload: vi.fn() } });
    const show = (persisted: boolean) => page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    const stop = reloadOnReturn(page as unknown as Parameters<typeof reloadOnReturn>[0]);
    show(false);
    expect(page.location.reload).not.toHaveBeenCalled();
    show(true);
    expect(page.location.reload).toHaveBeenCalledTimes(1);
    stop();
    show(true);
    expect(page.location.reload).toHaveBeenCalledTimes(1);
  });
});

describe('texts', () => {
  it('exist in both languages with the same placeholders', () => {
    const flat = (o: object, p = ''): Array<[string, string]> => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[`${p}${k}`, v] as [string, string]] : flat(v as object, `${p}${k}.`)));
    const pick = (l: 'en-AU' | 'es-ES') => {
      const m = messageCatalogue(l) as unknown as { embeddedPage: object; checkout: { attempt: object; errors: object } };
      return Object.fromEntries([...flat(m.embeddedPage, 'e.'), ...flat(m.checkout.attempt, 'a.'), ...flat(m.checkout.errors, 'c.')].map(([k, v]) => [k, (v.match(/\{\w+\}/g) ?? []).sort().join()]));
    };
    expect(pick('es-ES')).toEqual(pick('en-AU'));
  });
});
