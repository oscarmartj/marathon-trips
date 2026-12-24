// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3.3, 3.4 and 6.3): what the pages ask for and what they do
// with the answer.
import { describe, expect, it } from 'vitest';
import { PAYMENT_IN_PROGRESS_REASONS, startPaymentSchema } from '@mt/shared';
import type { PaymentPlanView } from '@mt/shared';
import { messageCatalogue, t } from './i18n';
import { startPaymentBody } from './checkout';
import { carryOnBody, checkoutStartBody, createKeyring, createStarter, offerAfter, offeredMethods, providerPageBody, restartBody, startErrorKey, startOutcome, transferBody, transferMethods } from './payment-start';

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
    const bodies = [checkoutStartBody('card', null), startPaymentBody('card'), checkoutStartBody('payid_transfer', null)];
    const closing = [restartBody('card'), providerPageBody('card'), transferBody('payid_transfer')];
    const first = bodies.map((b) => keys.keyFor(b));
    expect(new Set(first).size).toBe(bodies.length);
    expect(bodies.map((b) => keys.keyFor({ ...b }))).toEqual(first);
    // Those that close a payment have their own too, and keep only that one.
    const each = closing.map((b) => [keys.keyFor(b), keys.keyFor({ ...b })]);
    expect(each.every(([x, y]) => x === y)).toBe(true);
    expect(new Set([...first, ...each.map(([x]) => x)]).size).toBe(bodies.length + closing.length);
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
      for (const k of ['closing', 'unconfirmed', 'unconfirmed_expired', 'startLimit', 'underReview', 'instantUnavailable', 'instantExpired', 'instantWaiting']) expect(errors[k], `${locale} ${k}`).toContain('{contact}');
    }
    // Nobody is told to wait a moment for what the gateway never confirmed.
    for (const k of ['unconfirmed', 'unconfirmed_expired']) expect(t(`checkout.errors.${k}`, { contact: 'x' })).not.toMatch(/moment|minute|hour/i);
    // Repeating the payment helps only while it has time (task 20.fix-2): after that the API refuses it every time.
    const again = { 'en-AU': /Try your last payment again/, 'es-ES': /Vuelve a intentar el último pago/ };
    for (const [locale, words] of Object.entries(again)) {
      const { errors } = (messageCatalogue(locale as 'en-AU' | 'es-ES') as unknown as { checkout: { errors: Record<string, string> } }).checkout;
      expect([words.test(errors.unconfirmed!), words.test(errors.unconfirmed_expired!)], locale).toEqual([true, false]);
    }
    expect(t('checkout.errors.startLimit', { contact: 'x' })).toMatch(/hour/);
  });
});

describe('an instant request that takes no other payment (task 20.fix-2, B1)', () => {
  const refused = (reason: string) => ({ code: 'instant_booking_unavailable', reason });
  it.each<[string, string, Live | null, string]>([
    ['no time left, a payment waits and can be finished', 'request_expired', live(), 'instantWaiting'],
    ['no time left, and the payment that waits ran out with it', 'request_expired', live({ resumable: false }), 'instantExpired'],
    ['no time left and no payment', 'request_expired', null, 'instantExpired'],
    ['another reason, with a payment waiting', 'package_not_on_sale', live(), 'instantUnavailable'],
    ['another reason, no payment', 'stock_not_held', null, 'instantUnavailable'],
  ])('%s', (_name, reason, liveAttempt, key) => expect(startErrorKey(409, refused(reason), { liveAttempt })).toBe(key));

  it('a page that did not read the plan again never says a payment waits, and only one text does', () => {
    expect(startErrorKey(409, refused('request_expired'))).toBe('instantExpired');
    expect(startOutcome(409, refused('request_expired'), REF, HERE)).toEqual({ kind: 'error', key: 'instantExpired' });
    const says = (k: string) => /still finish the one that is waiting/.test(t(`checkout.errors.${k}`, { contact: 'x' }));
    expect(['instantUnavailable', 'instantExpired', 'instantWaiting'].map(says)).toEqual([false, false, true]);
    expect(t('checkout.errors.instantUnavailable', { contact: 'x' })).not.toMatch(/time left/);
  });
});

