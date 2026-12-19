import { describe, expect, it } from 'vitest';
import { offerFacts, offerable } from './gateways-panel';
import { offerResultText } from '@/lib/gateway-wizard-panel';
import { t } from '@/lib/i18n-admin';

// Task 20.2 (review of the code, point 4): the gateways list's "Offer" names only what it adds, and says nothing when the
// rules could not be read (the panel then passes no facts at all, see GatewaysPanel).

const stripe = { methods: ['card', 'apple_pay', 'google_pay'] as string[] };

describe('"Offer" in the gateways list', () => {
  it('adds only the methods with no rule yet, never pay later', () => {
    expect(offerable(stripe)).toEqual(['card', 'apple_pay', 'google_pay']);
    expect(offerable(stripe, ['card', 'google_pay'])).toEqual(['apple_pay']);
    expect(offerable({ methods: ['bnpl'] })).toEqual([]);
    expect(offerable(undefined)).toEqual([]);
  });

  it('the row state: not offered with no rule; offered when activated with a rule on; nothing for a transfer or a retired account', () => {
    const paused = { adapterKey: 'stripe', status: 'paused' as const };
    expect(offerFacts(paused, undefined)).toBe('notOffered');
    expect(offerFacts(paused, { any: true, on: true, methods: ['card'] })).toBe('offeredWhenActivated');
    expect(offerFacts({ ...paused, status: 'active' }, { any: true, on: true, methods: ['card'] })).toBeNull();
    expect(offerFacts({ adapterKey: 'manual', status: 'paused' }, undefined)).toBeNull();
    expect(offerFacts({ ...paused, status: 'retired' }, undefined)).toBeNull();
  });

  it('the result names the methods only when the API added exactly those', () => {
    expect(offerResultText(1, ['apple_pay'])).toBe(t('admin.gatewaySetup.offer.done', { methods: 'Apple Pay' }));
    expect(offerResultText(1, ['card', 'apple_pay', 'google_pay'])).toBe(t('admin.gatewaySetup.offer.doneCount', { count: 1 }));
    expect(offerResultText(0, ['card'])).toBe(t('admin.gatewaySetup.offer.nothingAdded'));
  });
});
