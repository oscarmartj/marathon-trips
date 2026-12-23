// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, sections 2 and 7): the capability, the registry rules and the
// canonical idempotency body, without a database.
import { describe, expect, it } from 'vitest';
import { createAdapters } from '../../../src/modules/payments/adapters';
import { SimulatorProvider, SimulatorWorld } from '../../../src/modules/payments/adapters/simulator/simulator';
import { canonicalStartBody } from '../../../src/modules/payments/core/attempts.service';
import { embeddedManifestProblems, embedsMethod, manifestProblems } from '../../../src/modules/payments/core/registry';
import type { AdapterManifest, ProviderContext } from '../../../src/modules/payments/core/provider';

const sim = () => new SimulatorProvider({ webOrigin: 'http://localhost:3000' }, new SimulatorWorld());
const withEmbedded = (m: AdapterManifest, e: unknown, over: Partial<AdapterManifest> = {}): AdapterManifest => ({ ...m, ...over, capabilities: { ...m.capabilities, embeddedCheckout: e as never } });

describe('embeddedCheckout in the registry (C6)', () => {
  // Task 20.3 (plan 20.3, section 1): Stripe declares it too, card only; nobody else does.
  it('only_the_simulator_and_stripe_declare_it, for card only, and every manifest is valid', () => {
    const adapters = createAdapters({ webOrigin: 'http://localhost:3000' });
    expect(adapters.filter((a) => a.manifest.capabilities.embeddedCheckout).map((a) => [a.manifest.key, a.manifest.capabilities.embeddedCheckout])).toEqual([['simulator', { component: 'simulator', methods: ['card'] }], ['stripe', { component: 'stripe', methods: ['card'] }]]);
    expect(manifestProblems(adapters.map((a) => a.manifest))).toEqual([]);
    expect(embedsMethod(sim().manifest, 'card')).toBe(true);
    expect(embedsMethod(sim().manifest, 'apple_pay')).toBe(false);
    expect(embedsMethod(undefined, 'card')).toBe(false);
  });

  it('refuses: unknown component, no methods, a method not its own, a wallet, duplicates, the simulator component on a real adapter, a card-session page', () => {
    const m = sim().manifest;
    const problems = (e: unknown, over: Partial<AdapterManifest> = {}) => embeddedManifestProblems(withEmbedded(m, e, over));
    expect(problems({ component: 'simulator', methods: ['card'] })).toEqual([]);
    // Task 20.3: `stripe` is now a known component, so an unknown one is any other name.
    expect(problems({ component: 'paypal', methods: ['card'] })).toContain('simulator: unknown embedded component paypal');
    expect(problems({ component: 'simulator', methods: [] })).toContain('simulator: embedded checkout needs at least one method');
    expect(problems({ component: 'simulator', methods: ['bnpl'] })).toContain('simulator: embedded method bnpl is not one of its methods');
    expect(problems({ component: 'simulator', methods: ['apple_pay'] })).toContain('simulator: apple_pay cannot be embedded until the domain is verified');
    expect(problems({ component: 'simulator', methods: ['google_pay'] })).toContain('simulator: google_pay cannot be embedded until the domain is verified');
    expect(problems({ component: 'simulator', methods: ['card', 'card'] })).toContain('simulator: embedded methods must be unique');
    expect(problems({ component: 'simulator', methods: ['card'] }, { testOnly: false })).toContain("simulator: the simulator's embedded component is for a test-only adapter");
    expect(embeddedManifestProblems({ ...m, capabilities: { ...m.capabilities, preCardSession: true, embeddedCheckout: { component: 'simulator', methods: ['card'] } } })).toContain('simulator: a card session page cannot declare embedded checkout');
    // Through manifestProblems too.
    expect(manifestProblems([withEmbedded(m, { component: 'simulator', methods: ['apple_pay'] })])).toContain('simulator: apple_pay cannot be embedded until the domain is verified');
  });
});

describe('the simulator embeds only what it declares (C6, C7)', () => {
  const ctx = (id = crypto.randomUUID()): ProviderContext => ({ accountId: id, mode: 'test', credentials: { apiKey: 'sim_test_0123456789abcdef' }, webhookSecret: 'x'.repeat(32) });
  const input = (method: 'card' | 'apple_pay', presentation?: 'embedded' | 'redirect') => ({
    amount: { amountMinor: 100n, currency: 'AUD' }, method, idempotencyKey: `k:${crypto.randomUUID()}`, metadata: { paymentId: crypto.randomUUID(), bookingId: crypto.randomUUID() },
    returnUrl: 'http://localhost:3000/payments/return', customerCountry: 'AU', createdAt: new Date(), ...(presentation ? { presentation } : {}),
  });

  it('card_embedded_has_a_client_secret and no url; a wallet and an absent presentation redirect', async () => {
    const p = sim();
    const c = ctx();
    const e = await p.createPayment(c, input('card', 'embedded'));
    expect(e.nextAction).toEqual({ type: 'embedded', component: 'simulator', clientSecret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect((await p.createPayment(c, input('apple_pay', 'embedded'))).nextAction?.type).toBe('redirect');
    expect((await p.createPayment(c, input('card'))).nextAction?.type).toBe('redirect');
    // The hosted page refuses an embedded token, and the frame refuses a hosted one.
    const hosted = await p.createPayment(c, input('card'));
    const hostedToken = hosted.nextAction?.type === 'redirect' ? hosted.nextAction.url.split('/').pop()! : '';
    const secret = e.nextAction?.type === 'embedded' ? e.nextAction.clientSecret : '';
    expect(() => p.completeCheckout(c, secret, 'pay')).toThrow();
    expect(() => p.completeEmbedded(c, hostedToken, 'pay')).toThrow();
    expect(p.completeEmbedded(c, secret, 'pay').changed).toBe(true);
  });
});

describe('canonical idempotency body (C2)', () => {
  it('omits_the_default_presentation_and_keeps_embedded', () => {
    expect(canonicalStartBody({ method: 'card' })).toEqual({ method: 'card' });
    expect(canonicalStartBody({ method: 'card', presentation: 'redirect' })).toEqual({ method: 'card' });
    expect(canonicalStartBody({ method: 'card', presentation: 'embedded', upToSequence: 2 })).toEqual({ method: 'card', upToSequence: 2, presentation: 'embedded' });
  });
});
