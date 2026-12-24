// Task 20.fix-2 (plan docs/plans/20.fix-2-stuck-attempt.md, points B4 to B6): the payment plan says what a start would answer,
// and a simulator token that could not go into an address is never sent.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { coverageLostTaskRef } from '../../../src/modules/payments/core/refunds.service';
import type { ProviderPayment } from '../../../src/modules/payments/core/provider';
import { MailService } from '../../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, expireNow, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';
import { pricedWorld } from '../../support/pricing';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  acc = await simulatorAccount(t);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  await resetGatewayHealth(t);
  await onlyAccount(t, acc.id);
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'active', embeddedCheckout: false } });
});
afterAll(async () => {
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

const booking = async () => approvedBooking(t, admin, await pricedWorld(admin), c);
/** As the refund paths leave it: the booking's review task, open. */
const review = (bookingId: string) => t.prisma.task.create({ data: { title: 'Payment review (test)', entityType: 'Booking', entityId: bookingId, source: 'system', sourceRef: coverageLostTaskRef(bookingId) } });

/** A payment link sent to the booking's customer: its token, from the email. */
async function linkFor(bookingId: string): Promise<string> {
  const sent = await admin.post(`/admin/payments/bookings/${bookingId}/payment-links`, {});
  expect(sent.status).toBe(201);
  const mail = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${sent.body.id as string}` } });
  await t.app.get(MailService).processSend(mail.id);
  return t.mail.sent.map((m) => /\/pay#token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1]).filter(Boolean).pop()!;
}
const linkView = async (token: string) => (await t.http().post('/payment-links/view').set(STATE_HEADERS).send({ token })).body;

describe('a booking under review (B5)', () => {
  it('the plan does not offer what the start refuses, with or without a payment waiting; once reviewed, it does again', async () => {
    for (const waiting of [false, true]) {
      const b = await booking();
      if (waiting) expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
      expect((await c.plan(b.reference)).body.payable).toBe(true);
      await review(b.bookingId);
      const plan = (await c.plan(b.reference)).body;
      expect([plan.payable, plan.notPayableReason, plan.liveAttempt?.resumable]).toEqual([false, 'booking_payment_under_review', waiting ? false : undefined]);
      const start = await c.pay(b.reference, { method: 'card' });
      expect([start.status, start.body.code]).toEqual([409, 'booking_payment_under_review']);
      await t.prisma.task.updateMany({ where: { sourceRef: coverageLostTaskRef(b.bookingId) }, data: { status: 'done' } });
      const later = (await c.plan(b.reference)).body;
      expect([later.payable, later.notPayableReason, later.liveAttempt?.resumable]).toEqual([true, undefined, waiting ? true : undefined]);
    }
  });

  it('nor does the page of a payment link', async () => {
    const b = await booking();
    const token = await linkFor(b.bookingId);
    expect((await linkView(token)).payable).toBe(true);
    await review(b.bookingId);
    expect(await linkView(token)).toMatchObject({ payable: false, notPayableReason: 'booking_payment_under_review' });
  });
});

describe('a payment on its way (B6)', () => {
  it('with no method open, the plan says there is a payment, not that there is no way to pay', async () => {
    const b = await booking();
    sim.queue(acc.id, 'pending');
    expect((await c.pay(b.reference, { method: 'card' })).status).toBe(201);
    await onlyAccount(t, null);
    const plan = (await c.plan(b.reference)).body;
    expect([plan.methods, plan.payable, plan.notPayableReason, plan.liveAttempt.status]).toEqual([[], true, undefined, 'pending']);
    // Nor on the page of a payment link.
    await onlyAccount(t, acc.id);
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'active' } });
    const token = await linkFor(b.bookingId);
    await onlyAccount(t, null);
    const link = await linkView(token);
    expect([link.methods, link.payable, link.notPayableReason, link.liveAttempt.status]).toEqual([[], true, undefined, 'pending']);
    // Without a payment, it is still said.
    const none = (await c.plan((await booking()).reference)).body;
    expect([none.payable, none.notPayableReason]).toEqual([false, 'no_payment_method_available']);
  });
});

describe('a link whose payment ran out of time without a reference', () => {
  it('the refusal carries no reason: the holder of a link is not told about the booking\'s payments', async () => {
    const b = await booking();
    const token = await linkFor(b.bookingId);
    const key = randomUUID();
    const pay = () => t.http().post('/payment-links/payments').set(STATE_HEADERS).set('Idempotency-Key', key).send({ token, method: 'card' });
    sim.queue(acc.id, 'timeout');
    expect((await pay()).status).toBe(503);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId: b.bookingId } });
    await expireNow(p.id);
    const before = sim.createCalls(acc.id);
    const res = await pay();
    expect([res.status, res.body.code, 'reason' in res.body]).toEqual([409, 'payment_attempt_in_progress', false]);
    expect(sim.createCalls(acc.id)).toBe(before);
  });
});

describe('the simulator\'s frame (B4)', () => {
  it('a token that is a valid secret but not a piece of an address is refused, and not repeated', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true } });
    const b = await booking();
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(201);
    const provider = t.app.get(PaymentAdapterRegistry).get('simulator')!;
    const read = provider.retrievePayment.bind(provider);
    const token = 'cs_loose%2Ftoken+with=signs';
    const spy = vi.spyOn(provider, 'retrievePayment').mockImplementation(async (ctx, by) => {
      const p = await read(ctx, by);
      return p?.nextAction?.type === 'embedded' ? ({ ...p, nextAction: { ...p.nextAction, clientSecret: token } } satisfies ProviderPayment) : p;
    });
    const ask = () => t.http().post(`/booking-requests/${b.reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ component: 'simulator' });
    const res = await ask();
    spy.mockRestore();
    expect([res.status, res.body.code]).toEqual([503, 'provider_unavailable']);
    expect(res.text).not.toMatch(/loose|token/);
    expect((await ask()).body.mount.component).toBe('simulator');
  });
});
