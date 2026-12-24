// Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, sections 4, 5 and 16): Stripe's embedded payment page, its helpers
// and the panel's switch, without a browser (the project has no DOM for tests).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from 'next/navigation';
import Page, { generateMetadata } from './[locale]/pay/embedded/stripe/[ref]/page';
import { EmbeddedStripePayment } from '@/components/pay/embedded-stripe';
import { embeddedPageErrorKey, mountStripeCheckout, safeStripeMount } from '@/lib/embedded-page';
import type { StripeFactory } from '@/lib/embedded-page';
import { embeddedSwitchView } from '@/lib/gateways-panel';
import { messageCatalogue } from '@/lib/i18n';

let cookie = 'mt_session=abc';
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => cookie }) }));
vi.mock('next/navigation', () => ({ notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); }) }));

const calls: Array<{ url: string; method: string }> = [];
function stubPlan(status: number, liveAttempt: unknown = null) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return new Response(JSON.stringify(status === 200 ? { reference: 'MT-4YRAQQ', liveAttempt } : { code: 'x' }), { status, headers: { 'content-type': 'application/json' } });
  }));
}
const live = (embeddedComponent: string | null) => ({ status: 'requires_action', method: 'card', amountMinor: '100', currency: 'AUD', embeddedComponent });
const render = async (ref = 'MT-4YRAQQ') => renderToStaticMarkup(await Page({ params: Promise.resolve({ ref }) }));

/** The shape Stripe sends (task 20.4; invented value): the session's id, `_secret_` and percent-encoded base64. */
const SECRET = `cs_test_${'a'.repeat(24)}_secret_${encodeURIComponent(`fidkdWxOYHwn${'++//Kzav'.repeat(30)}Pw==`)}`;
const PK = `pk_test_${'c'.repeat(24)}`;

