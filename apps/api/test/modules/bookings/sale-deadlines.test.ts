// Task 22.8, part A (plan docs/plans/22.8-deadlines-moves-digest-audit.md): no deadline of a sale falls after the trip
// leaves, whichever way it was sold. Every booking here is sold through the API, on a package that leaves in N days.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsService } from '../../../src/platform/flags/flags.service';
import { MailService } from '../../../src/platform/mail/mail.service';
import { PAYMENT_SETTINGS } from '../../../src/modules/payments/core/settings';
import { readBalancesDueForCalendar } from '../../../src/modules/bookings';
import { ProviderAccountsService } from '../../../src/modules/payments';
import { planItems } from '../../../src/modules/payments/core/schedule';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { AmendWorld, amendWorld, retireAmendWorlds } from '../../support/amendments';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff } from '../../support/closed-edition';
import type { Sold } from '../../support/closed-edition';
import { acceptQuote, linkedCustomer, makeQuote, sendQuote } from '../../support/crm';
import { addDays, editPackage, moveConfirmed, moveDates, planOf, requested, soldIn, todayHere, ymd } from '../../support/package-dates';
import { SimAccount, acceptCurrentTerms, cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { must } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';
import { trip } from '../../support/trip';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const HOUR = 3_600_000;
/** The default of `bookingApprovalExpiryHours`. */
const APPROVAL_HOURS = 72;

let t: TestApp;
let admin: Client;
let owner: Client;
let f: SalesFlows;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  admin = await salesStaff(t);
  owner = await ownerClient(t);
  f = new SalesFlows(t, admin, owner, acc);
  await ensureTerms(t);
  // A payment has to end before the request does: the shortest attempt leaves room on the eve of a trip.
  await t.app.get(SettingsService).set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, 15);
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await t.app.get(SettingsService).set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, PAYMENT_SETTINGS.attemptExpiryMinutes.fallback);
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

