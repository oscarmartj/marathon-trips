// Task 10.4: what the customer sees of instant booking (plan docs/plans/10.4-instant-booking.md, section 11). The page
// offers to pay only when the API's plan says `instant`, and nothing reads as confirmed unless the status is.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RequestConfirmation, type RequestView } from '@/components/booking/request-confirmation';
import { t } from '@/lib/i18n';

const view = (over: Partial<RequestView> = {}): RequestView => ({
  reference: 'MT-4YRAQQ', status: 'requested', isRequest: true, requestExpiresAt: '2026-11-19T09:23:33.035Z', departureDate: '2027-06-18', returnDate: '2027-06-21',
  balanceDueDate: '2027-04-18', currency: 'AUD', totalMinor: '132500', depositMinor: '100000', package: { name: { 'en-AU': 'Race weekend' } }, ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('instant booking on the request page', () => {
  it('the way to pay and confirm appears only when the API says the request is instant', () => {
    const on = renderToStaticMarkup(<RequestConfirmation view={view()} instant />);
    expect(on).toContain('href="/checkout/MT-4YRAQQ"');
    expect(text(on)).toContain(t('checkout.instant.payAndConfirm'));
    expect(on).toContain('Or wait and we&#x27;ll review your request.');
    // It still says first that this is a request, not a confirmed booking.
    expect(text(on).indexOf('not a confirmed booking')).toBeLessThan(text(on).indexOf(t('checkout.instant.payAndConfirm')));
    const off = renderToStaticMarkup(<RequestConfirmation view={view()} />);
    expect(off).not.toContain('/checkout/');
    expect(text(off)).not.toContain(t('checkout.instant.payAndConfirm'));
  });

  it('a booking that is no longer a request never shows the instant offer', () => {
    for (const status of ['approved', 'declined', 'expired', 'confirmed'])
      expect(text(renderToStaticMarkup(<RequestConfirmation view={view({ status, isRequest: false })} instant />))).not.toContain(t('checkout.instant.payAndConfirm'));
  });

  it('only the confirmed and later states read as confirmed; a paid request under review does not', () => {
    const confirmed = new Set(['confirmed']);
    for (const s of ['requested', 'approved', 'deposit_paid', 'confirmed', 'balance_paid', 'declined', 'expired', 'cancelled', 'refunded', 'completed'])
      expect(/\bconfirmed\b/i.test(t(`bookingRequest.status.${s}`))).toBe(confirmed.has(s));
    expect(t('paymentReturn.paidUnderReview')).not.toMatch(/confirmed/i);
  });
});
