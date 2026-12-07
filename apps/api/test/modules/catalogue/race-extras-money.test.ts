// Task 16.1a, plan review point 1: a change in the race catalogue never reprices a booking. The pricing unit, or who a
// mandatory offer charges, is frozen once any offer of the entry has a rate in any published version (superseded or
// not) or any booking line, whatever the package's sale status.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, Client, buildWorld, closeCatalogue, setSale, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents, customerClient, makeBookingFor } from '../../support/bookings';
import type { CustomerClient } from '../../support/bookings';
import { walkTo } from '../../support/customer-portal';
import { ALL_PAYMENT_PERMISSIONS, cleanPayments } from '../../support/payments';
import { amendWorld, requestIn, retireAmendWorlds, runner, setCustomerAmendments, supporter } from '../../support/amendments';
import { cardFor, draftWith, must, pricedWorld, publishWith } from '../../support/pricing';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let t: TestApp;
let admin: Client;
let c: CustomerClient;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);
  c = await customerClient(t);
});
afterAll(async () => {
  await retireAmendWorlds(t);
  await setCustomerAmendments(t, false);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const entryOf = async (raceId: string, id: string) => ((await must(admin.get(`/admin/catalogue/races/${raceId}/extras`), 'entries')).body as Array<{ id: string; version: number; pricingUnit: string; availableTo: string }>).find((e) => e.id === id)!;
const patchEntry = async (raceId: string, id: string, body: Record<string, unknown>) => admin.patch(`/admin/catalogue/races/${raceId}/extras/${id}`, { ...body, version: (await entryOf(raceId, id)).version });
const offerOf = async (packageId: string, extraId: string) => ((await must(admin.get(`/admin/catalogue/packages/${packageId}`), 'package')).body.extras as Array<{ id: string; raceExtraId: string; version: number }>).find((x) => x.id === extraId)!;
const refusedPriced = (r: { status: number; body: { code?: string } }) => expect([r.status, r.body.code]).toEqual([409, 'race_extra_priced']);
/** With a rate in force the per-package guard answers first (extra_has_rates); either way the change is refused. */
const refused = (r: { status: number; body: { code?: string } }) => {
  expect(r.status).toBe(409);
  expect(['extra_has_rates', 'race_extra_priced']).toContain(r.body.code);
};

describe('race_extra_priced', () => {
  it('closed package with bookings: the unit cannot change, and an amendment prices exactly as before', async () => {
    const w = await amendWorld(admin);
    const b = await requestIn(t, c.cookie, w, { rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }], extras: [{ extraId: w.transferId, quantity: 1 }, { extraId: w.extraId, travellerSlots: [1] }] });
    await walkTo(t, b.bookingId, 'deposit_paid');
    const body = { expectedSnapshotVersion: 1, rooms: [{ roomOptionId: w.doubleId, travellers: [{ keepSlot: 1 }, { keepSlot: 2 }] }], extraNightsBefore: 0, extraNightsAfter: 1, extras: [{ extraId: w.transferId, quantity: 1 }, { extraId: w.extraId, travellerSlots: [1] }], reasonCode: 'correction' };
    const preview = async () => (await must(admin.post(`/admin/bookings/${b.bookingId}/amendments/preview`, body), 'preview')).body;
    const before = await preview();
    // One extra night for two: 15 000 each.
    expect(before.priceDifferenceMinor).toBe('30000');
    await must(setSale(admin, w.pkgId, 'closed'), 'close');
    const race = (await t.prisma.package.findUniqueOrThrow({ where: { id: w.pkgId }, select: { edition: { select: { raceId: true } } } })).edition.raceId;
    const transfer = await offerOf(w.pkgId, w.transferId);
    refused(await patchEntry(race, transfer.raceExtraId, { pricingUnit: 'per_person' }));
    // The same change through the package route (an exclusive entry) is refused the same way.
    refused(await admin.patch(`/admin/catalogue/packages/${w.pkgId}/extras/${w.transferId}`, { pricingUnit: 'per_person', version: transfer.version }));
    const after = await preview();
    expect(after.price).toEqual(before.price);
    expect([after.newTotalMinor, after.previousTotalMinor, after.priceDifferenceMinor]).toEqual([before.newTotalMinor, before.previousTotalMinor, '30000']);
    expect((await entryOf(race, transfer.raceExtraId)).pricingUnit).toBe('per_booking');
  });

  it('a mandatory offer’s audience cannot change; an optional one’s can, until it is mandatory', async () => {
    const w = await pricedWorld(admin, { open: false });
    const offer = await offerOf(w.pkg.id, w.extraId);
    await must(admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${w.extraId}`, { availableTo: 'runners', version: offer.version }), 'optional: audience may change');
    const again = await offerOf(w.pkg.id, w.extraId);
    await must(admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${w.extraId}`, { mandatory: true, version: again.version }), 'mandatory');
    refusedPriced(await patchEntry(w.race.id, offer.raceExtraId, { availableTo: 'all' }));
    // Cosmetic changes stay free.
    await must(patchEntry(w.race.id, offer.raceExtraId, { name: { 'en-AU': 'Harbour walk' } }), 'rename');
  });

  it('a superseded published version is enough: the offer was withdrawn and the version in force does not price it', async () => {
    const w = await pricedWorld(admin, { open: false });
    const offer = await offerOf(w.pkg.id, w.extraId);
    await must(admin.delete(`/admin/catalogue/packages/${w.pkg.id}/extras/${w.extraId}`), 'withdraw');
    await publishWith(admin, w.pkg.id, { ...w.rates, extraRates: [] }, 'Without the tour');
    expect(await t.prisma.extraRate.count({ where: { extraId: w.extraId, priceVersion: { status: 'published', validTo: null } } })).toBe(0);
    refusedPriced(await patchEntry(w.race.id, offer.raceExtraId, { pricingUnit: 'per_booking' }));
  });

  it('a booking line is enough even when only a draft prices the offer', async () => {
    const w = await buildWorld(admin, { priced: false });
    const pkg = (await must(admin.get(`/admin/catalogue/packages/${w.pkg.id}`), 'package')).body;
    const extra = pkg.extras[0];
    const rates = cardFor({ roomId: pkg.hotels[0].rooms[0].id, extraId: extra.id, distanceId: w.distanceId });
    const draft = await draftWith(admin, w.pkg.id, rates);
    // Free while only a draft prices it.
    await must(patchEntry(w.race.id, extra.raceExtraId, { availableTo: 'runners' }), 'audience while unpriced');
    const { bookingId } = await makeBookingFor(t, { pkg: w.pkg, edition: w.edition, versionId: draft.id });
    await t.prisma.bookingExtra.create({ data: { bookingId, extraId: extra.id, quantity: 1, travellerSlot: 1 } });
    refusedPriced(await patchEntry(w.race.id, extra.raceExtraId, { pricingUnit: 'per_booking' }));
  });
});