beforeEach(() => {
  cookie = 'mt_session=abc';
  calls.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("Stripe's embedded page (server render)", () => {
  it('shows_the_component_with_noscript_and_the_way_back_first; only a GET of the plan', async () => {
    stubPlan(200, live('stripe'));
    const html = await render();
    expect(html).toContain('<noscript>');
    expect(html).toContain('hello@tabisorun.com');
    expect(html).toContain('Getting your payment ready');
    expect(html.indexOf('href="/checkout/MT-4YRAQQ"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="/checkout/MT-4YRAQQ"')).toBeLessThan(html.indexOf('Getting your payment ready'));
    expect(calls).toEqual([{ url: expect.stringMatching(/\/booking-requests\/MT-4YRAQQ\/payment-plan$/), method: 'GET' }]);
  });

  it('a_stripe_attempt_that_asked_embedded_with_the_switch_off_still_shows_the_page (its read then says payment_not_embedded)', async () => {
    // The API gives `stripe` for every card attempt that asked to be embedded (attempts.service embeddedComponentOf).
    stubPlan(200, live('stripe'));
    expect(await render()).toContain('Getting your payment ready');
    expect(embeddedPageErrorKey(409, 'payment_not_embedded')).toBe('notEmbedded');
  });

  it('is_a_real_404_for_the_simulator, an_attempt_that_did_not_ask, and a_foreign_or_unknown_booking', async () => {
    for (const [status, attempt] of [[200, live('simulator')], [200, live(null)], [404, null]] as const) {
      stubPlan(status, attempt);
      await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    }
    expect(notFound).toHaveBeenCalled();
  });

  it('is_never_indexed_and_sends_no_referrer', async () => {
    const m = await generateMetadata({});
    expect(m.robots).toEqual({ index: false, follow: false });
    expect(m.referrer).toBe('no-referrer');
  });

  it('the_component_starts_by_loading_and_claims_nothing', () => {
    const html = renderToStaticMarkup(<EmbeddedStripePayment reference="MT-4YRAQQ" scriptUrl="https://js.stripe.com/endive/stripe.js" />);
    expect(html).toContain('Getting your payment ready');
    expect(html.toLowerCase()).not.toMatch(/\bpaid\b|received/);
    expect(html).not.toContain('<script');
  });
});

describe('mounting Stripe (section 5)', () => {
  it('safe_mount_takes_only_the_two_shapes', () => {
    expect(safeStripeMount({ component: 'stripe', clientSecret: SECRET, publishableKey: PK })).toEqual({ clientSecret: SECRET, publishableKey: PK });
    for (const bad of [null, 'x', { component: 'simulator', clientSecret: SECRET, publishableKey: PK }, { component: 'stripe', clientSecret: 'short', publishableKey: PK },
      { component: 'stripe', clientSecret: `${SECRET}"><script>`, publishableKey: PK }, { component: 'stripe', clientSecret: `${SECRET} x`, publishableKey: PK }, { component: 'stripe', clientSecret: SECRET, publishableKey: `pk_live_${'c'.repeat(24)}` }, { component: 'stripe', clientSecret: SECRET }]) {
      expect(safeStripeMount(bad)).toBeNull();
    }
  });

  it('the_secret_goes_to_stripe_js_through_fetchClientSecret_only, after the script loads', async () => {
    const seen: unknown[] = [];
    const order: string[] = [];
    const el = {} as HTMLElement;
    const factory: StripeFactory = (key) => {
      seen.push(['key', key]);
      return {
        async createEmbeddedCheckoutPage(opts) {
          seen.push(['opts', Object.keys(opts)]);
          seen.push(['secret', await opts.fetchClientSecret()]);
          return { mount: (x) => void order.push(x === el ? 'mounted' : 'elsewhere'), destroy: () => void order.push('destroyed') };
        },
      };
    };
    const destroy = await mountStripeCheckout({ load: async () => void order.push('loaded'), stripe: () => factory, container: el }, { clientSecret: SECRET, publishableKey: PK });
    expect(seen).toEqual([['key', PK], ['opts', ['fetchClientSecret']], ['secret', SECRET]]);
    destroy();
    expect(order).toEqual(['loaded', 'mounted', 'destroyed']);
  });

  it('fails_when_the_script_is_blocked_or_stripe_is_missing', async () => {
    await expect(mountStripeCheckout({ load: async () => { throw new Error('blocked'); }, stripe: () => undefined, container: {} as HTMLElement }, { clientSecret: SECRET, publishableKey: PK })).rejects.toThrow();
    await expect(mountStripeCheckout({ load: async () => undefined, stripe: () => undefined, container: {} as HTMLElement }, { clientSecret: SECRET, publishableKey: PK })).rejects.toThrow('stripe.js missing');
    expect(embeddedPageErrorKey(409, 'embedded_component_unavailable')).toBe('componentUnavailable');
  });

  it('the_component_never_puts_the_secret_in_a_url_a_request_or_storage (static check of its source)', () => {
    const src = readFileSync(join(__dirname, '../components/pay/embedded-stripe.tsx'), 'utf8') + readFileSync(join(__dirname, '../lib/embedded-page.ts'), 'utf8');
    for (const line of src.split('\n').filter((l) => /clientSecret/.test(l))) {
      expect(line, line).not.toMatch(/\bsrc\s*=|href|location|fetch\(|api\(|localStorage|sessionStorage|document\.cookie|`[^`]*\$\{[^}]*clientSecret|console\./);
    }
    expect(src).toContain('fetchClientSecret: () => Promise.resolve(mount.clientSecret)');
    // Stripe.js comes from the shared constant (js.stripe.com), never from a bundle.
    expect(src).toContain('loadScriptOnce(scriptUrl)');
    const page = readFileSync(join(__dirname, '[locale]/pay/embedded/stripe/[ref]/page.tsx'), 'utf8');
    expect(page).toContain('scriptUrl={STRIPE_JS_URL}');
    // The client component imports only types from @mt/shared (a value would bring zod and its eval probe to the page).
    const component = readFileSync(join(__dirname, '../components/pay/embedded-stripe.tsx'), 'utf8');
    expect(component).not.toMatch(/^import \{[^}]*\} from '@mt\/shared';$/m);
    expect(src).not.toMatch(/@stripe\/stripe-js/);
  });

  it('texts_exist_in_both_languages', () => {
    for (const locale of ['en-AU', 'es-ES'] as const) {
      const c = messageCatalogue(locale) as { embeddedPage: { stripeNote: string; errors: Record<string, string> } };
      expect(c.embeddedPage.stripeNote.length).toBeGreaterThan(10);
      expect(c.embeddedPage.errors.componentFailed!.length).toBeGreaterThan(10);
      expect(c.embeddedPage.errors.componentUnavailable!.length).toBeGreaterThan(10);
    }
  });
});

describe("the panel's switch (criterion 8, review point 2)", () => {
  it('shows_where_customers_pay_and_the_one_change, with what is offered if the form fails (task 20.4); nothing for other gateways or ended accounts', () => {
    const off = embeddedSwitchView({ status: 'active', embeddedCheckout: false, embeddedCheckoutAvailable: true })!;
    expect(off.on).toBe(false);
    expect(off.where).toBe("Customers pay on the payment gateway's own page.");
    expect(off.action).toBe('Let customers pay inside this site');
    // Task 20.4: the fallback exists, so the panel no longer says to keep the switch for a test of one's own.
    expect(off.note).toMatch(/offers the gateway's own page instead/);
    expect(off.note).not.toMatch(/only to try a test payment yourself|not yet another way/);
    const on = embeddedSwitchView({ status: 'paused', embeddedCheckout: true, embeddedCheckoutAvailable: true })!;
    expect([on.on, on.where, on.action]).toEqual([true, 'Customers pay inside this site.', "Send customers to the gateway's page again"]);
    expect(embeddedSwitchView({ status: 'active', embeddedCheckout: false, embeddedCheckoutAvailable: false })).toBeNull();
    expect(embeddedSwitchView({ status: 'retired', embeddedCheckout: true, embeddedCheckoutAvailable: true })).toBeNull();
    expect(embeddedSwitchView({ status: 'archived', embeddedCheckout: false, embeddedCheckoutAvailable: true })).toBeNull();
  });
});