const leavingIn = (days: number, nightsBefore = 0) => {
  const departure = addDays(todayHere(), days);
  const checkInDate = addDays(departure, nightsBefore);
  // The latest balance date a package may have: its check-in day.
  return { departure, dates: { checkInDate, checkOutDate: addDays(checkInDate, 3), balanceDueDate: checkInDate } };
};
const endOf = (day: string): Date => new Date(`${day}T23:59:59.999+10:00`);
const dayOf = (at: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(at);

/** What the rule says for a booking approved at `at`: the usual window, or the eve of the trip if that comes first. */
const expected = (at: Date, departure: string) => {
  const usual = new Date(at.getTime() + APPROVAL_HOURS * HOUR);
  const eve = endOf(addDays(departure, -1));
  const approval = usual < eve ? usual : eve;
  return { approval, deposit: dayOf(approval), balance: departure };
};

type Entry = 'approve' | 'instant' | 'quote';
const ENTRIES: Entry[] = ['approve', 'instant', 'quote'];
const DAYS = [1, 2, 7, 30];

/**
 * A request for a trip that leaves tomorrow is held only until midnight in Brisbane, and it is paid on its own only while
 * a payment attempt (15 minutes here) still fits before that; a test that starts later would also find the trip leaving
 * today half way through (task 23.3). So close to midnight "tomorrow" is the day after: every assertion is still made.
 */
const tooLateForTomorrow = (entry: Entry): boolean => endOf(todayHere()).getTime() - Date.now() < (entry === 'instant' ? 20 : 2) * 60_000;

async function worldLeaving(entry: Entry, days: number): Promise<{ w: PricedWorld; departure: string }> {
  const w = await f.world(entry === 'instant' ? 'instant' : 'auto');
  const { departure, dates } = leavingIn(days === 1 && tooLateForTomorrow(entry) ? 2 : days);
  await must(editPackage(admin, w.pkg.id, dates), 'dates');
  return { w, departure };
}

const planSeen = (s: Sold) => s.c.plan(s.reference);

describe('a sale close to its departure', () => {
  it.each(ENTRIES.flatMap((e) => DAYS.map((d) => [e, d] as const)))('%s, leaving in %i days: approval and deposit by the eve, balance by the departure', async (entry, days) => {
    const { w, departure } = await worldLeaving(entry, days);
    let bookingId: string;
    if (entry === 'quote') {
      const { client, customerId } = await linkedCustomer(t);
      const q = await sendQuote(admin, await makeQuote(admin, customerId, w));
      const res = await must(acceptQuote(t, client, q.reference), 'accept');
      bookingId = (await t.prisma.booking.findUniqueOrThrow({ where: { reference: res.body.bookingReference as string } })).id;
    } else {
      const s = await f.requested(w);
      bookingId = s.bookingId;
      if (entry === 'approve') {
        await must(f.approve(bookingId), 'approve');
        // What the customer reads: the real end of the deposit and the real dates of each payment.
        const b = await f.booking(bookingId);
        const want = expected(b.approvedAt!, departure);
        const plan = (await planSeen(s)).body;
        expect(plan.depositDueBy).toBe(want.approval.toISOString());
        expect(plan.items.map((i: { dueDate: string }) => i.dueDate)).toEqual([want.deposit, want.balance]);
      } else {
        await acceptCurrentTerms(t, s.c, s.reference);
        // Before paying, checkout already shows the dates the approval will set, in both places that show them.
        const want = expected(new Date(), departure);
        const checkout = (await must(planSeen(s), 'plan')).body;
        expect([checkout.instant, checkout.items.map((i: { dueDate: string }) => i.dueDate)]).toEqual([true, [want.deposit, want.balance]]);
        const account = (await must(t.http().get(`/account/bookings/${s.reference}`).set('Cookie', s.c.cookie), 'account')).body;
        expect(account.plan.items).toEqual(checkout.items);
        await f.payNext(s);
        expect((await f.booking(bookingId)).status).toBe('confirmed');
      }
    }
    const b = await f.booking(bookingId);
    const want = expected(b.approvedAt!, departure);
    expect(b.approvalExpiresAt).toEqual(want.approval);
    expect(await planOf(t, bookingId)).toEqual([['deposit', b.depositMinor, want.deposit], ['balance', b.totalMinor - b.depositMinor, want.balance]]);
  });

  it('a request whose hold ends before a payment attempt would is not offered for payment on its own', async () => {
    // The longest attempt (a day) never fits before the midnight that starts the departure day, whatever the time now.
    await t.app.get(SettingsService).set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, 1440);
    try {
      const w = await f.world('instant');
      await must(editPackage(admin, w.pkg.id, leavingIn(1).dates), 'dates'); // tomorrow, whatever the time now
      const s = await f.requested(w);
      await acceptCurrentTerms(t, s.c, s.reference);
      const checkout = (await must(planSeen(s), 'plan')).body;
      expect([checkout.instant, checkout.items]).toEqual([undefined, []]);
      const paid = await s.c.pay(s.reference, { method: 'card' });
      expect([paid.status, paid.body.code, paid.body.reason]).toEqual([409, 'instant_booking_unavailable', 'request_expired']);
    } finally {
      await t.app.get(SettingsService).set(PAYMENT_SETTINGS.attemptExpiryMinutes.key, 15);
    }
  });

  it('the emails say the real end: a payment link sent for a trip that leaves tomorrow works until tonight', async () => {
    const { w, departure } = await worldLeaving('approve', 1);
    const s = await f.requested(w);
    await must(f.approve(s.bookingId), 'approve');
    const { id } = (await must(f.sendLink(s.bookingId), 'link', 201)).body as { id: string };
    const before = t.mail.sent.length;
    await t.app.get(MailService).processSend((await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${id}` } })).id);
    const eve = new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${addDays(departure, -1)}T00:00:00Z`));
    expect(t.mail.sent.slice(before).map((m) => m.text).join('\n')).toMatch(new RegExp(`until ${eve} at 11:59\\s?pm \\(Brisbane time\\)`));
  });

  it('the usual window is not touched when it fits: 72 hours, and the balance on the date of the package', async () => {
    const w = await f.world();
    const s = await f.requested(w);
    await must(f.approve(s.bookingId), 'approve');
    const b = await f.booking(s.bookingId);
    expect(b.approvalExpiresAt!.getTime() - b.approvedAt!.getTime()).toBe(APPROVAL_HOURS * HOUR);
    expect((await planOf(t, s.bookingId)).map((i) => i[2])).toEqual([dayOf(b.approvalExpiresAt!), trip.balanceDue]);
  });
});

