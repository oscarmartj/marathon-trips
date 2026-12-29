// Task 10.4, pure parts (plan docs/plans/10.4-instant-booking.md, sections 4 and 12): which requests and which gateway
// accounts can confirm a booking on their own, and the state machine's new event.
import { describe, expect, it } from 'vitest';
import type { PaymentMethod } from '@mt/shared';
import { AUTOMATION_EVENT_TYPES, PAYMENT_METHODS, triggerOf } from '@mt/shared';
import { BOOKING_EVENT_TABLE, BOOKING_EVENTS, INSTANT_INELIGIBILITY, instantEligibility } from '../../../src/modules/bookings';
import type { InstantFacts } from '../../../src/modules/bookings';
import { BOOKING_MAIL_STATES } from '../../../src/modules/crm/emails';
import { adapterOptions, createAdapters } from '../../../src/modules/payments/adapters';
import { INSTANT_METHODS, instantCapable, instantManifestProblems } from '../../../src/modules/payments/core/instant';
import type { AdapterManifest } from '../../../src/modules/payments/core/provider';
import { manifestProblems } from '../../../src/modules/payments/core/registry';

const at = new Date('2027-03-01T00:00:00.000Z'); // 10:00 on 1 March in Brisbane
const ok: InstantFacts = {
  status: 'requested', fromCatalogue: true, instantBooking: true, editionClosed: false, packageDeleted: false, saleStatus: 'open',
  requestExpiresAt: new Date(at.getTime() + 1), departureDate: '2027-03-02', totalMinor: 100_000n, depositMinor: 20_000n, claimsNotHeld: 0,
};

describe('instant_eligibility_table (plan 10.4, section 4)', () => {
  const cases: Array<[string, Partial<InstantFacts>, (typeof INSTANT_INELIGIBILITY)[number] | null]> = [
    ['eligible', {}, null],
    ['approved', { status: 'approved' }, 'not_requested'],
    ['declined', { status: 'declined' }, 'not_requested'],
    ['expired', { status: 'expired' }, 'not_requested'],
    ['bespoke', { fromCatalogue: false }, 'not_catalogue'],
    ['instant off', { instantBooking: false }, 'instant_off'],
    ['edition closed, whatever the package says (task 21.4)', { editionClosed: true, saleStatus: 'closed' }, 'edition_closed'],
    ['package deleted', { packageDeleted: true }, 'package_not_on_sale'],
    ['sale closed', { saleStatus: 'closed' }, 'package_not_on_sale'],
    ['sale waitlist', { saleStatus: 'waitlist' }, 'package_not_on_sale'],
    ['sold out', { saleStatus: 'sold_out' }, 'package_not_on_sale'],
    ['request expires at that very instant', { requestExpiresAt: at }, 'request_expired'],
    ['request expired a millisecond ago', { requestExpiresAt: new Date(at.getTime() - 1) }, 'request_expired'],
    ['departs today in Brisbane', { departureDate: '2027-03-01' }, 'departed'],
    ['departs tomorrow in Brisbane', { departureDate: '2027-03-02' }, null],
    ['total 0', { totalMinor: 0n, depositMinor: 0n }, 'nothing_to_pay'],
    ['deposit 0', { depositMinor: 0n }, 'nothing_to_pay'],
    ['a claim no longer held', { claimsNotHeld: 1 }, 'stock_not_held'],
    // The first reason wins, in the order of the plan.
    ['instant off and expired', { instantBooking: false, requestExpiresAt: at }, 'instant_off'],
    ['approved and instant off', { status: 'approved', instantBooking: false }, 'not_requested'],
  ];
  it.each(cases)('%s', (_name, over, expected) => {
    expect(instantEligibility({ ...ok, ...over }, at)).toBe(expected);
  });

  it('the day of departure is a Brisbane day: 23:59 UTC the day before is already the departure day there', () => {
    const lateUtc = new Date('2027-03-01T14:00:00.000Z'); // midnight 2 March in Brisbane
    expect(instantEligibility({ ...ok, requestExpiresAt: new Date(lateUtc.getTime() + 1) }, lateUtc)).toBe('departed');
    expect(instantEligibility({ ...ok, requestExpiresAt: new Date(lateUtc.getTime() + 1) }, new Date(lateUtc.getTime() - 1))).toBeNull();
  });
});

const base = (over: Partial<AdapterManifest> & { caps?: Partial<AdapterManifest['capabilities']> } = {}): AdapterManifest => {
  const { caps, ...rest } = over;
  return {
    key: 'gw', displayName: 'Gateway', status: 'verified', evidence: 'docs/done/x.md', testOnly: false, cardDataHandling: 'hosted_only',
    methods: ['card', 'apple_pay', 'google_pay', 'bnpl', 'payto'], currencies: ['AUD'], countries: 'any', checkoutOrigin: 'https://gw.example',
    account: { fields: [], webhookSecret: { source: 'generated' } },
    capabilities: { refunds: 'partial', deferredCapture: false, lookupByIdempotencyKey: true, declineOutcome: 'failed', instantConfirmation: ['card', 'apple_pay', 'google_pay'], ...caps },
    ...rest,
  };
};
const live = { adapterKey: 'gw', mode: 'live' as const, status: 'active' as const };
const test = { adapterKey: 'gw', mode: 'test' as const, status: 'active' as const };

