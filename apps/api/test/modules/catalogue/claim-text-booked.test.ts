import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CrmEmails } from '../../../src/modules/crm/emails';
import { ReceiptsService } from '../../../src/modules/payments/core/receipts.service';
import { STATE_HEADERS, type TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, requestBody } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { acceptQuote, crmStaff, linkedCustomer, makeQuote, sendQuote } from '../../support/crm';
import {
  type PayingCustomer, type SimAccount, acceptCurrentTerms, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, paymentsStaff, sim, simulatorAccount,
} from '../../support/payments';
import { type PricedWorld, pricedWorld } from '../../support/pricing';

// Task 22.5, review round 2: the names a customer bought under are stored with the booking.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let acc: SimAccount;
let c: PayingCustomer;

const cat = '/admin/catalogue';
const en = (s: string) => ({ 'en-AU': s });
const CLAIM = 'Guaranteed entry weekend';
const NEUTRAL = 'Travel package';
/** A response body whose shape depends on the route; the assertions say what is expected of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;
const ok = async (r: PromiseLike<{ status: number; body: Body }>, what: string): Promise<Body> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const claim = (w: PricedWorld, enabled: boolean) =>
  ok(admin.put(`${cat}/races/${w.race.id}/claims/guaranteed_entry`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
const rename = async (w: PricedWorld, name: string) => {
  const pkg = await ok(admin.get(`${cat}/packages/${w.pkg.id}`), 'package');
  await ok(admin.patch(`${cat}/packages/${w.pkg.id}`, { version: pkg.version, name: en(name) }), 'rename');
};
/** A package named with the claim while it holds; `holds` false then switches the claim off, leaving the stored name. */
async function world(holds: boolean): Promise<PricedWorld> {
  const w = await pricedWorld(admin);
  await claim(w, true);
  const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.entryPoolId } });
  await ok(admin.patch(`${cat}/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: true, confirmationNote: 'Allocation letter' }), 'pool');
  await rename(w, CLAIM);
  if (!holds) await claim(w, false);
  return w;
}

/** Every name of the package a customer reads for one booking: views, list, email, receipt and PDF. */
async function customerReads(reference: string, who: { cookie: string }, paid: boolean) {
  const booking = await t.prisma.booking.findUniqueOrThrow({ where: { reference }, select: { id: true } });
  const view = await ok(t.http().get(`/account/bookings/${reference}`).set(STATE_HEADERS).set('Cookie', who.cookie), 'view');
  const list = await ok(t.http().get('/account/bookings').set('Cookie', who.cookie), 'list');
  const mail = await t.app.get(CrmEmails).renderBooking('requested', { tx: t.prisma, email: { relatedEntityId: booking.id, locale: 'en-AU' } } as never);
  const texts = [JSON.stringify(view), JSON.stringify(list.items.filter((i: Body) => i.reference === reference)), mail.text as string];
  if (paid) {
    const receipt = await t.prisma.receipt.findFirstOrThrow({ where: { bookingId: booking.id } });
    const pdf = await t.http().get(`/account/bookings/${reference}/documents/confirmation`).set('Cookie', who.cookie).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    texts.push(JSON.stringify(receipt.content), (pdf.body as Buffer).toString('latin1'));
  }
  return texts;
}
const expectName = (texts: string[], name: string, not: string) => {
  for (const [i, text] of texts.entries()) {
    expect(text, `surface ${i}`).toContain(name);
    expect(text, `surface ${i}`).not.toContain(not);
  }
};

async function approveAndPay(reference: string): Promise<void> {
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference } });
  if (b.status === 'requested') await ok(admin.post(`/admin/bookings/${b.id}/approve`, { version: b.version }), 'approve');
  await acceptCurrentTerms(t, c, reference);
  await ok(c.pay(reference, { method: 'card' }), 'pay');
  const p = (await t.prisma.payment.findMany({ where: { bookingId: b.id }, orderBy: { attemptNumber: 'desc' } }))[0]!;
  sim.settle(acc.id, p.providerPaymentRef!, 'succeeded');
  expect((await deliver(t, acc, await eventFor(t, acc, p.id))).outcome).toBe('processed');
  await t.app.get(ReceiptsService).sweep({ bookingIds: [b.id] });
}

describe('a booking stores the names the customer was shown', () => {
  it('claim off: the site is neutral, and so are the response, account, email, receipt and PDF of a new booking', async () => {
    const w = await world(false);
    const res = await c.request(requestBody(w));
    expect(res.status).toBe(201);
    expect(res.body.package.name['en-AU']).toBe(NEUTRAL);
    expect(JSON.stringify(res.body)).not.toContain(CLAIM);
    const { reference } = res.body;
    await approveAndPay(reference);
    expectName(await customerReads(reference, c, true), NEUTRAL, CLAIM);
  });

  it('claim on: the real name everywhere, and it stays after the claim goes off and after the package is renamed', async () => {
    const w = await world(true);
    const res = await c.request(requestBody(w));
    expect(res.status).toBe(201);
    expect(res.body.package.name['en-AU']).toBe(CLAIM);
    const { reference } = res.body;
    await approveAndPay(reference);
    await claim(w, false);
    expectName(await customerReads(reference, c, true), CLAIM, NEUTRAL);
    await rename(w, 'City break');
    expectName(await customerReads(reference, c, true), CLAIM, 'City break');
  });

  it('quote acceptance keeps the name the quote showed', async () => {
    const w = await world(false);
    const sales = await crmStaff(t);
    const { client, customerId } = await linkedCustomer(t);
    const q = await sendQuote(sales, await makeQuote(sales, customerId, w));
    const shown = await ok(t.http().get(`/quotes/${q.reference}`).set('Cookie', client.cookie), 'quote');
    expect(shown.package.name['en-AU']).toBe(NEUTRAL);
    const { bookingReference } = await ok(acceptQuote(t, client, q.reference), 'accept');
    const after = await ok(t.http().get(`/quotes/${q.reference}`).set('Cookie', client.cookie), 'accepted quote');
    expect(after.package.name['en-AU']).toBe(NEUTRAL);
    expectName(await customerReads(bookingReference, client, false), NEUTRAL, CLAIM);
  });
});
