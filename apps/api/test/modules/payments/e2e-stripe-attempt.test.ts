// Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 16, point 8): the end-to-end test's helper script makes a
// live, embedded Stripe attempt whose account can never reach Stripe; the page sees it as Stripe's, and nothing the
// API does with it calls a gateway.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, approvedBooking, cleanPayments, payingCustomer, paymentsStaff } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const run = (args: string[], env: Record<string, string> = {}) =>
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stripe-attempt.ts', ...args], { cwd: join(__dirname, '..', '..', '..'), env: { ...process.env, APP_ENV: 'test', ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('scripts/e2e-stripe-attempt.ts', () => {
  it('makes_a_live_embedded_stripe_attempt_on_a_paused_account_that_cannot_decrypt; the plan names stripe; the read never reaches Stripe', async () => {
    const b = await approvedBooking(t, admin, await pricedWorld(admin), c);
    const out = JSON.parse(run(['--reference', b.reference])) as { paymentId: string; accountId: string };
    const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: out.paymentId } });
    expect([p.status, p.adapterKey, p.presentation, p.liveBookingId, p.providerPaymentRef]).toEqual(['created', 'stripe', 'embedded', b.bookingId, null]);
    const a = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: out.accountId } });
    expect([a.status, a.embeddedCheckout, a.adapterKey]).toEqual(['paused', true, 'stripe']);
    expect(await t.prisma.routingRule.count({ where: { providerAccountId: a.id } })).toBe(0);
    const plan = await c.plan(b.reference);
    expect(plan.body.liveAttempt.embeddedComponent).toBe('stripe');
    // The read through the gateway fails before any network: the credentials do not decrypt; no mount, no secret.
    const r = await t.http().post(`/booking-requests/${b.reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ component: 'stripe' });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.body.mount).toBeUndefined();
  });

  it('refuses_outside_test_and_ci_and_a_bad_reference', () => {
    expect(() => run(['--reference', 'MT-AAAAAA'], { APP_ENV: 'development' })).toThrow();
    expect(() => run(['--reference', 'nope'])).toThrow();
  });
});
