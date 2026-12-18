// The panel's booking summary (task 19.7, plan docs/plans/19.7.md, sections 3.1, 3.4 and 5): through HTTP and a real
// PostgreSQL. The price is the snapshot's, even after new prices; names and emails only with bookings.customer.read.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextAction } from '../../../src/modules/bookings/overview.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, customerClient, requestBody } from '../../support/bookings';
import { ALL_CUSTOMER_PERMISSIONS } from '../../support/crm';
import { cardFor, pricedWorld, publishWith, quoteBody } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof staffClient>>;
let w: PricedWorld;
let bookingId: string;
let reference: string;
const SECRET_GIVEN = 'Zebedee';
const SECRET_FAMILY = 'Quillfeather';
const SECRET_SUBJECT = 'Your request MT secret subject line';

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_CUSTOMER_PERMISSIONS]);
  w = await pricedWorld(admin);
  const c = await customerClient(t);
  const res = await c.request(requestBody(w, { extras: [{ extraId: w.extraId, travellerSlots: [1, 2] }] }));
  if (res.status !== 201) throw new Error(`request failed: ${res.status} ${JSON.stringify(res.body)}`);
  reference = res.body.reference as string;
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference } });
  bookingId = b.id;
  // The details the customer gives after the deposit (customer area), and an email about the booking: set up directly.
  await t.prisma.traveller.create({ data: { bookingId, customerId: b.customerId, slot: 1, givenName: SECRET_GIVEN, familyName: SECRET_FAMILY } });
  await t.prisma.outboundEmail.create({
    data: {
      to: 'someone-secret@example.test', templateKey: 'booking.requested', templateVersion: 1, locale: 'en-AU', subject: SECRET_SUBJECT,
      dedupeKey: `test:19.7:${bookingId}`, customerId: b.customerId, relatedEntityType: 'Booking', relatedEntityId: bookingId, status: 'sent', sentAt: new Date(),
    },
  });
});
afterAll(async () => {
  await t.prisma.outboundEmail.deleteMany({ where: { dedupeKey: `test:19.7:${bookingId}` } });
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const snapshotOf = async () => {
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { snapshots: true } });
  return b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.priceBreakdown as Record<string, unknown> & { subtotals: Record<string, string> };
};

describe('overview_names_the_trip_from_the_snapshot', () => {
  it('trip, room × occupancy, travellers by kind and distance, extras and the snapshot breakdown', async () => {
    const r = await admin.get(`/admin/bookings/${bookingId}/overview`);
    expect(r.status).toBe(200);
    const o = r.body;
    expect(o.reference).toBe(reference);
    expect(o.status).toBe('requested');
    expect(o.trip.raceName['en-AU']).toBeTruthy();
    expect(o.trip.packageName['en-AU']).toBeTruthy();
    expect(o.trip.editionYear).toBeTypeOf('number');
    expect(o.rooms).toHaveLength(1);
    expect(o.rooms[0]).toMatchObject({ occupancy: 2, travellerSlots: [1, 2] });
    expect(o.rooms[0].hotelName).toBeTruthy();
    expect(o.rooms[0].roomName['en-AU']).toBeTruthy();
    expect(o.travellers.map((x: { slot: number; kind: string }) => [x.slot, x.kind])).toEqual([[1, 'runner_with_entry'], [2, 'supporter']]);
    expect(o.travellers[0].distance).toBeTruthy();
    expect(o.travellers[1].distance).toBeNull();
    expect(o.travellers[0].isLead).toBe(true);
    expect(o.extras).toEqual([{ name: { 'en-AU': 'City tour' }, quantity: 2, travellers: 2 }]);
    const s = await snapshotOf();
    expect(o.price).toMatchObject({
      subtotals: { accommodation: s.subtotals.accommodation, participation: s.subtotals.participation, extras: s.subtotals.extras },
      totalMinor: s.totalMinor, depositMinor: s.depositMinor, balanceMinor: s.balanceMinor, balanceDueDate: s.balanceDueDate,
      surchargesMinor: s.surchargesMinor, discountsMinor: s.discountsMinor,
    });
    expect(JSON.stringify(o)).not.toContain('trace');
    expect(o.nextAction.kind).toBe('review_request');
  });

  it('price_change_after_submission_never_shows: new prices published for the package, the overview keeps the snapshot', async () => {
    const before = (await admin.get(`/admin/bookings/${bookingId}/overview`)).body.price;
    const doubled = cardFor({ roomId: w.roomId, extraId: w.extraId, distanceId: w.distanceId });
    for (const r of doubled.roomRates) r.pricePerPersonMinor = String(BigInt(r.pricePerPersonMinor) * 2n);
    for (const p of doubled.participationRates) p.amountPerPersonMinor = String(BigInt(p.amountPerPersonMinor) * 2n);
    for (const e of doubled.extraRates) e.amountMinor = String(BigInt(e.amountMinor) * 2n);
    await publishWith(admin, w.pkg.id, doubled, 'Doubled');
    // The engine now prices the same request higher, so the change is real.
    const quote = await t.http().post('/pricing/quotes').set(STATE_HEADERS).send(quoteBody(w, { extras: [{ extraId: w.extraId, travellerSlots: [1, 2] }] }));
    expect(quote.status).toBe(200);
    expect(BigInt(quote.body.totalMinor as string)).toBeGreaterThan(BigInt(before.totalMinor as string));
    const after = (await admin.get(`/admin/bookings/${bookingId}/overview`)).body.price;
    expect(after).toEqual(before);
    expect(after.totalMinor).toBe((await snapshotOf()).totalMinor);
  });
});

