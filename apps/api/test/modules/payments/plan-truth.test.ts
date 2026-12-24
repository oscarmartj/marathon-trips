// Task 20.fix-2 (plan docs/plans/20.fix-2-stuck-attempt.md, points B4 to B6): the payment plan says what a start would answer,
// and a simulator token that could not go into an address is never sent.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { coverageLostTaskRef } from '../../../src/modules/payments/core/refunds.service';
import type { ProviderPayment } from '../../../src/modules/payments/core/provider';
import { MailService } from '../../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';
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
    const sent = await admin.post(`/admin/payments/bookings/${b.bookingId}/payment-links`, {});
    expect(sent.status).toBe(201);
    const mail = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${sent.body.id as string}` } });
    await t.app.get(MailService).processSend(mail.id);
    const token = t.mail.sent.map((m) => /\/pay#token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1]).filter(Boolean).pop()!;
    const view = async () => (await t.http().post('/payment-links/view').set(STATE_HEADERS).send({ token })).body;
    expect((await view()).payable).toBe(true);
    await review(b.bookingId);
    expect(await view()).toMatchObject({ payable: false, notPayableReason: 'booking_payment_under_review' });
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
    // Without a payment, it is still said.
    const none = (await c.plan((await booking()).reference)).body;
    expect([none.payable, none.notPayableReason]).toEqual([false, 'no_payment_method_available']);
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
