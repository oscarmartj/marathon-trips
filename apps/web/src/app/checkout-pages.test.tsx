import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CheckoutTermsView, ManualInstructionsView, PaymentPlanView } from '@mt/shared';
import { CheckoutForm } from '@/components/checkout/checkout-form';
import { TransferInstructions } from '@/components/checkout/transfer-instructions';
import { PaymentReturn } from '@/components/checkout/payment-return';
import PaymentReturnPage from './[locale]/payments/return/page';
import { RequestConfirmation, type RequestView } from '@/components/booking/request-confirmation';

const plan = (over: Partial<PaymentPlanView> = {}): PaymentPlanView => ({
  reference: 'MT-4YRAQQ', currency: 'AUD', payable: true,
  items: [{ kind: 'deposit', sequence: 1, amountMinor: '100000', dueDate: '2027-01-10', paidMinor: '0' }, { kind: 'balance', sequence: 2, amountMinor: '32500', dueDate: '2027-04-18', paidMinor: '0' }],
  collectedMinor: '0', outstandingMinor: '132500', overpaidMinor: '0', depositDueBy: '2026-12-01T13:59:59.000Z', nextPayable: { sequence: 1, amountMinor: '100000' },
  methods: ['card', 'payid_transfer'], liveAttempt: null, manualIntent: null, ...over,
});
const terms = (over: Partial<CheckoutTermsView> = {}): CheckoutTermsView => ({ slug: 'terms', version: 7, digest: 'a'.repeat(64), title: 'Terms of booking', intro: 'Read first.', body: 'One clause.\n\nAnother clause.', acceptedAt: null, cancellationPolicy: null, ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('checkout page', () => {
  it('shows_the_apis_amounts_untouched_and_only_the_methods_it_sends', () => {
    const html = renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />);
    const t = text(html);
    expect(t).toContain('$1,000.00');
    expect(t).toContain('$325.00');
    expect(t).toContain('You will pay $1,000.00 now.');
    expect(t).toContain('Credit or debit card');
    expect(t).toContain('PayID or bank transfer');
    expect(t).not.toContain('Apple Pay');
    expect(t).not.toContain('Pay later');
    // The balance and total are never added up here: no $1,325.00.
    expect(t).not.toContain('$1,325.00');
  });

  it('a_live_attempt_is_shown_and_its_method_preselected', () => {
    const live = { status: 'requires_action' as const, method: 'payid_transfer' as const, amountMinor: '100000', currency: 'AUD' };
    const html = renderToStaticMarkup(<CheckoutForm plan={plan({ liveAttempt: live })} initialTerms={terms()} />);
    expect(text(html)).toContain('A payment is already waiting for you.');
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios.filter((r) => /checked/.test(r)).map((r) => /value="([a-z_]+)"/.exec(r)![1])).toEqual(['payid_transfer']);
    const created = text(renderToStaticMarkup(<CheckoutForm plan={plan({ liveAttempt: { ...live, status: 'created' } })} initialTerms={terms()} />));
    expect(created).toContain('A payment is already waiting for you.');
    const pending = text(renderToStaticMarkup(<CheckoutForm plan={plan({ liveAttempt: { ...live, status: 'pending' } })} initialTerms={terms()} />));
    expect(pending).toContain('is being processed');
  });

  it('a_changed_amount_from_the_api_is_shown_as_sent', () => {
    const t = text(renderToStaticMarkup(<CheckoutForm plan={plan({ nextPayable: { sequence: 1, amountMinor: '98765' } })} initialTerms={terms()} />));
    expect(t).toContain('You will pay $987.65 now.');
  });

  it('terms_are_shown_with_their_version_and_a_checkbox_that_is_not_ticked_until_accepted', () => {
    const html = renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />);
    expect(text(html)).toContain('Terms version 7');
    expect(text(html)).toContain('I have read and accept the booking terms (version 7).');
    expect(text(html)).toContain('Another clause.');
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*name="terms"/);
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
  });

  it('already_accepted_terms_show_the_date_in_brisbane_time_and_the_box_is_ticked', () => {
    const html = renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms({ acceptedAt: '2026-11-13T00:30:00.000Z' })} />);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(text(html)).toContain('You accepted these terms on 13 November 2026');
    expect(text(html)).toMatch(/10:30\s?am/i);
  });

  it('is_accessible_by_structure: a fieldset with a legend, labelled radios, a labelled checkbox, a focusable terms region, one submit button', () => {
    const html = renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />);
    expect(html).toContain('<legend>Payment method</legend>');
    expect((html.match(/<label class="choice"><input type="radio"/g) ?? []).length).toBe(2);
    expect(html).toMatch(/<label class="choice"><input type="checkbox"/);
    expect(html).toMatch(/class="terms-text" tabindex="0" role="region" aria-label="Text of the booking terms"/);
    expect((html.match(/type="submit"/g) ?? []).length).toBe(1);
    expect(html).not.toContain('<h1');
  });

  it('says_card_details_are_entered_on_the_providers_page_and_makes_no_official_claims', () => {
    const t = text(renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />));
    expect(t).toContain("We never see or store them.");
    expect(t).not.toMatch(/official|guarantee|accredit|surcharge/i);
    // No field takes a card number or an amount.
    const html = renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />);
    expect(html).not.toMatch(/name="(card|cardNumber|cvc|amount)/i);
  });
});

