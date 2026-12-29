// Task 21.4 (plan docs/plans/21.4-cancelled-edition-not-sellable.md): once an edition is called off or finished, through
// its admin route, nothing new is sold for it, by any way in; what was already sold is left as it was.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentRemindersService } from '../../../src/modules/payments/core/reminders.service';
import { MailService } from '../../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, contact, customerClient, requestBody, staffCancel } from '../../support/bookings';
import { closeCatalogue, setSale } from '../../support/catalogue';
import { SalesFlows, closeEdition, ownerClient, salesStaff, setEdition } from '../../support/closed-edition';
import type { Closing } from '../../support/closed-edition';
import { acceptQuote, linkedCustomer, makeQuote, quoteConfiguration, sendQuote } from '../../support/crm';
import { acceptCurrentTerms, cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { must, pricedWorld, quoteBody } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';
import { act, cancelHolder, joinList, soldOutWorld, viewOf } from '../../support/waitlist';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let f: SalesFlows;
beforeAll(async () => {
  t = await makeApp();
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  f = new SalesFlows(t, await salesStaff(t), await ownerClient(t), acc);
  await ensureTerms(t);
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true } });
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await t.prisma.providerAccount.update({ where: { id: f.acc.id }, data: { embeddedCheckout: false } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

type Answer = { status: number; body: { code?: string } };
/** Prepares a sale while the edition is open; returns the world and the step to try once it is closed. */
type Entry = () => Promise<{ w: PricedWorld; attempt: () => PromiseLike<Answer> }>;

/** Every way in that can start or advance a sale. `docs/done/21.4.md` lists the same ones. */
const ENTRIES: Record<string, Entry> = {
  'a booking request': async () => {
    const w = await f.world();
    const c = await customerClient(t);
    return { w, attempt: () => c.request(requestBody(w)) };
  },
  'a request from someone who would join the waiting list': async () => {
    const w = await f.world();
    const c = await customerClient(t);
    return { w, attempt: () => c.request(requestBody(w, { contact: contact({ countryOfResidence: 'NZ' }) })) };
  },
  'joining the waiting list of a sold-out package': async () => {
    const { w } = await soldOutWorld(t, f.admin as never, await f.world());
    const c = await customerClient(t);
    return { w, attempt: () => c.request(requestBody(w)) };
  },
  'a public price': async () => {
    const w = await f.world();
    return { w, attempt: () => t.http().post('/pricing/quotes').set(STATE_HEADERS).send(quoteBody(w)) };
  },
  'a new quote by staff': async () => {
    const w = await f.world();
    const { customerId } = await linkedCustomer(t);
    return { w, attempt: () => f.admin.post('/admin/quotes', { customerId, configuration: quoteConfiguration(w) }) };
  },
  'sending a quote': async () => {
    const w = await f.world();
    const { customerId } = await linkedCustomer(t);
    const q = await makeQuote(f.admin, customerId, w);
    return { w, attempt: () => f.admin.post(`/admin/quotes/${q.id}/send`, { version: q.version }) };
  },
  'accepting a quote': async () => {
    const w = await f.world();
    const { client, customerId } = await linkedCustomer(t);
    const q = await sendQuote(f.admin, await makeQuote(f.admin, customerId, w));
    return { w, attempt: () => acceptQuote(t, client, q.reference) };
  },
  'accepting a waiting list offer': async () => {
    const s = await soldOutWorld(t, f.admin as never, await f.world());
    const c = await customerClient(t);
    const id = await joinList(t, c, s.w);
    await cancelHolder(t, s);
    expect((await viewOf(t, c, id)).body.status).toBe('offered');
    return { w: s.w, attempt: () => act(t, c, id, 'accept') };
  },
  'approving a request': async () => {
    const w = await f.world();
    const s = await f.requested(w);
    return { w, attempt: () => f.approve(s.bookingId) };
  },
  'accepting the terms to pay a deposit': async () => {
    const w = await f.world();
    const s = await f.requested(w);
    await must(f.approve(s.bookingId), 'approve');
    const terms = (await must(t.http().get(`/booking-requests/${s.reference}/checkout-terms`).set('Cookie', s.c.cookie), 'terms')).body;
    return {
      w,
      attempt: () => t.http().post(`/booking-requests/${s.reference}/terms-acceptance`).set(STATE_HEADERS).set('Cookie', s.c.cookie)
        .send({ version: terms.version, digest: terms.digest, cancellationPolicyDigest: terms.cancellationPolicy?.digest ?? null }),
    };
  },
  'paying the deposit of an approved booking': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    return { w, attempt: () => s.c.pay(s.reference, { method: 'card' }) };
  },
  'carrying on with a deposit already started': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    const key = randomUUID();
    await must(s.c.pay(s.reference, { method: 'card' }, key), 'start', 201);
    return { w, attempt: () => s.c.pay(s.reference, { method: 'card' }, key) };
  },
  'replacing a deposit already started': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    await must(s.c.pay(s.reference, { method: 'card' }), 'start', 201);
    return { w, attempt: () => s.c.pay(s.reference, { method: 'apple_pay', replaceLiveAttempt: true }) };
  },
  'the page that shows a deposit payment inside the site': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    await must(s.c.pay(s.reference, { method: 'card', presentation: 'embedded' }), 'start', 201);
    return { w, attempt: () => t.http().post(`/booking-requests/${s.reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', s.c.cookie).send({ component: 'simulator' }) };
  },
  'an instant booking': async () => {
    const w = await f.world('instant');
    const s = await f.requested(w);
    await acceptCurrentTerms(t, s.c, s.reference);
    return { w, attempt: () => s.c.pay(s.reference, { method: 'card' }) };
  },
  'sending a payment link for a deposit': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    return { w, attempt: () => f.sendLink(s.bookingId) };
  },
  'opening a payment link for a deposit': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    const token = await f.linkToken((await must(f.sendLink(s.bookingId), 'link', 201)).body.id);
    return { w, attempt: () => f.viewLink(token) };
  },
  'paying a deposit through a payment link': async () => {
    const w = await f.world();
    const s = await f.approved(w);
    const token = await f.linkToken((await must(f.sendLink(s.bookingId), 'link', 201)).body.id);
    return { w, attempt: () => f.payLink(token) };
  },
  'changing what a sold booking includes': async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    const { currentSnapshotVersion } = await f.booking(s.bookingId);
    return {
      w,
      attempt: () => f.admin.post(`/admin/bookings/${s.bookingId}/amendments/preview`, {
        expectedSnapshotVersion: currentSnapshotVersion, rooms: [{ roomOptionId: w.roomId, travellers: [{ keepSlot: 1 }, { keepSlot: 2 }] }], extraNightsBefore: 0, extraNightsAfter: 0,
        extras: [{ extraId: w.extraId, travellerSlots: [1] }], reasonCode: 'customer_request',
      }),
    };
  },
  'putting a package on sale': async () => {
    const w = await f.world();
    await must(setSale(f.admin, w.pkg.id, 'closed'), 'close');
    return { w, attempt: () => setSale(f.admin, w.pkg.id, 'open') };
  },
};

const CLOSINGS: Closing[] = ['cancelled', 'completed'];

/** What a refused step must leave as it was. */
const state = async (w: PricedWorld) => ({
  bookings: (await t.prisma.booking.findMany({ where: { packageId: w.pkg.id }, select: { id: true, status: true, version: true, totalMinor: true, currentSnapshotVersion: true }, orderBy: { id: 'asc' } })),
  payments: (await t.prisma.payment.findMany({ where: { booking: { packageId: w.pkg.id } }, select: { id: true, amountMinor: true }, orderBy: { id: 'asc' } })),
  waitlist: await t.prisma.waitlistEntry.findMany({ where: { packageId: w.pkg.id }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
  links: await t.prisma.paymentLink.count({ where: { booking: { packageId: w.pkg.id } } }),
  quotes: await t.prisma.quote.findMany({ where: { packageId: w.pkg.id }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
  stock: await f.stock(w),
});

describe('nothing new is sold once the edition is closed', () => {
  it.each(CLOSINGS.flatMap((status) => Object.keys(ENTRIES).map((name) => [status, name] as const)))('%s: %s is a 409 edition_closed and changes nothing', async (status, name) => {
    const { w, attempt } = await ENTRIES[name]!();
    await closeEdition(f.admin, w, status);
    const before = await state(w);
    const res = await attempt();
    expect([res.status, res.body.code]).toEqual([409, 'edition_closed']);
    expect(await state(w)).toEqual(before);
  });

  it('every one of those steps works while the edition is open', async () => {
    const answers: Record<string, number> = {};
    for (const [name, entry] of Object.entries(ENTRIES)) answers[name] = (await (await entry()).attempt()).status;
    expect(Object.entries(answers).filter(([, s]) => s !== 200 && s !== 201)).toEqual([]);
  }, 300_000);

  it.each(CLOSINGS)('%s: places that come back are not offered to the waiting list, and an offer email still queued is not sent', async (status) => {
    const s = await soldOutWorld(t, f.admin as never, await f.world(), 2);
    const [first, second] = [await customerClient(t), await customerClient(t)];
    const offered = await joinList(t, first, s.w);
    const waiting = await joinList(t, second, s.w);
    await cancelHolder(t, s, s.holderBookingIds[0]);
    expect((await viewOf(t, first, offered)).body.status).toBe('offered');
    await closeEdition(f.admin, s.w, status);
    await cancelHolder(t, s, s.holderBookingIds[1], status === 'cancelled' ? true : undefined);
    expect((await viewOf(t, second, waiting)).body).toMatchObject({ status: 'waiting', editionClosed: true });
    // The offer already made says it can no longer be taken, has no price, and its email stays unsent.
    expect((await viewOf(t, first, offered)).body).toMatchObject({ status: 'offered', editionClosed: true, price: null });
    const email = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `waitlist:offer:${offered}` } });
    const sent = t.mail.sent.length;
    await t.app.get(MailService).processSend(email.id).catch(() => undefined);
    expect(t.mail.sent.length).toBe(sent);
    // Declining gives the places back and nobody is offered them.
    await must(act(t, first, offered, 'withdraw'), 'withdraw');
    expect((await viewOf(t, second, waiting)).body.status).toBe('waiting');
    for (const p of await f.stock(s.w)) expect(p.consumed).toBe(0);
  });

  it.each(CLOSINGS)('%s: a retry of a request sent before the edition closed still answers with that request', async (status) => {
    const w = await f.world();
    const c = await customerClient(t);
    const key = randomUUID();
    const first = await must(c.request(requestBody(w), key), 'request', 201);
    await closeEdition(f.admin, w, status);
    const again = await c.request(requestBody(w), key);
    expect([again.status, again.body.reference]).toEqual([first.status, first.body.reference]);
    expect(await t.prisma.booking.count({ where: { packageId: w.pkg.id } })).toBe(1);
  });
});

describe('what the public sees', () => {
  const publicPackage = async (w: PricedWorld) => {
    const race = (await must(t.http().get(`/catalogue/races/${w.race.slug}`), 'race')).body;
    const pkg = (await must(t.http().get(`/catalogue/races/${w.race.slug}/editions/${w.edition.year}/packages/${w.pkg.slug}`), 'package')).body;
    const listed = race.editions[0].packages[0];
    return { edition: race.editions[0].status, listed: listed.saleStatus, from: listed.fromPrice, page: pkg.saleStatus };
  };

  it.each(CLOSINGS.flatMap((s) => (['open', 'coming_soon', 'sold_out', 'waitlist'] as const).map((sale) => [s, sale] as const)))('%s: a package that was %s is shown closed, without a price', async (status, sale) => {
    // coming_soon is only reached from draft: that one starts unopened.
    const world = sale === 'coming_soon' ? await pricedWorld(f.admin, { open: false }) : await f.world();
    if (sale !== 'open') await must(setSale(f.admin, world.pkg.id, sale), sale);
    expect(await publicPackage(world)).toMatchObject({ edition: 'announced', listed: sale, page: sale });
    await closeEdition(f.admin, world, status);
    expect(await publicPackage(world)).toEqual({ edition: status, listed: 'closed', from: null, page: 'closed' });
  });

  it('staff still see the status the package itself has, and that it cannot open', async () => {
    const w = await f.world();
    await closeEdition(f.admin, w, 'cancelled');
    expect((await f.admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body.saleStatus).toBe('open');
    const r = (await must(f.admin.get(`/admin/catalogue/packages/${w.pkg.id}/readiness`), 'readiness')).body;
    expect([r.ready, r.canOpenNow, r.missing.map((m: { code: string }) => m.code)]).toEqual([false, false, ['edition_closed']]);
    // Closing it, and correcting its words, still work.
    const { version } = (await f.admin.get(`/admin/catalogue/packages/${w.pkg.id}`)).body;
    await must(f.admin.patch(`/admin/catalogue/packages/${w.pkg.id}`, { version, name: { 'en-AU': 'Called off weekend' } }), 'rename');
    await must(setSale(f.admin, w.pkg.id, 'closed'), 'close');
  });

  it('a quote that was sent can no longer be accepted, and its page says so', async () => {
    const w = await f.world();
    const { client, customerId } = await linkedCustomer(t);
    const q = await sendQuote(f.admin, await makeQuote(f.admin, customerId, w));
    const read = () => t.http().get(`/quotes/${q.reference}`).set('Cookie', client.cookie);
    expect((await read()).body.acceptable).toBe(true);
    await closeEdition(f.admin, w, 'cancelled');
    expect((await read()).body).toMatchObject({ acceptable: false, status: 'sent', editionClosed: true });
  });
});

describe('bookings that were already sold', () => {
  it.each(CLOSINGS)('%s: the change alters none of them, and the customer still sees theirs', async (status) => {
    const w = await f.world('manual');
    const all = [await f.requested(w), await f.approved(w), await f.depositPaid(w)];
    const confirmed = await f.depositPaid(w);
    await must(f.confirm(confirmed.bookingId), 'confirm');
    const rows = () => t.prisma.booking.findMany({ where: { packageId: w.pkg.id }, orderBy: { id: 'asc' } });
    const before = await rows();
    const stock = await f.stock(w);
    await closeEdition(f.admin, w, status);
    expect(await rows()).toEqual(before);
    expect(await f.stock(w)).toEqual(stock);
    for (const s of [...all, confirmed]) expect((await s.c.get(s.reference)).status).toBe(200);
  });

  it('cancelled: no balance is asked for or taken, by any way', async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    expect((await s.c.plan(s.reference)).body.payable).toBe(true);
    const token = await f.linkToken((await must(f.sendLink(s.bookingId), 'link', 201)).body.id);
    await closeEdition(f.admin, w, 'cancelled');
    const plan = (await s.c.plan(s.reference)).body;
    expect([plan.payable, plan.notPayableReason]).toEqual([false, 'edition_closed']);
    // What was paid is still there to see.
    expect(plan.collectedMinor).not.toBe('0');
    for (const res of [await s.c.pay(s.reference, { method: 'card' }), await f.sendLink(s.bookingId), await f.viewLink(token), await f.payLink(token)]) {
      expect([res.status, res.body.code]).toEqual([409, 'edition_closed']);
    }
    expect(await f.payments(s.bookingId)).toHaveLength(1);
  });

  it('completed: a customer whose deposit is in can still pay the balance they owe', async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    await closeEdition(f.admin, w, 'completed');
    expect((await s.c.plan(s.reference)).body.payable).toBe(true);
    await f.payNext(s);
    expect((await f.booking(s.bookingId)).status).toBe('balance_paid');
  });

  it('staff cannot confirm a booking of a called-off edition; of a finished one they can, because its deposit was paid before', async () => {
    for (const [status, expected] of [['cancelled', 409], ['completed', 200]] as const) {
      const w = await f.world('manual');
      const s = await f.depositPaid(w);
      await closeEdition(f.admin, w, status);
      const res = await f.confirm(s.bookingId);
      expect([status, res.status, res.body.code]).toEqual([status, expected, expected === 409 ? 'edition_closed' : undefined]);
    }
  });

  it('cancelled: a booking is cancelled and its money can go back through the usual steps, with nothing kept', async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    await closeEdition(f.admin, w, 'cancelled');
    const { version } = await f.booking(s.bookingId);
    await must(staffCancel(f.admin, s.bookingId, { version, reason: 'Race called off', operatorCancelled: true }), 'cancel');
    expect((await f.booking(s.bookingId)).status).toBe('cancelled');
    const [p] = await f.payments(s.bookingId);
    const c = await t.prisma.cancellation.findFirstOrThrow({ where: { bookingId: s.bookingId } });
    expect([c.penaltyMinor, c.refundableMinor]).toEqual([0n, p!.amountMinor]);
    for (const pool of await f.stock(w)) expect(pool.consumed).toBe(0);
  });

  it.each(CLOSINGS)('%s: requests are still declined, and they still run out', async (status) => {
    const w = await f.world();
    const s = await f.requested(w);
    await closeEdition(f.admin, w, status);
    const { version } = await f.booking(s.bookingId);
    await must(f.admin.post(`/admin/bookings/${s.bookingId}/decline`, { version, reason: 'Race called off' }), 'decline');
    for (const pool of await f.stock(w)) expect(pool.consumed).toBe(0);
  });

  it('cancelled: the automatic reminder of a balance is not sent', async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    const item = await t.prisma.paymentScheduleItem.findFirstOrThrow({ where: { bookingId: s.bookingId, state: 'active', kind: 'balance' } });
    const morning = new Date(`${item.dueDate.toISOString().slice(0, 10)}T10:00:00+10:00`);
    const reminders = t.app.get(PaymentRemindersService);
    await closeEdition(f.admin, w, 'cancelled');
    const run = await reminders.run(morning, { bookingId: s.bookingId });
    expect([run.queued, run.errors]).toEqual([0, 0]);
    const day = item.dueDate.toISOString().slice(0, 10);
    expect(await reminders.remind(item.id, s.bookingId, [0], day)).toBe('edition_closed');
  });
});

describe('money already on its way when the edition closes', () => {
  it.each(CLOSINGS)('%s: an instant booking paid too late is not confirmed; the money is recorded and staff are told to give it back', async (status) => {
    const w = await f.world('instant');
    const s = await f.requested(w);
    await acceptCurrentTerms(t, s.c, s.reference);
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
    await closeEdition(f.admin, w, status);
    await f.collect(s.bookingId);
    const [p] = await f.payments(s.bookingId);
    expect([(await f.booking(s.bookingId)).status, p!.status]).toEqual(['requested', 'succeeded']);
    const task = await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:instant_review:${p!.id}`, status: 'open' } });
    expect(task.description).toContain('edition_closed');
    expect(task.description).toContain('decline it and refund the payment');
    expect(task.description).not.toContain('Approve it');
  });

  it.each(CLOSINGS)('%s: a deposit paid too late does not confirm the booking; the money is recorded and staff are told', async (status) => {
    const w = await f.world();
    const s = await f.approved(w);
    await must(s.c.pay(s.reference, { method: 'card' }), 'pay', 201);
    await closeEdition(f.admin, w, status);
    await f.collect(s.bookingId);
    const [p] = await f.payments(s.bookingId);
    expect([(await f.booking(s.bookingId)).status, p!.status]).toEqual(['deposit_paid', 'succeeded']);
    const task = await t.prisma.task.findFirstOrThrow({ where: { sourceRef: `payments:edition_closed:${p!.id}`, status: 'open' } });
    expect(task).toMatchObject({ entityType: 'Booking', entityId: s.bookingId });
    expect(task.title).toContain(s.reference);
  });

  it('completed: a balance paid as usual opens no such task', async () => {
    const w = await f.world();
    const s = await f.depositPaid(w);
    await closeEdition(f.admin, w, 'completed');
    await f.payNext(s);
    const p = (await f.payments(s.bookingId)).at(-1)!;
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:edition_closed:${p.id}` } })).toBe(0);
  });
});

describe('the staff task when an edition is called off', () => {
  it('lists every live booking with its state and no personal data, and leaves out the ones that ended', async () => {
    const w = await f.world('manual');
    const requested = await f.requested(w);
    const approved = await f.approved(w);
    const paid = await f.depositPaid(w);
    const ended = await f.requested(w);
    await must(f.admin.post(`/admin/bookings/${ended.bookingId}/decline`, { version: (await f.booking(ended.bookingId)).version, reason: 'Test' }), 'decline');
    await closeEdition(f.admin, w, 'cancelled');
    const task = (await f.editionTask(w.edition.id))!;
    expect(task).toMatchObject({ entityType: 'RaceEdition', entityId: w.edition.id, source: 'system' });
    expect(task.title).toContain('3 bookings');
    for (const s of [requested, approved, paid]) expect(task.description).toContain(s.reference);
    expect(task.description).not.toContain(ended.reference);
    for (const s of [requested, approved, paid]) expect(task.description).not.toContain(s.c.email);
    expect(task.description).not.toContain('Runner');
    // It is where staff look for their tasks.
    const listed = await must(f.admin.get(`/admin/tables/Task/rows?q=${requested.reference}`), 'tasks');
    expect(listed.body.rows.map((r: { id: string }) => r.id)).toContain(task.id);
  });

  it('there is none when nothing was sold, nor when the edition simply finishes', async () => {
    const empty = await f.world();
    await closeEdition(f.admin, empty, 'cancelled');
    expect(await f.editionTask(empty.edition.id)).toBeNull();
    const done = await f.world();
    await f.requested(done);
    await closeEdition(f.admin, done, 'completed');
    expect(await f.editionTask(done.edition.id)).toBeNull();
  });

  it('calling it off again brings the list up to date, with one open task', async () => {
    const w = await f.world();
    const first = await f.requested(w);
    await closeEdition(f.admin, w, 'cancelled');
    await must(setEdition(f.admin, w.edition.id, 'draft'), 'draft');
    await must(setEdition(f.admin, w.edition.id, 'announced'), 'announced');
    const second = await f.requested(w);
    await closeEdition(f.admin, w, 'cancelled');
    const open = await t.prisma.task.findMany({ where: { sourceRef: `bookings:edition_cancelled:${w.edition.id}`, status: 'open' } });
    expect(open).toHaveLength(1);
    for (const s of [first, second]) expect(open[0]!.description).toContain(s.reference);
  });
});

describe('leaving a closed edition', () => {
  it('nothing new is allowed: a finished edition stays finished, and a called-off one only goes back to draft', async () => {
    for (const [from, allowed] of [['completed', []], ['cancelled', ['draft']]] as const) {
      for (const to of ['draft', 'announced', 'active', 'completed', 'cancelled']) {
        const w = await f.world();
        await closeEdition(f.admin, w, from);
        const res = await setEdition(f.admin, w.edition.id, to);
        expect([from, to, res.status]).toEqual([from, to, (allowed as readonly string[]).includes(to) ? 200 : 409]);
      }
    }
  });
});

