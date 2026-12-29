import { describe, expect, it } from 'vitest';
import { acceptTermsSchema, startPaymentSchema } from '@mt/shared';
import { acceptTermsBody, checkoutErrorKey, isBookingReference, notPayableKey, outcomeOf, refreshErrorOf, safeRedirect, startPaymentBody } from './checkout';
import { messageCatalogue, t } from './i18n';

describe('checkout request bodies', () => {
  it('start_body_is_only_a_method: no amount, currency, date, card or rule key can be in it', () => {
    const body = startPaymentBody('card');
    expect(body).toEqual({ method: 'card' });
    expect(startPaymentSchema.safeParse(body).success).toBe(true);
    expect(Object.keys(body)).toEqual(['method']);
  });

  it('accept_body_carries_the_version_and_digest_the_server_gave, nothing else', () => {
    expect(acceptTermsBody({ version: 3, digest: 'a'.repeat(64) })).toEqual({ version: 3, digest: 'a'.repeat(64), cancellationPolicyDigest: null });
    // Task 6.4: the cancellation policy shown with the terms goes back with them.
    expect(acceptTermsBody({ version: 3, digest: 'a'.repeat(64), cancellationPolicy: { digest: 'b'.repeat(64) } })).toEqual({ version: 3, digest: 'a'.repeat(64), cancellationPolicyDigest: 'b'.repeat(64) });
    expect(() => acceptTermsBody({ version: 3, digest: 'a'.repeat(64), cancellationPolicy: { digest: 'nope' } })).toThrow();
    expect(() => acceptTermsBody({ version: 3, digest: 'not a digest' })).toThrow();
    expect(() => acceptTermsBody({ version: -1, digest: 'a'.repeat(64) })).toThrow();
  });
});

describe('the hand-written checks agree with the shared schemas (8.3)', () => {
  it('start_body: every method the schema takes is accepted, anything else refused by both', () => {
    for (const method of ['card', 'apple_pay', 'google_pay', 'payto', 'becs', 'payid_transfer', 'bpay', 'bnpl', 'manual_other', 'cash', '', 'CARD']) {
      const schema = startPaymentSchema.safeParse({ method }).success;
      let local = true;
      try { startPaymentBody(method as never); } catch { local = false; }
      expect(local, method).toBe(schema);
    }
  });

  it('accept_body: version and digest limits match', () => {
    const digests = ['a'.repeat(64), 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), ''];
    for (const version of [-1, 0, 1, 1_000_000, 1_000_001, 1.5]) {
      for (const digest of digests) {
        const schema = acceptTermsSchema.safeParse({ version, digest }).success;
        let local = true;
        try { acceptTermsBody({ version, digest }); } catch { local = false; }
        expect(local, `${version} ${digest.length}`).toBe(schema);
      }
    }
  });
});

describe('where the browser may be sent', () => {
  it.each([
    ['https://pay.example.com/c/abc', 'https://pay.example.com/c/abc'],
    ['http://localhost:3000/api/payments/simulator/checkout/tok', 'http://localhost:3000/api/payments/simulator/checkout/tok'],
    ['http://127.0.0.1:4000/x', 'http://127.0.0.1:4000/x'],
  ])('redirect_allows %s', (url, expected) => expect(safeRedirect(url, 'localhost')).toBe(expected));

  it.each([
    'javascript:alert(1)', 'data:text/html,<script>1</script>', '/relative/path', '//evil.example/x', 'http://evil.example/x', 'http://localhost.evil.example/x',
    'https://user:pass@pay.example.com/x', 'ftp://pay.example.com', '', 'not a url',
  ])('redirect_refuses %s', (url) => expect(safeRedirect(url, 'localhost')).toBeNull());

  it('redirect_refuses_non_strings_and_very_long_addresses', () => {
    expect(safeRedirect(undefined)).toBeNull();
    expect(safeRedirect(42)).toBeNull();
    expect(safeRedirect(`https://pay.example.com/${'a'.repeat(3000)}`)).toBeNull();
  });
});

describe('a deployed site never sends the browser to http', () => {
  it('redirect_to_http_localhost_only_from_a_page_served_from_localhost', () => {
    const sim = 'http://localhost:3000/api/payments/simulator/checkout/tok';
    expect(safeRedirect(sim, 'pay.example.com')).toBeNull();
    expect(safeRedirect(sim, undefined)).toBeNull();
    expect(safeRedirect('http://127.0.0.1:4000/x', 'shop.example.com')).toBeNull();
    expect(safeRedirect(sim, 'localhost')).toBe(sim);
    expect(safeRedirect('https://pay.example.com/c/abc', 'shop.example.com')).toBe('https://pay.example.com/c/abc');
  });
});