describe('return page', () => {
  it('starts_by_checking_and_claims_nothing_before_the_api_answers', () => {
    const t = text(renderToStaticMarkup(<PaymentReturn reference="MT-4YRAQQ" />));
    expect(t.trim()).toBe('Checking your payment…');
  });
});

describe('request page link', () => {
  const view = (status: string): RequestView => ({ reference: 'MT-4YRAQQ', status, isRequest: false, requestExpiresAt: '2026-11-19T09:23:33.035Z', departureDate: '2027-06-18', returnDate: '2027-06-21', balanceDueDate: '2027-04-18', currency: 'AUD', totalMinor: '132500', depositMinor: '100000', package: { name: { 'en-AU': 'Race weekend' } } });
  it.each([['approved', true], ['deposit_paid', true], ['requested', false], ['declined', false], ['expired', false], ['confirmed', false]])('%s has the payment link: %s', (status, has) => {
    const html = renderToStaticMarkup(<RequestConfirmation view={view(status)} />);
    expect(html.includes('href="/checkout/MT-4YRAQQ"')).toBe(has);
  });
});

const instructions = (over: Partial<ManualInstructionsView> = {}): ManualInstructionsView => ({
  method: 'payid_transfer', reference: 'MT-4YRAQQ', amountMinor: '100000', currency: 'AUD', payeeName: 'Tabiso Run Pty Ltd',
  payId: { type: 'email', value: 'pay@example.com.au' }, bank: { bsb: '062-000', accountNumber: '12345678' }, note: 'Allow one business day.',
  expiresAt: '2026-12-01T13:59:59.000Z', ...over,
});

describe('bank transfer instructions (task 3.4)', () => {
  it('shows_the_apis_payee_amount_and_reference_untouched', () => {
    const t = text(renderToStaticMarkup(<TransferInstructions instructions={instructions()} />));
    expect(t).toContain('Tabiso Run Pty Ltd');
    expect(t).toContain('pay@example.com.au');
    expect(t).toContain('062-000');
    expect(t).toContain('12345678');
    expect(t).toContain('$1,000.00');
    expect(t).toContain('MT-4YRAQQ');
    expect(t).toContain('Allow one business day.');
    expect(t).toContain('Brisbane time');
    expect(t).not.toMatch(/guaranteed|official/i);
  });

  it('leaves_out_the_payid_or_the_bank_account_when_the_api_sends_none', () => {
    const noPayId = text(renderToStaticMarkup(<TransferInstructions instructions={instructions({ payId: null, note: null })} />));
    expect(noPayId).not.toContain('PayID (');
    expect(noPayId).toContain('BSB');
    const noBank = text(renderToStaticMarkup(<TransferInstructions instructions={instructions({ bank: null })} />));
    expect(noBank).not.toContain('BSB');
    expect(noBank).toContain('PayID (email)');
  });

  it('checkout_shows_an_open_transfer_request_from_the_plan_and_none_when_there_is_not_one', () => {
    const open = text(renderToStaticMarkup(<CheckoutForm plan={plan({ manualIntent: instructions() })} initialTerms={terms()} />));
    expect(open).toContain('Pay by PayID or bank transfer');
    expect(open).toContain('Payment reference');
    const none = text(renderToStaticMarkup(<CheckoutForm plan={plan()} initialTerms={terms()} />));
    expect(none).not.toContain('Payment reference');
  });
});

describe('the payment page with no booking (task 24.14)', () => {
  it.each([undefined, 'x', ['MT-4YRAQQ', 'MT-4YRAQQ']])('with ref=%j: says to check before paying again, and leads to the account and to us', async (ref) => {
    const html = renderToStaticMarkup(await PaymentReturnPage({ searchParams: Promise.resolve({ ref }) }));
    expect(text(html)).toContain('We could not show this payment');
    expect(text(html)).toContain('If you have just paid, the payment may have gone through. Check your booking before you pay again.');
    expect(html).toContain('href="/account"');
    expect(html).not.toContain('/account/sign-in');
    expect(text(html)).toContain('Need help? Contact us: hello@tabisorun.com');
  });
});
