// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3.3, 3.4 and 6.3): what the pages ask for and what they do
// with the answer.
import { describe, expect, it } from 'vitest';
import { PAYMENT_IN_PROGRESS_REASONS, startPaymentSchema } from '@mt/shared';
import type { PaymentPlanView } from '@mt/shared';
import { messageCatalogue, t } from './i18n';
import { carryOnBody, checkoutStartBody, createKeyring, offeredMethods, providerPageBody, restartBody, startErrorKey, startOutcome, transferBody, transferMethods } from './payment-start';

const REF = 'MT-4YRAQQ';
const HERE = { origin: 'http://localhost:3000', hostname: 'localhost' };
type Live = NonNullable<PaymentPlanView['liveAttempt']>;
const live = (over: Partial<Live> = {}): Live => ({ status: 'requires_action', method: 'card', amountMinor: '100', currency: 'AUD', resumable: true, ...over });

describe('the bodies', () => {
  it('say exactly what is asked, and the strict schema takes each one', () => {
    expect(checkoutStartBody('card', null)).toEqual({ method: 'card', presentation: 'embedded' });
    expect(checkoutStartBody('card', live())).toEqual({ method: 'card', presentation: 'embedded' });
    expect(checkoutStartBody('payid_transfer', live())).toEqual({ method: 'payid_transfer', replaceLiveAttempt: true });
    expect(checkoutStartBody('card', live({ method: 'apple_pay', status: 'created' }))).toEqual({ method: 'card', presentation: 'embedded', replaceLiveAttempt: true });
    // Money on its way is never asked to be closed.
    expect(checkoutStartBody('payid_transfer', live({ status: 'pending' }))).toEqual({ method: 'payid_transfer' });
    expect(restartBody('card')).toEqual({ method: 'card', presentation: 'embedded', replaceLiveAttempt: true });
    expect(providerPageBody('card')).toEqual({ method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    // Carrying on carries nothing that could close the payment (C9).
    expect(carryOnBody('card')).toEqual({ method: 'card', presentation: 'embedded' });
    expect(transferBody('manual_other')).toEqual({ method: 'manual_other', replaceLiveAttempt: true });
    for (const b of [checkoutStartBody('card', live()), restartBody('card'), providerPageBody('card'), carryOnBody('card'), transferBody('payid_transfer')]) expect(startPaymentSchema.safeParse(b).success).toBe(true);
  });

  it('one_key_per_exact_body: a repeat is the same request, another body never reuses a key, and reset starts over', () => {
    let n = 0;
    const keys = createKeyring(() => `key-${(n += 1)}`);
    const bodies = [checkoutStartBody('card', null), restartBody('card'), providerPageBody('card'), transferBody('payid_transfer'), checkoutStartBody('payid_transfer', null)];
    const first = bodies.map((b) => keys.keyFor(b));
    expect(new Set(first).size).toBe(bodies.length);
    expect(bodies.map((b) => keys.keyFor({ ...b }))).toEqual(first);
    keys.reset();
    expect(first).not.toContain(keys.keyFor(bodies[0]!));
  });

  it('offers_the_payment_that_waits even when its method takes no new payment, and only if it can be carried on', () => {
    expect(offeredMethods({ methods: [], liveAttempt: live() })).toEqual(['card']);
    expect(offeredMethods({ methods: ['payid_transfer'], liveAttempt: live() })).toEqual(['card', 'payid_transfer']);
    expect(offeredMethods({ methods: ['card'], liveAttempt: live() })).toEqual(['card']);
    expect(offeredMethods({ methods: [], liveAttempt: live({ resumable: false }) })).toEqual([]);
    expect(offeredMethods({ methods: ['card'], liveAttempt: null })).toEqual(['card']);
    expect(transferMethods(['card', 'manual_other', 'payid_transfer'])).toEqual(['manual_other', 'payid_transfer']);
  });
});

describe('the answers', () => {
  const redirect = 'https://checkout.stripe.com/c/pay/x';
  it.each([
    ['the provider\'s page', 201, { nextAction: { type: 'redirect', url: redirect } }, { kind: 'leave', url: redirect }],
    ['our page', 201, { nextAction: { type: 'embedded', url: `${HERE.origin}/pay/embedded/stripe/${REF}` } }, { kind: 'page', path: `/pay/embedded/stripe/${REF}` }],
    ['a transfer', 201, { manual: { payeeName: 'x' } }, { kind: 'checkout' }],
    ['already settled or closed', 201, {}, { kind: 'result' }],
    ['recorded meanwhile: the result, never "try again"', 409, { code: 'payment_already_recorded' }, { kind: 'result' }],
    ['an address that is not the provider\'s', 201, { nextAction: { type: 'redirect', url: 'javascript:alert(1)' } }, { kind: 'error', key: 'badRedirect' }],
    ['another booking\'s page', 201, { nextAction: { type: 'embedded', url: `${HERE.origin}/pay/embedded/stripe/MT-AAAAAA` } }, { kind: 'error', key: 'badRedirect' }],
    ['the start limit', 429, { code: 'rate_limited' }, { kind: 'error', key: 'startLimit' }],
    ['no reason (the gateway wrapper)', 409, { code: 'payment_attempt_in_progress' }, { kind: 'error', key: 'payment_attempt_in_progress' }],
    ['a reason nobody knows', 409, { code: 'payment_attempt_in_progress', reason: 'x' }, { kind: 'error', key: 'payment_attempt_in_progress' }],
    ['under review', 409, { code: 'booking_payment_under_review' }, { kind: 'error', key: 'underReview' }],
    ['the same request still running', 409, { code: 'idempotency_in_progress' }, { kind: 'error', key: 'busy' }],
    ['the provider is down', 503, { code: 'provider_unavailable' }, { kind: 'error', key: 'provider_unavailable' }],
  ])('%s', (_name, status, body, expected) => expect(startOutcome(status, body, REF, HERE)).toEqual(expected));

  it('every_reason_has_its_own_words in both languages; the ones only we can settle carry the contact', () => {
    for (const reason of PAYMENT_IN_PROGRESS_REASONS) expect(startErrorKey(409, { code: 'payment_attempt_in_progress', reason })).toBe(reason);
    for (const locale of ['en-AU', 'es-ES'] as const) {
      const errors = (messageCatalogue(locale) as unknown as { checkout: { errors: Record<string, string> } }).checkout.errors;
      for (const k of [...PAYMENT_IN_PROGRESS_REASONS, 'startLimit', 'underReview']) expect(errors[k], `${locale} ${k}`).toBeTruthy();
      for (const k of ['closing', 'unconfirmed', 'startLimit', 'underReview']) expect(errors[k]).toContain('{contact}');
    }
    // Nobody is told to wait a moment for what the gateway never confirmed.
    expect(t('checkout.errors.unconfirmed', { contact: 'x' })).not.toMatch(/moment|minute/i);
    expect(t('checkout.errors.startLimit', { contact: 'x' })).toMatch(/hour/);
  });
});
