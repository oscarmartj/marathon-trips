// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 4): the embedded payment page's server render.
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from 'next/navigation';
import Page from './[locale]/pay/embedded/simulator/[ref]/page';
import { EmbeddedSimulatorPayment } from '@/components/pay/embedded-simulator';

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

beforeEach(() => {
  cookie = 'mt_session=abc';
  calls.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('embedded payment page (server render)', () => {
  it('shows_the_component_for_its_own_live_attempt_with_noscript_and_a_plain_link_back', async () => {
    stubPlan(200, live('simulator'));
    const html = await render();
    expect(html).toContain('<noscript>');
    expect(html).toContain('hello@tabisorun.com');
    expect(html).toContain('Getting your payment ready');
    expect(html).toContain('href="/checkout/MT-4YRAQQ"');
    // Only a GET of the plan, with the customer's cookie: the server never POSTs (no CSRF, nothing made at the gateway).
    expect(calls).toEqual([{ url: expect.stringMatching(/\/booking-requests\/MT-4YRAQQ\/payment-plan$/), method: 'GET' }]);
  });

  it('is_a_real_404_for_another_component, a_hosted_attempt and a_foreign_or_unknown_booking', async () => {
    for (const [status, attempt] of [[200, live(null)], [200, live('stripe')], [404, null]] as const) {
      stubPlan(status, attempt);
      await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    }
    expect(notFound).toHaveBeenCalled();
  });

  it('an_address_that_cannot_be_a_booking_asks_to_sign_in_as_checkout_does, without asking the API', async () => {
    stubPlan(200, live('simulator'));
    expect(await render('../x')).toContain('Sign in with the account you booked with');
    expect(calls).toEqual([]);
  });

  it('signed_out_asks_to_sign_in, and no_live_attempt_says_not_open_with_the_result_page', async () => {
    cookie = '';
    stubPlan(200, live('simulator'));
    expect(await render()).toContain('Sign in with the account you booked with');
    cookie = 'mt_session=abc';
    stubPlan(200, null);
    const html = await render();
    expect(html).toContain('This payment is no longer open');
    expect(html).toContain('href="/payments/return?ref=MT-4YRAQQ"');
  });

  it('the_component_starts_by_loading_and_claims_nothing', () => {
    const html = renderToStaticMarkup(<EmbeddedSimulatorPayment reference="MT-4YRAQQ" />);
    expect(html).toContain('Getting your payment ready');
    expect(html.toLowerCase()).not.toMatch(/\bpaid\b|received/);
    expect(html).not.toContain('<iframe');
  });
});