describe('overview_personal_data_follows_customer_read', () => {
  it('with bookings.customer.read: the traveller name and the email subject and status, never the address', async () => {
    const o = (await admin.get(`/admin/bookings/${bookingId}/overview`)).body;
    expect(o.personalData).toBe(true);
    expect(o.travellers[0]).toMatchObject({ name: `${SECRET_GIVEN} ${SECRET_FAMILY}`, erased: false });
    expect(o.travellers[1]).toMatchObject({ name: null, erased: false });
    expect(o.emails).toEqual([expect.objectContaining({ subject: SECRET_SUBJECT, status: 'sent', templateKey: 'booking.requested' })]);
    expect(JSON.stringify(o)).not.toContain('someone-secret@example.test');
  });

  it('with booking read only: no name, no email, nothing of their text anywhere in the body', async () => {
    const reader = await staffClient(t, ['bookings.booking.read']);
    const r = await reader.get(`/admin/bookings/${bookingId}/overview`);
    expect(r.status).toBe(200);
    expect(r.body.personalData).toBe(false);
    expect(r.body.emails).toBeNull();
    expect(r.body.travellers.every((x: { name: unknown; erased: boolean }) => x.name === null && x.erased === false)).toBe(true);
    const text = JSON.stringify(r.body);
    for (const secret of [SECRET_GIVEN, SECRET_FAMILY, SECRET_SUBJECT]) expect(text).not.toContain(secret);
    // The rest of the summary is the same.
    expect(r.body.price).toEqual((await admin.get(`/admin/bookings/${bookingId}/overview`)).body.price);
  });

  it('an erased traveller reads as erased, with no name', async () => {
    await t.prisma.traveller.update({ where: { bookingId_slot: { bookingId, slot: 1 } }, data: { givenName: '[redacted]', familyName: '[redacted]', anonymisedAt: new Date() } });
    try {
      const o = (await admin.get(`/admin/bookings/${bookingId}/overview`)).body;
      expect(o.travellers[0]).toMatchObject({ name: null, erased: true });
    } finally {
      await t.prisma.traveller.update({ where: { bookingId_slot: { bookingId, slot: 1 } }, data: { givenName: SECRET_GIVEN, familyName: SECRET_FAMILY, anonymisedAt: null } });
    }
  });

  it('without booking read: 403; an unknown booking: 404; not a uuid: 400', async () => {
    const outsider = await staffClient(t, ['bookings.customer.read']);
    expect((await outsider.get(`/admin/bookings/${bookingId}/overview`)).status).toBe(403);
    expect((await admin.get('/admin/bookings/00000000-0000-7000-8000-000000000000/overview')).status).toBe(404);
    expect((await admin.get('/admin/bookings/not-a-uuid/overview')).status).toBe(400);
  });
});

describe('next_action_per_status', () => {
  const at = new Date('2027-01-10T03:00:00.000Z');
  const d = { requestExpiresAt: at, approvalExpiresAt: at, balanceDueDate: new Date('2027-06-30T00:00:00.000Z'), departureDate: new Date('2027-08-01T00:00:00.000Z'), refundableMinor: 0n };
  it.each([
    ['requested', d, { kind: 'review_request', by: at.toISOString() }],
    ['approved', d, { kind: 'await_deposit', by: at.toISOString() }],
    ['approved', { ...d, approvalExpiresAt: null }, { kind: 'await_deposit', by: null }],
    ['deposit_paid', d, { kind: 'confirm', by: null }],
    ['confirmed', d, { kind: 'collect_balance', by: '2027-06-30' }],
    ['balance_paid', d, { kind: 'ready', by: '2027-08-01' }],
    ['cancelled', d, { kind: 'closed', by: null }],
    ['cancelled', { ...d, refundableMinor: 1n }, { kind: 'check_refund', by: null }],
    ['completed', d, { kind: 'closed', by: null }],
    ['declined', d, { kind: 'closed', by: null }],
    ['expired', d, { kind: 'closed', by: null }],
    ['refunded', { ...d, refundableMinor: 5n }, { kind: 'closed', by: null }],
  ] as const)('%s', (status, dates, expected) => {
    expect(nextAction(status, dates)).toEqual(expected);
  });
});