describe('extra nights before the package: the trip leaves before the check-in day', () => {
  it('the balance of the package can be due after that customer has left: it is due on their departure, everywhere they read it', async () => {
    const w: AmendWorld = await amendWorld(admin);
    const { departure, dates } = leavingIn(30, 2);
    await must(editPackage(admin, w.pkgId, dates), 'dates');
    const s = await requested(t, w, { extraNightsBefore: 2 });
    expect((await s.c.get(s.reference)).body).toMatchObject({ departureDate: departure, balanceDueDate: departure, price: { balanceDueDate: departure } });
    const priced = await must(t.http().post('/pricing/quotes').set(STATE_HEADERS).send({ packageId: w.pkgId, extraNightsBefore: 2, rooms: [{ roomOptionId: w.doubleId, travellers: [{ participationType: 'supporter' }] }] }), 'price');
    expect([priced.body.departureDate, priced.body.balanceDueDate]).toEqual([departure, departure]);
    await must(f.approve(s.bookingId), 'approve');
    expect((await planOf(t, s.bookingId)).at(-1)![2]).toBe(departure);
    const overview = (await must(admin.get(`/admin/bookings/${s.bookingId}/overview`), 'overview')).body;
    expect(overview.price.balanceDueDate).toBe(departure);
    await acceptCurrentTerms(t, s.c, s.reference);
    await f.payNext(s);
    // The calendar of the panel counts it on the day it is due, once.
    const due = (from: string, to: string) => readBalancesDueForCalendar(t.prisma as never, from, to, w.editionId);
    expect(await due(departure, dates.balanceDueDate)).toEqual([{ editionId: w.editionId, dueDate: departure, bookings: 1 }]);
    expect(await due(addDays(departure, 1), dates.balanceDueDate)).toEqual([]);
    // The package's own date stays with the booking, so it is not taken for one that was left behind.
    expect((await must(admin.get(`/admin/bookings/packages/${w.pkgId}/dates`), 'dates')).body).toEqual({ liveBookings: 1, outOfStep: 0 });
  });
});

describe('a trip that leaves today, or has left', () => {
  /** Time passing: the request was made in good time and nobody looked at it until today. */
  const leaves = (bookingId: string, day: string) => t.prisma.$executeRawUnsafe(`UPDATE bookings SET "departureDate" = $2::date WHERE id = $1::uuid`, bookingId, day);

  it.each([0, -1])('approval is refused with package_departed and nothing is written (%i days)', async (days) => {
    const s = await f.requested(await f.world());
    await leaves(s.bookingId, addDays(todayHere(), days));
    const before = await f.booking(s.bookingId);
    const res = await f.approve(s.bookingId);
    expect([res.status, res.body.code]).toEqual([409, 'package_departed']);
    expect(await f.booking(s.bookingId)).toEqual(before);
    expect(await planOf(t, s.bookingId)).toEqual([]);
  });

  it('it cannot be sold any other way either: no request, no quote, no instant booking', async () => {
    const { w } = await worldLeaving('approve', 0);
    const { client, customerId } = await linkedCustomer(t);
    const asked = await client.request({ packageId: w.pkg.id, rooms: [{ roomOptionId: w.roomId, travellers: [{ participationType: 'supporter' }] }], contact: { givenName: 'Ada', familyName: 'Runner', phone: '+61 400 000 000', countryOfResidence: 'AU' } });
    expect([asked.status, asked.body.code]).toEqual([409, 'package_departed']);
    const quoted = await admin.post('/admin/quotes', { customerId, configuration: { packageId: w.pkg.id, rooms: [{ roomOptionId: w.roomId, travellers: [{ participationType: 'supporter' }] }] } });
    expect([quoted.status, quoted.body.code]).toEqual([409, 'package_departed']);
    const s = await f.requested(await f.world('instant'));
    await acceptCurrentTerms(t, s.c, s.reference);
    await leaves(s.bookingId, todayHere());
    const paid = await s.c.pay(s.reference, { method: 'card' });
    expect([paid.status, paid.body.code, paid.body.reason]).toEqual([409, 'instant_booking_unavailable', 'departed']);
    expect((await f.booking(s.bookingId)).status).toBe('requested');
  });
});