describe('instant_capable_table (plan 10.4, section 4)', () => {
  const cases: Array<[string, AdapterManifest | undefined, typeof live | typeof test | { adapterKey: string; mode: 'test' | 'live'; status: 'active' | 'paused' | 'retired' | 'archived' }, PaymentMethod, 'test' | 'live', boolean]> = [
    ['verified, live account, card, live mode', base(), live, 'card', 'live', true],
    ['verified, wallet', base(), live, 'apple_pay', 'live', true],
    ['experimental in live mode', base({ status: 'experimental' }), live, 'card', 'live', false],
    ['test-only in live mode', base({ testOnly: true }), live, 'card', 'live', false],
    ['test account in live mode', base(), test, 'card', 'live', false],
    ['experimental in test mode with a test account', base({ status: 'experimental' }), test, 'card', 'test', true],
    ['live account in test mode', base(), live, 'card', 'test', false],
    ['paused account', base(), { ...live, status: 'paused' }, 'card', 'live', false],
    ['retired account', base(), { ...live, status: 'retired' }, 'card', 'live', false],
    ['method not declared', base({ caps: { instantConfirmation: ['card'] } }), live, 'google_pay', 'live', false],
    ['no declaration', base({ caps: { instantConfirmation: undefined } }), live, 'card', 'live', false],
    ['bnpl, even if declared', base({ caps: { instantConfirmation: ['bnpl'] } }), live, 'bnpl', 'live', false],
    ['payto, even if declared', base({ caps: { instantConfirmation: ['payto'] } }), live, 'payto', 'live', false],
    ['eventless gateway', base({ caps: { gatewayEvents: 'none' } }), live, 'card', 'live', false],
    ['deferred capture', base({ caps: { deferredCapture: true } }), live, 'card', 'live', false],
    ['planned adapter', base({ status: 'planned' }), test, 'card', 'test', false],
    ['manual adapter', base({ key: 'manual', methods: ['payid_transfer'], caps: { instantConfirmation: ['payid_transfer'] } }), { ...test, adapterKey: 'manual' }, 'payid_transfer', 'test', false],
    ['manifest of another adapter', base(), { ...live, adapterKey: 'other' }, 'card', 'live', false],
    ['no manifest', undefined, live, 'card', 'live', false],
  ];
  it.each(cases)('%s', (_n, m, account, method, mode, expected) => {
    expect(instantCapable(m, account, method, mode)).toBe(expected);
  });

  it('only cards and card wallets, never a transfer, PayID, BPAY, a direct debit, buy now pay later or a manual method', () => {
    expect([...INSTANT_METHODS].sort()).toEqual(['apple_pay', 'card', 'google_pay']);
    for (const m of PAYMENT_METHODS.filter((x) => !INSTANT_METHODS.includes(x))) {
      expect(instantCapable(base({ methods: [...PAYMENT_METHODS], caps: { instantConfirmation: [m] } }), live, m, 'live')).toBe(false);
    }
  });
});

describe('manifest_problems_reject_bad_instant_declaration', () => {
  it('a declaration on a manual, eventless, deferred-capture or planned adapter, or of a method it does not take, is refused at start-up', () => {
    expect(instantManifestProblems(base())).toEqual([]);
    expect(instantManifestProblems(base({ caps: { instantConfirmation: undefined } }))).toEqual([]);
    expect(instantManifestProblems(base({ key: 'manual' }))).toContain('manual: a manual method can never confirm a booking on its own');
    expect(instantManifestProblems(base({ caps: { gatewayEvents: 'none' } }))).toContain('gw: instant confirmation needs signed gateway events');
    expect(instantManifestProblems(base({ caps: { deferredCapture: true } }))).toContain('gw: instant confirmation needs captured payments');
    expect(instantManifestProblems(base({ status: 'planned' }))).toContain('gw: a planned adapter cannot declare instant confirmation');
    expect(instantManifestProblems(base({ caps: { instantConfirmation: ['bnpl'] } }))).toContain('gw: bnpl can never confirm a booking on its own');
    expect(instantManifestProblems(base({ methods: ['card'], caps: { instantConfirmation: ['apple_pay'] } }))).toContain('gw: instant confirmation for apple_pay, which it does not take');
    // Through the registry check that runs at start-up.
    expect(manifestProblems([base({ status: 'experimental', caps: { instantConfirmation: ['payto'] } })])).toContain('gw: payto can never confirm a booking on its own');
  });

  it('the adapters in the code pass, and only the test-only simulator declares it', () => {
    const manifests = createAdapters(adapterOptions('test', 'http://localhost:3000')).map((a) => a.manifest);
    expect(manifests.flatMap(instantManifestProblems)).toEqual([]);
    expect(manifests.filter((m) => m.capabilities.instantConfirmation).map((m) => [m.key, m.testOnly])).toEqual([['simulator', true]]);
  });
});

describe('production_has_no_instant_method_today (plan 10.4, D7)', () => {
  it('in live mode no adapter in the code can confirm a booking on its own, with any method', () => {
    const manifests = createAdapters(adapterOptions('production', 'https://www.example.com')).map((a) => a.manifest);
    const capable = manifests.flatMap((m) => PAYMENT_METHODS.filter((method) => instantCapable(m, { adapterKey: m.key, mode: 'live', status: 'active' }, method, 'live')).map((method) => `${m.key}:${method}`));
    expect(capable).toEqual([]);
  });
});

describe('the state machine event (plan 10.4, D2 and A9)', () => {
  it('instant_approve_only_from_requested, to approved, like an approval', () => {
    expect(BOOKING_EVENT_TABLE.instant_approve).toEqual({ requested: 'approved' });
  });

  it('instant_approve_event_not_plain_approved_for_automations: its own event type, which no rule and no email follows', () => {
    expect(BOOKING_EVENTS.approvedInstantly).toBe('bookings.booking.approved_instantly');
    expect(triggerOf(BOOKING_EVENTS.approvedInstantly)).toBeUndefined();
    expect(AUTOMATION_EVENT_TYPES).not.toContain(BOOKING_EVENTS.approvedInstantly);
    expect((BOOKING_MAIL_STATES as readonly string[]).includes('approved_instantly')).toBe(false);
  });
});
