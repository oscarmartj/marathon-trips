import { randomUUID } from 'node:crypto';
import type { Test } from 'supertest';
import { STATE_HEADERS } from './auth';
import type { TestApp } from './auth';

export interface CustomerSession {
  cookie: string;
  userId: string;
}

/**
 * Test data for an @OwnedBy route on a customer resource (not `self`). `create` makes a resource that belongs to
 * customer A and returns two requests for it: A's (must succeed) and B's (must get 404, as if it did not exist).
 * `every_owned_route_rejects_other_customer` fails when a route's fixture is missing, and runs every fixture.
 */
export interface OwnedRouteFixture {
  create(t: TestApp, a: CustomerSession, b: CustomerSession): Promise<{ asOwner: () => Test; asOther: () => Test }>;
}

/** Task 0.3 has only `self` routes; later tasks add one entry per customer-resource route. */
export const OWNED_ROUTE_FIXTURES: Record<string, OwnedRouteFixture> = {
  // Task 10.3: POST /account/sessions/:sessionId/revoke. A signs in twice more; the second of those, after an emailed
  // step-up, signs out the third. B tries the same session (A's own cookie is left untouched for the other fixtures).
  'customer-session': {
    async create(t, a, b) {
      const { anotherSession, emailStepUp } = await import('./two-factor');
      const { email } = await t.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { email: true } });
      const actor = await anotherSession(t, email);
      const target = await anotherSession(t, email);
      const cookie = await emailStepUp(t, actor.cookie, email);
      const path = `/account/sessions/${target.sessionId}/revoke`;
      return { asOwner: () => t.http().post(path).set(STATE_HEADERS).set('Cookie', cookie), asOther: () => t.http().post(path).set(STATE_HEADERS).set('Cookie', b.cookie) };
    },
  },
  // Task 2.4: GET /booking-requests/:reference. Customer A sends a request for an open package; B asks for it.
  'booking-request': {
    async create(t, a, b) {
      const { bookingStaff, requestBody } = await import('./bookings');
      const { pricedWorld } = await import('./pricing');
      const w = await pricedWorld(await bookingStaff(t));
      const res = await t.http().post('/booking-requests').set(STATE_HEADERS).set('Cookie', a.cookie).set('Idempotency-Key', randomUUID()).send(requestBody(w));
      if (res.status !== 201) throw new Error(`booking request failed: ${res.status} ${JSON.stringify(res.body)}`);
      const path = `/booking-requests/${res.body.reference as string}`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  // Task 3.1: GET /booking-requests/:reference/payment-plan. A's request, approved by staff (the hook creates the plan).
  'booking-payment-plan': {
    async create(t, a, b) {
      const ref = await approvedRequestOf(t, a);
      const path = `/booking-requests/${ref}/payment-plan`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  // Task 3.5: the checkout routes of the same approved request. B asks for A's terms, accepts on A's booking, refreshes A's payment.
  'booking-checkout-terms': {
    async create(t, a, b) {
      const { ensureTerms } = await import('./payments');
      await ensureTerms(t);
      const path = `/booking-requests/${await approvedRequestOf(t, a)}/checkout-terms`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  'booking-terms-acceptance': {
    async create(t, a, b) {
      const { ensureTerms } = await import('./payments');
      const terms = await ensureTerms(t);
      const { digestOf } = await import('./payments');
      const path = `/booking-requests/${await approvedRequestOf(t, a)}/terms-acceptance`;
      const body = { version: terms.version, digest: digestOf(terms) };
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).send(body);
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'booking-payment-refresh': {
    async create(t, a, b) {
      const path = `/booking-requests/${await approvedRequestOf(t, a)}/payments/refresh`;
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).send({});
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  // Task 3.1: POST /booking-requests/:reference/payments. A pays the deposit against the simulator; B tries the same.
  'booking-payment-start': {
    async create(t, a, b) {
      const { simulatorAccount } = await import('./payments');
      await simulatorAccount(t);
      const ref = await approvedRequestOf(t, a);
      const { acceptCurrentTerms } = await import('./payments');
      await acceptCurrentTerms(t, a, ref);
      const path = `/booking-requests/${ref}/payments`;
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).set('Idempotency-Key', randomUUID()).send({ method: 'card' });
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  // Task 20.1: POST /booking-requests/:reference/payments/embedded. A starts an embedded payment on the simulator (every
  // active simulator account has the switch on only while A starts it, so routing cannot pick one without it); B reads A's.
  'booking-payment-embedded': {
    async create(t, a, b) {
      const { acceptCurrentTerms, simulatorAccount } = await import('./payments');
      await simulatorAccount(t);
      const ref = await approvedRequestOf(t, a);
      await acceptCurrentTerms(t, a, ref);
      const off = await t.prisma.providerAccount.findMany({ where: { adapterKey: 'simulator', status: 'active', embeddedCheckout: false }, select: { id: true } });
      const ids = off.map((x) => x.id);
      await t.prisma.providerAccount.updateMany({ where: { id: { in: ids } }, data: { embeddedCheckout: true } });
      try {
        const started = await t.http().post(`/booking-requests/${ref}/payments`).set(STATE_HEADERS).set('Cookie', a.cookie).set('Idempotency-Key', randomUUID()).send({ method: 'card', presentation: 'embedded' });
        if (started.status !== 201 || started.body.nextAction?.type !== 'embedded') throw new Error(`embedded fixture: start gave ${started.status}`);
      } finally {
        await t.prisma.providerAccount.updateMany({ where: { id: { in: ids } }, data: { embeddedCheckout: false } });
      }
      const path = `/booking-requests/${ref}/payments/embedded`;
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).send({ component: 'simulator' });
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  // Task 5.1: the customer area. A's booking (approved, so it has a plan) and a document of A's confirmed booking.
  'account-booking': {
    async create(t, a, b) {
      const path = `/account/bookings/${await approvedRequestOf(t, a)}`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  'account-booking-document': {
    async create(t, a, b) {
      const { customerBookingIn } = await import('./customer-portal');
      const { reference } = await customerBookingIn(t, a, 'confirmed');
      const path = `/account/bookings/${reference}/documents/confirmation`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  // Task 4.6: receipts. The list of A's booking, and one receipt of A's paid booking (paid through the simulator).
  'account-booking-receipts': {
    async create(t, a, b) {
      const path = `/account/bookings/${await approvedRequestOf(t, a)}/receipts`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  'account-booking-receipt': {
    async create(t, a, b) {
      const reference = await approvedRequestOf(t, a);
      const { acceptCurrentTerms, deliver, eventFor, onlyAccount, sim, simulatorAccount } = await import('./payments');
      const { ReceiptsService } = await import('../../src/modules/payments/core/receipts.service');
      await acceptCurrentTerms(t, a, reference);
      const acc = await simulatorAccount(t);
      await onlyAccount(t, acc.id);
      const res = await t.http().post(`/booking-requests/${reference}/payments`).set(STATE_HEADERS).set('Cookie', a.cookie).set('Idempotency-Key', randomUUID()).send({ method: 'card' });
      if (res.status !== 201) throw new Error(`payment failed: ${res.status} ${JSON.stringify(res.body)}`);
      const booking = await t.prisma.booking.findUniqueOrThrow({ where: { reference } });
      const p = (await t.prisma.payment.findMany({ where: { bookingId: booking.id } }))[0]!;
      sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
      await deliver(t, acc, await eventFor(t, acc, p.id));
      await t.app.get(ReceiptsService).sweep({ bookingIds: [booking.id] });
      const { number } = await t.prisma.receipt.findFirstOrThrow({ where: { bookingId: booking.id } });
      const path = `/account/bookings/${reference}/receipts/${number}`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  // Task 5.2: traveller details. A's booking with the deposit paid; B reads, saves and clears A's place 1.
  'account-booking-travellers': {
    async create(t, a, b) {
      const { customerBookingIn } = await import('./customer-portal');
      const { reference } = await customerBookingIn(t, a, 'deposit_paid');
      const path = `/account/bookings/${reference}/travellers`;
      return { asOwner: () => t.http().get(path).set('Cookie', a.cookie), asOther: () => t.http().get(path).set('Cookie', b.cookie) };
    },
  },
  // Task 6.3: a customer's change of their booking (preview and apply): customer A adds the tour for place 1; B tries.
  'account-booking-amendment-preview': {
    async create(t, a, b) {
      const { amendableBookingOf } = await import('./amendments');
      const { reference, body } = await amendableBookingOf(t, a);
      const path = `/account/bookings/${reference}/amendments/preview`;
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).send(body);
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'account-booking-amendment': {
    async create(t, a, b) {
      const { amendableBookingOf } = await import('./amendments');
      const { reference, body } = await amendableBookingOf(t, a);
      const preview = await t.http().post(`/account/bookings/${reference}/amendments/preview`).set(STATE_HEADERS).set('Cookie', a.cookie).send(body);
      if (preview.status !== 200) throw new Error(`amendment preview failed: ${preview.status} ${JSON.stringify(preview.body)}`);
      const path = `/account/bookings/${reference}/amendments`;
      const full = { ...body, previewDigest: preview.body.previewDigest, acceptNewPrice: true };
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).set('Idempotency-Key', randomUUID()).send(full);
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  // Task 6.4: the cancellation quote and the customer's cancellation (customers' cancellations switched on by the fixture).
  'account-booking-cancellation-quote': {
    async create(t, a, b) {
      const { policyBookingOf } = await import('./cancellations');
      const { reference } = await policyBookingOf(t, a);
      const path = `/account/bookings/${reference}/cancellation-quote`;
      const send = (s: CustomerSession) => t.http().get(path).set('Cookie', s.cookie);
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'account-booking-cancel': {
    async create(t, a, b) {
      const { policyBookingOf, setCustomerCancellations } = await import('./cancellations');
      const { reference } = await policyBookingOf(t, a);
      await setCustomerCancellations(t, true);
      const quote = await t.http().get(`/account/bookings/${reference}/cancellation-quote`).set('Cookie', a.cookie);
      if (quote.status !== 200) throw new Error(`cancellation quote failed: ${quote.status} ${JSON.stringify(quote.body)}`);
      const path = `/account/bookings/${reference}/cancel`;
      const send = (s: CustomerSession) => t.http().post(path).set(STATE_HEADERS).set('Cookie', s.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest: quote.body.quoteDigest });
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'account-booking-traveller-save': {
    async create(t, a, b) {
      const { customerBookingIn } = await import('./customer-portal');
      const { reference } = await customerBookingIn(t, a, 'deposit_paid');
      const path = `/account/bookings/${reference}/travellers/1`;
      const send = (s: CustomerSession) => t.http().put(path).set(STATE_HEADERS).set('Cookie', s.cookie).send({ givenName: 'Ana', familyName: 'Ruiz' });
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'account-booking-traveller-clear': {
    async create(t, a, b) {
      const { customerBookingIn } = await import('./customer-portal');
      const { reference } = await customerBookingIn(t, a, 'deposit_paid');
      const path = `/account/bookings/${reference}/travellers/1`;
      const send = (s: CustomerSession) => t.http().delete(path).set(STATE_HEADERS).set('Cookie', s.cookie);
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  // Task 2.5: GET /quotes/:reference. A quote sent to customer A; B asks for it.
  quote: {
    async create(t, a, b) {
      const { sentQuoteFixture } = await import('./crm');
      const ref = await sentQuoteFixture(t, a);
      return { asOwner: () => t.http().get(`/quotes/${ref}`).set('Cookie', a.cookie), asOther: () => t.http().get(`/quotes/${ref}`).set('Cookie', b.cookie) };
    },
  },
  // Task 2.5: POST /quotes/:reference/accept. A quote sent to customer A; B tries to accept it.
  'quote-accept': {
    async create(t, a, b) {
      const { sentQuoteFixture } = await import('./crm');
      const ref = await sentQuoteFixture(t, a);
      return {
        asOwner: () => t.http().post(`/quotes/${ref}/accept`).set(STATE_HEADERS).set('Cookie', a.cookie).send({}),
        asOther: () => t.http().post(`/quotes/${ref}/accept`).set(STATE_HEADERS).set('Cookie', b.cookie).send({}),
      };
    },
  },
  // Task 6.5: the waiting list entry routes. A is offered the place a holder gave up; B tries the same routes.
  'waitlist-entry': {
    async create(t, a, b) {
      const id = await offeredEntryOf(t, a);
      return { asOwner: () => t.http().get(`/waitlist/entries/${id}`).set('Cookie', a.cookie), asOther: () => t.http().get(`/waitlist/entries/${id}`).set('Cookie', b.cookie) };
    },
  },
  'waitlist-entry-accept': {
    async create(t, a, b) {
      const id = await offeredEntryOf(t, a);
      const send = (s: CustomerSession) => t.http().post(`/waitlist/entries/${id}/accept`).set(STATE_HEADERS).set('Cookie', s.cookie).send({});
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
  'waitlist-entry-withdraw': {
    async create(t, a, b) {
      const id = await offeredEntryOf(t, a);
      const send = (s: CustomerSession) => t.http().post(`/waitlist/entries/${id}/withdraw`).set(STATE_HEADERS).set('Cookie', s.cookie).send({});
      return { asOwner: () => send(a), asOther: () => send(b) };
    },
  },
};

/** Customer A is on the waiting list of a sold out package whose only place has just come back: A holds an offer. */
async function offeredEntryOf(t: TestApp, a: CustomerSession): Promise<string> {
  const { bookingStaff, requestBody } = await import('./bookings');
  const { soldOutWorld, cancelHolder } = await import('./waitlist');
  const admin = await bookingStaff(t);
  const s = await soldOutWorld(t, admin);
  const res = await t.http().post('/booking-requests').set(STATE_HEADERS).set('Cookie', a.cookie).set('Idempotency-Key', randomUUID()).send(requestBody(s.w));
  if (res.status !== 201) throw new Error(`join failed: ${res.status} ${JSON.stringify(res.body)}`);
  const entry = await t.prisma.waitlistEntry.findFirstOrThrow({ where: { customer: { userId: a.userId }, packageId: s.w.pkg.id } });
  await cancelHolder(t, s);
  return entry.id;
}

/** A booking request by customer A for a fresh priced package, approved by staff. Returns its reference. */
async function approvedRequestOf(t: TestApp, a: CustomerSession): Promise<string> {
  const { requestBody } = await import('./bookings');
  const { paymentsStaff } = await import('./payments');
  const { pricedWorld } = await import('./pricing');
  const admin = await paymentsStaff(t);
  const w = await pricedWorld(admin);
  const res = await t.http().post('/booking-requests').set(STATE_HEADERS).set('Cookie', a.cookie).set('Idempotency-Key', randomUUID()).send(requestBody(w));
  if (res.status !== 201) throw new Error(`booking request failed: ${res.status} ${JSON.stringify(res.body)}`);
  const booking = await t.prisma.booking.findUniqueOrThrow({ where: { reference: res.body.reference as string } });
  const ok = await admin.post(`/admin/bookings/${booking.id}/approve`, { version: booking.version });
  if (ok.status !== 200) throw new Error(`approve failed: ${ok.status} ${JSON.stringify(ok.body)}`);
  return booking.reference;
}