describe('a page that starts payments (code review, points 1, 4 and 7)', () => {
  type Answer = { status: number; body: { code?: string; reason?: string; nextAction?: unknown; manual?: unknown } };
  const plan = (liveAttempt: Live | null, methods: PaymentPlanView['methods'] = ['card', 'payid_transfer']) => ({ methods, liveAttempt }) as unknown as PaymentPlanView;
  /** A server that answers in order, and what it was sent. */
  function page(answers: Answer[], plans: Array<PaymentPlanView | null | Error> = []) {
    let n = 0;
    const sent: Array<{ body: unknown; key: string }> = [];
    let reads = 0;
    const start = createStarter<Answer>({
      keys: createKeyring(() => `key-${(n += 1)}`),
      send: async (body, key) => {
        sent.push({ body, key });
        return answers[sent.length - 1]!;
      },
      readPlan: async () => {
        const p = plans[reads++];
        if (p instanceof Error) throw p;
        return p ?? null;
      },
    });
    return { start, sent, reads: () => reads };
  }
  const card = checkoutStartBody('card', null);
  const transfer = checkoutStartBody('payid_transfer', null);
  const unavailable: Answer = { status: 503, body: { code: 'provider_unavailable' } };

  it('a_transfer_and_then_the_balance_from_the_same_page: a fresh key and the plan read again', async () => {
    const after = plan(null);
    const p = page([{ status: 201, body: { manual: {} } }, { status: 201, body: { manual: {} } }], [after, after]);
    expect((await p.start(transfer)).plan).toBe(after);
    await p.start(transfer);
    expect(p.sent.map((s) => s.key)).toEqual(['key-1', 'key-2']);
    expect(p.reads()).toBe(2);
  });

  it.each<[string, Answer]>([
    ['settled or closed, with nowhere to go', { status: 201, body: {} }],
    ['recorded meanwhile', { status: 409, body: { code: 'payment_already_recorded' } }],
    ['the live payment cannot go on (stored under the key, it would answer the same for ever)', { status: 409, body: { code: 'payment_attempt_in_progress' } }],
  ])('a_request_that_is_over_gives_up_its_key: %s', async (_name, answer) => {
    const p = page([answer, answer]);
    await p.start(card);
    await p.start(card);
    expect(p.sent.map((s) => s.key)).toEqual(['key-1', 'key-2']);
  });

  it.each<[string, Answer]>([
    ['on its way to the payment page', { status: 201, body: { nextAction: { type: 'redirect', url: 'https://x.example/' } } }],
    ['the provider is down', unavailable],
    ['too many starts', { status: 429, body: { code: 'rate_limited' } }],
  ])('a_request_that_may_still_be_the_same_keeps_its_key: %s', async (_name, answer) => {
    const p = page([answer, answer]);
    await p.start(card);
    await p.start(card);
    expect(p.sent.map((s) => s.key)).toEqual(['key-1', 'key-1']);
  });

  it('a_lost_answer_keeps_its_key', async () => {
    const keys: string[] = [];
    let n = 0;
    const start = createStarter({ keys: createKeyring(() => `key-${(n += 1)}`), send: async (_b, key) => { keys.push(key); throw new TypeError('failed to fetch'); } });
    await expect(start(card)).rejects.toThrow('failed to fetch');
    await expect(start(card)).rejects.toThrow('failed to fetch');
    expect(keys).toEqual(['key-1', 'key-1']);
  });

  it('refused_over_a_stale_key_then_told_why: the second try is a new request, and it can close the payment that waits', async () => {
    const waits = plan(live({ resumable: false }));
    const p = page([{ status: 409, body: { code: 'payment_attempt_in_progress' } }, { status: 409, body: { code: 'payment_attempt_in_progress', reason: 'waiting' } }], [waits, waits]);
    expect((await p.start(card)).offer).toBeNull();
    const second = await p.start(card);
    expect([second.offer, second.plan]).toEqual(['restart', waits]);
    expect(p.sent[1]!.key).not.toBe(p.sent[0]!.key);
  });

  it('a_503_in_checkout_offers_the_providers_page when the payment is one of our page\'s, with the fallback\'s body', async () => {
    const ours = plan(live({ embeddedComponent: 'stripe', hostedComponent: null }));
    const p = page([unavailable, unavailable], [ours, ours]);
    const r = await p.start(card);
    expect([r.offer, r.plan]).toEqual(['providerPage', ours]);
    await p.start(providerPageBody(ours.liveAttempt!.method));
    expect(p.sent[1]!.body).toEqual({ method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    expect(p.sent[1]!.key).not.toBe(p.sent[0]!.key);
  });

  it('and nothing when that could not help: no payment of our page, one on its way, its method closed, no plan, another answer', async () => {
    const ours = live({ embeddedComponent: 'stripe' });
    for (const next of [plan(null), plan(live({ embeddedComponent: null })), plan({ ...ours, status: 'pending' }), plan(ours, ['payid_transfer']), null, new Error('network')]) {
      expect((await page([unavailable], [next]).start(card)).offer).toBeNull();
    }
    for (const reason of ['processing', 'closing', 'unconfirmed', 'unconfirmed_expired']) expect(offerAfter({ status: 409, body: { code: 'payment_attempt_in_progress', reason } }, plan(ours))).toBeNull();
    expect(offerAfter({ status: 429, body: {} }, plan(ours))).toBeNull();
    // Task 20.fix-2 (B2): a 503 about money already in, or one nobody explains, never offers another page to pay on.
    for (const code of ['payment_processing_delayed', undefined]) expect(offerAfter({ status: 503, body: { code } }, plan(ours))).toBeNull();
    expect(offerAfter({ status: 503, body: { code: 'provider_unavailable' } }, plan(ours))).toBe('providerPage');
  });

  it('a_request_that_closes_the_payment_forgets_the_other_keys (task 20.fix-2, B3): after two 503s, the first button is a new request', async () => {
    const ours = plan(live({ embeddedComponent: 'stripe', hostedComponent: null }));
    const p = page([unavailable, unavailable, unavailable, unavailable], [ours, ours, ours, ours]);
    await p.start(card);
    await p.start(providerPageBody('card'));
    await p.start(providerPageBody('card'));
    await p.start(card);
    // Its own key is kept for its retry; the payment it may have closed is not asked for again.
    expect(p.sent.map((s) => s.key)).toEqual(['key-1', 'key-2', 'key-2', 'key-3']);
  });
});
