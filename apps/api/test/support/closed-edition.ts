// Task 21.4: worlds and flows for editions that close while something is being sold. Everything goes through the API.
import { randomUUID } from 'node:crypto';
import { MailService } from '../../src/platform/mail/mail.service';
import { STATE_HEADERS, createStaff, signInStaff } from './auth';
import type { TestApp } from './auth';
import { ALL_BOOKING_PERMISSIONS, requestBody } from './bookings';
import { CATALOGUE_AND_PRICING, staffClient } from './catalogue';
import { shownPolicy } from './cancellations';
import type { Client } from './catalogue';
import { ALL_CRM_PERMISSIONS, ALL_CUSTOMER_PERMISSIONS } from './crm';
import { ALL_PAYMENT_PERMISSIONS, acceptCurrentTerms, deliver, eventFor, payingCustomer, sim } from './payments';
import type { PayingCustomer, SimAccount } from './payments';
import { must, pricedWorld } from './pricing';
import type { PricedWorld } from './pricing';

export type Closing = 'cancelled' | 'completed';

export interface Sold {
  c: PayingCustomer;
  reference: string;
  bookingId: string;
}

/** Staff with every permission the flows of a sale need. */
export const salesStaff = (t: TestApp): Promise<Client> =>
  staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_CUSTOMER_PERMISSIONS, ...ALL_CRM_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS, 'common.table.use', 'common.task.read']);

/** An owner's session: only an owner switches instant booking on. */
export async function ownerClient(t: TestApp): Promise<Client> {
  const cookie = await signInStaff(t, await createStaff(t, { owner: true }));
  const send = (method: 'post' | 'patch' | 'put', path: string, body: object) => t.http()[method](path).set(STATE_HEADERS).set('Cookie', cookie).send(body);
  return {
    get: (path: string) => t.http().get(path).set('Cookie', cookie),
    post: (path: string, body: object = {}) => send('post', path, body),
    patch: (path: string, body: object) => send('patch', path, body),
    put: (path: string, body: object) => send('put', path, body),
    delete: (path: string) => t.http().delete(path).set(STATE_HEADERS).set('Cookie', cookie),
  };
}

/** Changes the edition's status by its admin route. */
export async function setEdition(admin: Client, editionId: string, status: string): Promise<Awaited<ReturnType<Client['post']>>> {
  const { version } = (await must(admin.get(`/admin/catalogue/editions/${editionId}`), 'edition')).body as { version: number };
  return admin.post(`/admin/catalogue/editions/${editionId}/status`, { status, version, reason: 'Test' });
}
export const closeEdition = async (admin: Client, w: PricedWorld, status: Closing): Promise<void> => void (await must(setEdition(admin, w.edition.id, status), `edition ${status}`));

export class SalesFlows {
  constructor(readonly t: TestApp, readonly admin: Client, readonly owner: Client, readonly acc: SimAccount) {}

  /** An open package; `manual` waits for staff to confirm after the deposit; `instant` confirms on its own. */
  async world(kind: 'auto' | 'manual' | 'instant' = 'auto'): Promise<PricedWorld> {
    const w = await pricedWorld(this.admin);
    if (kind === 'manual') {
      const { version } = (await must(this.admin.get(`/admin/catalogue/packages/${w.pkg.id}`), 'package')).body;
      await must(this.admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { version, autoConfirmOnDeposit: false }), 'manual confirmation');
    }
    if (kind === 'instant') {
      const url = `/admin/catalogue/packages/${w.pkg.id}/instant-booking`;
      const { version } = (await must(this.owner.get(url), 'instant booking')).body;
      await must(this.owner.put(url, { enabled: true, version }), 'switch instant booking on');
    }
    return w;
  }

  async requested(w: PricedWorld, c?: PayingCustomer): Promise<Sold> {
    const who = c ?? (await payingCustomer(this.t));
    // The cancellation policy the customer was shown, when the package sells under one.
    const policy = await shownPolicy(this.t, w.pkg.id);
    const res = await must(who.request(requestBody(w, policy ? { cancellationPolicy: policy } : {})), 'request', 201);
    const b = await this.t.prisma.booking.findUniqueOrThrow({ where: { reference: res.body.reference as string } });
    return { c: who, reference: b.reference, bookingId: b.id };
  }

  async approve(bookingId: string): Promise<Awaited<ReturnType<Client['post']>>> {
    const { version } = await this.booking(bookingId);
    return this.admin.post(`/admin/bookings/${bookingId}/approve`, { version });
  }

  async confirm(bookingId: string): Promise<Awaited<ReturnType<Client['post']>>> {
    const { version } = await this.booking(bookingId);
    return this.admin.post(`/admin/bookings/${bookingId}/confirm`, { version });
  }

  /** Approved by staff, with the booking terms accepted. */
  async approved(w: PricedWorld): Promise<Sold> {
    const s = await this.requested(w);
    await must(this.approve(s.bookingId), 'approve');
    await acceptCurrentTerms(this.t, s.c, s.reference);
    return s;
  }

  /** The deposit is paid by card (the booking confirms on its own unless the package is `manual`). */
  async depositPaid(w: PricedWorld): Promise<Sold> {
    const s = await this.approved(w);
    await this.payNext(s);
    return s;
  }

  async payNext(s: Sold): Promise<void> {
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
    await this.collect(s.bookingId);
  }

  /** The gateway collects the booking's latest attempt and tells us with a signed event. */
  async collect(bookingId: string): Promise<void> {
    const p = (await this.payments(bookingId)).at(-1)!;
    sim.settle(this.acc.id, p.providerPaymentRef!, 'succeeded');
    const d = await deliver(this.t, this.acc, await eventFor(this.t, this.acc, p.id));
    if (d.outcome !== 'processed') throw new Error(`webhook: ${JSON.stringify(d)}`);
  }

  booking(id: string) {
    return this.t.prisma.booking.findUniqueOrThrow({ where: { id } });
  }

  payments(bookingId: string) {
    return this.t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
  }

  sendLink(bookingId: string) {
    return this.admin.post(`/admin/payments/bookings/${bookingId}/payment-links`, {});
  }

  /** Runs the send step of a payment link's email and returns the token it carries. */
  async linkToken(linkId: string): Promise<string> {
    const email = await this.t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${linkId}` } });
    const before = this.t.mail.sent.length;
    await this.t.app.get(MailService).processSend(email.id);
    const m = this.t.mail.sent.slice(before).map((x) => /\/pay#token=([A-Za-z0-9_-]{43})/.exec(x.text)).find(Boolean);
    if (!m) throw new Error('no payment link email was sent');
    return m[1]!;
  }

  payLink(token: string) {
    return this.t.http().post('/payment-links/payments').set(STATE_HEADERS).set('Idempotency-Key', randomUUID()).send({ token, method: 'card' });
  }

  viewLink(token: string) {
    return this.t.http().post('/payment-links/view').set(STATE_HEADERS).send({ token });
  }

  /** The open staff task about an edition that was called off, as the panel's task table keeps it. */
  editionTask(editionId: string) {
    return this.t.prisma.task.findFirst({ where: { sourceRef: `bookings:edition_cancelled:${editionId}`, status: 'open', deletedAt: null } });
  }

  /** Never more places held than the pool has, and never below zero. */
  async stock(w: PricedWorld): Promise<Array<{ consumed: number; capacity: number }>> {
    return this.t.prisma.inventoryPool.findMany({ where: { editionId: w.edition.id }, select: { consumed: true, capacity: true }, orderBy: { id: 'asc' } });
  }
}
