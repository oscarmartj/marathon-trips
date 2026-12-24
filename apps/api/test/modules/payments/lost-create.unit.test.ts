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
    // Nobody was told where to pay, so another way to pay cannot be a second payment.
    for (const text of [say('stripe', 'created', null), say('paypal', 'created', null)]) expect(text).toContain('Meanwhile the customer can pay by bank transfer');
    // Money on its way: never another payment meanwhile.
    expect(say('stripe', 'pending', 'cs_1')).toMatch(/Do not ask the customer to pay again/);
    expect(say('stripe', 'pending', 'cs_1')).not.toContain('bank transfer');
  });

  it.each([['stripe', 'requires_action'], ['stripe', 'created'], ['paypal', 'requires_action'], ['eway', 'requires_action']])('%s, %s, with a reference: the customer had a page to pay on, so another payment is offered only once the gateway shows this one was not and cannot be', (adapterKey, status) => {
    const text = say(adapterKey, status, 'ref_1');
    const sentences = text.split(/(?<=\.) /);
    const look = sentences.findIndex((x) => /^First check at the gateway whether it was paid/.test(x));
    const offers = sentences.flatMap((x, i) => (/transfer|another way|pay again/i.test(x) ? [i] : []));
    expect(look).toBeGreaterThan(-1);
    // One sentence speaks of paying again. It is a condition with both halves, and it comes after the check.
    expect(offers).toHaveLength(1);
    expect(offers[0]).toBeGreaterThan(look);
    expect(sentences[offers[0]!]).toMatch(/^Only if the gateway shows that it was not paid and can no longer be paid\b.*, ask the customer for a bank transfer/);
  });
});
