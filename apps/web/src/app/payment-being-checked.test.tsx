// Task 22.2: a payment came in for another amount or currency and we are checking it. Every page a customer can be on says
// so, never that nothing was charged, and none offers to pay again. The API decides; the pages show what it answers.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PaymentLinkRefreshView, PaymentRefreshView } from '@mt/shared';
import { PaymentReturnPanel } from '@/components/checkout/payment-return';
import { PayLinkReturnPanel } from '@/components/pay/pay-link-return';
import { linkOutcome, payLinkErrorKey } from '@/lib/account';
import { cardPageErrorKey } from '@/lib/card-page';
import { checkoutErrorKey, notPayableKey, outcomeOf } from '@/lib/checkout';
import { embeddedPageErrorKey } from '@/lib/embedded-page';
import { messageCatalogue } from '@/lib/i18n';
import { startErrorKey } from '@/lib/payment-start';
import { secureFieldsErrorKey } from '@/lib/secure-fields-page';

const CODE = 'payment_being_checked';
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const attempt = (status: string) => ({ status, method: 'card', amountMinor: '100000', currency: 'AUD' });
const NOTHING = /nothing (?:has been|was) charged|try again|did not go through/i;

describe('the page the customer comes back to', () => {
  const view = (status: string | null, moneyOnHold: boolean) => ({ bookingStatus: 'approved', moneyOnHold, attempt: status ? attempt(status) : null }) as PaymentRefreshView;
  const page = (v: PaymentRefreshView) => renderToStaticMarkup(<PaymentReturnPanel reference="MT-4YRAQQ" view={v} tries={9} checking={false} check={() => undefined} />);

  it.each(['failed', 'succeeded', 'cancelled', 'expired', 'requires_action', null])('attempt %s with money on hold: being checked, and no way to pay again', (status) => {
    expect(outcomeOf(view(status, true))).toBe('beingChecked');
    const html = page(view(status, true));
    expect(text(html)).toMatch(/We have received a payment for this booking and we are checking it\. .*pay again.*in touch/);
    expect(text(html)).not.toMatch(NOTHING);
    expect(html).not.toContain('/checkout/');
    expect(html).not.toContain('<button');
    expect(html).toContain('href="/account/bookings/MT-4YRAQQ"');
  });

  it('without it, what the attempt says, as ever', () => {
    expect(['failed', 'succeeded', null].map((s) => outcomeOf(view(s, false)))).toEqual(['failed', 'paid', 'none']);
    const failed = page(view('failed', false));
    expect(text(failed)).toContain('Nothing has been charged.');
    expect(failed).toContain('href="/checkout/MT-4YRAQQ"');
  });
});

describe('the page a payment link comes back to', () => {
  const view = (moneyOnHold: boolean, used = false) => ({ used, moneyOnHold, attempt: attempt('failed') }) as PaymentLinkRefreshView;
  it('says the same, used or not, and does not send back to the link', () => {
    for (const used of [false, true]) {
      expect(linkOutcome(view(true, used))).toBe('beingChecked');
      const html = renderToStaticMarkup(<PayLinkReturnPanel view={view(true, used)} tries={9} checking={false} check={() => undefined} />);
      expect(text(html)).toMatch(/We have received a payment for this booking and we are checking it/);
      expect(text(html)).not.toMatch(NOTHING);
      expect(html).not.toContain('href="/pay"');
    }
    expect([linkOutcome(view(false)), linkOutcome(view(false, true))]).toEqual(['failed', 'paid']);
  });
});

describe('every other answer of the API', () => {
  it('has its own words in both languages, wherever a payment is refused for it', () => {
    const keys: Array<[string, string]> = [
      ['checkout.notPayable', notPayableKey(CODE)], ['checkout.errors', checkoutErrorKey(409, CODE)], ['checkout.errors', startErrorKey(409, { code: CODE })],
      ['payLink.errors', payLinkErrorKey(409, CODE)], ['cardPage.errors', cardPageErrorKey(409, CODE)], ['cardPage.errors', secureFieldsErrorKey(409, CODE)],
      ['embeddedPage.errors', embeddedPageErrorKey(409, CODE)],
    ];
    const says = { 'en-AU': /(?:received a payment|already come in) .*checking it.*pay again/, 'es-ES': /(?:recibido|llegado) un pago .*comprobando.*vuelvas a pagar/ };
    for (const locale of ['en-AU', 'es-ES'] as const) {
      for (const [group, key] of keys) {
        const words = `${group}.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messageCatalogue(locale));
        expect(words, `${locale} ${group}.${key}`).toMatch(says[locale]);
      }
    }
  });
});
