// Task 20.fix-2 (plan docs/plans/20.fix-2-stuck-attempt.md, sections 3 and 4.1): when an attempt whose creation was lost ends.
import { describe, expect, it } from 'vitest';
import { createAdapters } from '../../../src/modules/payments/adapters';
import { PLANNED_ADAPTERS } from '../../../src/modules/payments/adapters/planned';
import { unresolvedAdvice } from '../../../src/modules/payments/core/attempt-sync.service';
import { LOST_CREATE, lostCreateClosesAt } from '../../../src/modules/payments/core/lost-create';

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 24) + minutes * 60_000);
const attempt = (expiryMinutes: number) => ({ createdAt: at(0), pendingExpiresAt: at(expiryMinutes) });

describe('a decision per adapter', () => {
  it('every adapter in the code has one, and nothing else does: a new gateway has to be thought about', () => {
    expect(Object.keys(LOST_CREATE).sort()).toEqual(createAdapters({ webOrigin: 'http://localhost:3000' }).map((a) => a.manifest.key).sort());
  });

  it('closes only where "none" is conclusive and nobody could have been told where to pay', () => {
    expect(Object.entries(LOST_CREATE).filter(([, r]) => r.closes).map(([k]) => k).sort()).toEqual(['eway', 'pin_payments', 'simulator', 'stripe', 'stripe_bnpl']);
  });

  it('an adapter nobody decided on, a planned one or a name every object has never closes', () => {
    expect(PLANNED_ADAPTERS.length).toBeGreaterThan(0);
    for (const key of ['paypal', 'airwallex', 'manual', 'something_new', 'constructor', 'toString', ...PLANNED_ADAPTERS.map((p) => p.key)]) expect([key, lostCreateClosesAt(key, attempt(60))]).toEqual([key, null]);
  });
});

describe('from when', () => {
  it.each([
    // Stripe: the later of the attempt's end and the session's (45 minutes from the row), and half an hour.
    ['stripe', 60, 90], ['stripe', 15, 75], ['stripe', 1440, 1470], ['stripe_bnpl', 60, 90], ['stripe_bnpl', 15, 75],
    // A card session of ours lives half an hour more than its attempt.
    ['pin_payments', 60, 120], ['eway', 15, 75], ['simulator', 60, 90],
  ])('%s, an attempt of %i minutes: minute %i', (key, expiry, minute) => expect(lostCreateClosesAt(key, attempt(expiry))).toEqual(at(minute)));
});

describe('what the 24-hour task says (section 4.4)', () => {
  const say = (adapterKey: string, status: string, providerPaymentRef: string | null) => unresolvedAdvice({ adapterKey, status, providerPaymentRef });
  it('each case says what to do, and only the ones that end on their own say so', () => {
    expect(say('stripe', 'created', null)).toMatch(/never received a page.*ends on its own once the gateway answers/);
    expect(say('stripe', 'created', null)).not.toMatch(/credentials/);
    expect(say('paypal', 'created', null)).toMatch(/never received a page.*does not end on its own/);
    expect(say('stripe', 'requires_action', 'cs_1')).toMatch(/Check at the gateway whether it was paid/);
    for (const text of [say('stripe', 'created', null), say('paypal', 'created', null), say('stripe', 'requires_action', 'cs_1')]) expect(text).toContain('bank transfer');
    // Money on its way: never another payment meanwhile.
    expect(say('stripe', 'pending', 'cs_1')).toMatch(/Do not ask the customer to pay again/);
    expect(say('stripe', 'pending', 'cs_1')).not.toContain('bank transfer');
  });
});