describe('a bank transfer recorded by mistake and voided gives the deposit its time again', () => {
  it('by the eve of the trip; once it has started the usual hours stay, because it is not a sale', async () => {
    const manualId = (await t.app.get(ProviderAccountsService).createManualAccount({ displayName: 'Deadlines bank transfer' })).id;
    try {
      for (const [days, ends] of [[1, 'eve'], [0, 'usual']] as const) {
        const s = await f.requested(await f.world('manual'));
        await must(f.approve(s.bookingId), 'approve');
        await must(admin.post(`/admin/payments/bookings/${s.bookingId}/inbound-payments`, { amountMinor: (await f.booking(s.bookingId)).depositMinor.toString(), reference: `IN-${s.reference}` }), 'transfer');
        expect((await f.booking(s.bookingId)).status).toBe('deposit_paid');
        const departure = addDays(todayHere(), days);
        await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "departureDate" = $2::date WHERE id = $1::uuid`, s.bookingId, departure);
        const [p] = await f.payments(s.bookingId);
        const before = Date.now();
        await must(admin.post(`/admin/payments/payments/${p!.id}/void`, { version: p!.version, reason: 'Wrong booking' }), 'void');
        const b = await f.booking(s.bookingId);
        expect(b.status).toBe('approved');
        if (ends === 'eve') expect(b.approvalExpiresAt).toEqual(endOf(addDays(departure, -1)));
        else expect(b.approvalExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + APPROVAL_HOURS * HOUR);
      }
    } finally {
      await t.prisma.providerAccount.update({ where: { id: manualId }, data: { status: 'paused' } });
    }
  });
});

describe('moving a package and selling it obey one rule', () => {
  it.each([1, 2, 7, 30])('moved to leave in %i days, an approved booking has the plan of a sale made on those dates', async (days) => {
    const w = await amendWorld(admin);
    const moved = await soldIn(f, w, 'approved', { extraNightsBefore: 1 });
    const { departure, dates } = leavingIn(days, 1);
    const asked = await moveDates(admin, w.pkgId, dates);
    await must(moveDates(admin, w.pkgId, dates, { confirm: asked.body.confirmationDigest as string }), 'move', 201);
    const sold = await soldIn(f, w, 'approved', { extraNightsBefore: 1 });
    const [a, b] = [await f.booking(moved.bookingId), await f.booking(sold.bookingId)];
    expect(a.approvalExpiresAt).toEqual(expected(a.approvedAt!, departure).approval);
    expect(b.approvalExpiresAt).toEqual(expected(b.approvedAt!, departure).approval);
    expect((await planOf(t, moved.bookingId)).map((i) => i[2])).toEqual((await planOf(t, sold.bookingId)).map((i) => i[2]));
    // And both are what `planItems` writes for their approval, as the comment on `movedPlanItems` says.
    const items = planItems({ totalMinor: a.totalMinor, depositMinor: a.depositMinor, balanceDueDate: new Date(`${departure}T00:00:00Z`), approvalExpiresAt: a.approvalExpiresAt! });
    expect(await planOf(t, moved.bookingId)).toEqual(items.map((i) => [i.kind, i.amountMinor, i.dueDate]));
    expect(ymd(a.departureDate)).toBe(departure);
  });

  it('sold close to its departure and then moved later: the approval and the deposit keep the day the customer was told', async () => {
    const w = await amendWorld(admin);
    await must(editPackage(admin, w.pkgId, leavingIn(2).dates), 'dates');
    const s = await soldIn(f, w, 'approved');
    const told = (await f.booking(s.bookingId)).approvalExpiresAt!;
    const { departure, dates } = leavingIn(30);
    await moveConfirmed(admin, w.pkgId, dates);
    const b = await f.booking(s.bookingId);
    expect(b.approvalExpiresAt).toEqual(told);
    const items = planItems({ totalMinor: b.totalMinor, depositMinor: b.depositMinor, balanceDueDate: b.balanceDueDate, approvalExpiresAt: told });
    expect(await planOf(t, s.bookingId)).toEqual(items.map((i) => [i.kind, i.amountMinor, i.dueDate]));
    expect((await planOf(t, s.bookingId)).map((i) => i[2])).toEqual([dayOf(told), departure]);
  });
});