describe('references and messages', () => {
  it('only a booking reference names a booking', () => {
    expect(isBookingReference('MT-4YRAQQ')).toBe(true);
    for (const bad of ['MT-4YRAQ', 'mt-4yraqq', 'MT-4YRAQI', 'QT-4YRAQQ', 'MT-4YRAQQ/../x', '', undefined, ['MT-4YRAQQ']]) expect(isBookingReference(bad)).toBe(false);
  });

  it('every error the API can answer has words, and unknown ones fall back to the generic message', () => {
    const errors = (messageCatalogue().checkout as { errors: Record<string, string> }).errors;
    for (const [status, code] of [[401, undefined], [429, undefined], [409, 'terms_changed'], [409, 'terms_unavailable'], [409, 'terms_not_accepted'], [409, 'no_payment_method_available'], [409, 'approval_expired'], [409, 'edition_closed'], [409, 'booking_not_payable'], [409, 'nothing_to_pay'], [409, 'payment_attempt_in_progress'], [409, 'payment_already_recorded'], [503, 'provider_unavailable'], [409, 'busy_try_again'], [500, 'whatever'], [503, undefined]] as const) {
      expect(errors[checkoutErrorKey(status, code)], `${status} ${code}`).toBeTruthy();
    }
    expect(checkoutErrorKey(500, 'something_new')).toBe('generic');
    const reasons = (messageCatalogue().checkout as { notPayable: Record<string, string> }).notPayable;
    for (const r of ['booking_not_payable', 'approval_expired', 'nothing_to_pay', 'no_payment_method_available', 'booking_payment_under_review', undefined, 'unknown']) expect(reasons[notPayableKey(r)]).toBeTruthy();
    // Task 21.4: a race that was called off or finished says so too.
    expect([notPayableKey('edition_closed'), checkoutErrorKey(409, 'edition_closed')]).toEqual(['edition_closed', 'edition_closed']);
    expect([reasons.edition_closed, errors.edition_closed]).toEqual([expect.stringContaining('this race are closed'), expect.stringContaining('this race are closed')]);
    // Task 20.fix-2: a review says so, instead of the general sentence.
    expect(notPayableKey('booking_payment_under_review')).toBe('booking_payment_under_review');
  });

  it('no payment method has a surcharge or an official-partner claim in its words', () => {
    const text = JSON.stringify(messageCatalogue().checkout) + JSON.stringify(messageCatalogue().paymentReturn);
    expect(text).not.toMatch(/surcharge|fee|official|guarantee|accredit/i);
    expect(t('checkout.payNow', { amount: '$10.00' })).toBe('You will pay $10.00 now.');
  });
});

describe('what the return page may say', () => {
  const view = (status: string | null) => ({ bookingStatus: 'approved', attempt: status ? { status, method: 'card', amountMinor: '100', currency: 'AUD' } : null }) as Parameters<typeof outcomeOf>[0];
  it.each([
    ['succeeded', 'paid'], ['created', 'processing'], ['pending', 'processing'], ['requires_action', 'processing'],
    ['failed', 'failed'], ['cancelled', 'failed'], ['expired', 'failed'], ['voided', 'failed'], [null, 'none'],
  ])('%s is %s', (status, expected) => expect(outcomeOf(view(status))).toBe(expected));
});

describe('what the return page says when the refresh call fails', () => {
  it.each([
    [401, undefined, 'signedOut'], [404, undefined, 'signedOut'], [503, 'payment_processing_delayed', 'delayed'], [503, 'provider_unavailable', 'unavailable'],
    [503, undefined, 'unavailable'], [409, 'payment_attempt_in_progress', 'unavailable'], [429, undefined, 'network'], [500, undefined, 'network'],
  ])('%s %s is %s', (status, code, expected) => expect(refreshErrorOf(status, code)).toBe(expected));

  it('every kind has words', () => {
    const m = messageCatalogue().paymentReturn as Record<string, string>;
    for (const k of ['signedOut', 'delayed', 'unavailable', 'network']) expect(m[k]).toBeTruthy();
  });
});
