import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CrmEmails } from '../../../src/modules/crm/emails';
import { STATE_HEADERS, type TestApp, makeApp } from '../../support/auth';
import { type AmendWorld, amendWorld, retireAmendWorlds } from '../../support/amendments';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff } from '../../support/closed-edition';
import { amend, moveDates, shifted, snapshotOf, soldIn } from '../../support/package-dates';
import { cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { must } from '../../support/pricing';

// Task 22.5: only version 1 of a booking holds the names it was bought under. Later versions (a change of the booking, a move
// of the package's dates) hold none, and the customer keeps reading the names of version 1.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const CLAIM = 'Guaranteed entry weekend';
let t: TestApp;
let admin: Client;
let owner: Client;
let f: SalesFlows;

beforeAll(async () => {
  t = await makeApp();
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  admin = await salesStaff(t);
  owner = await ownerClient(t);
  f = new SalesFlows(t, admin, owner, acc);
  await ensureTerms(t);
  await resetGatewayHealth(t);
});
afterAll(async () => {
  await retireAmendWorlds(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

const claim = (raceId: string, enabled: boolean) =>
  must(owner.put(`/admin/catalogue/races/${raceId}/claims/guaranteed_entry`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
const rename = async (w: AmendWorld, name: string) => {
  const pkg = (await must(admin.get(`/admin/catalogue/packages/${w.pkgId}`), 'package')).body as { version: number };
  await must(admin.patch(`/admin/catalogue/packages/${w.pkgId}`, { version: pkg.version, name: { 'en-AU': name }, reason: 'Test' }), 'rename');
};

describe('a later version of a booking', () => {
  it('after an amendment and after a move of the package, the names of version 1 are still read', async () => {
    const w = await amendWorld(admin);
    const raceId = (await t.prisma.raceEdition.findUniqueOrThrow({ where: { id: w.editionId } })).raceId;
    await claim(raceId, true);
    const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.entryPoolId } });
    await must(admin.patch(`/admin/catalogue/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: true, confirmationNote: 'Allocation letter', reason: 'Test' }), 'pool');
    await rename(w, CLAIM);
    const s = await soldIn(f, w, 'confirmed');
    await claim(raceId, false);
    await rename(w, 'City break');

    const read = async () => {
      const view = (await must(t.http().get(`/account/bookings/${s.reference}`).set(STATE_HEADERS).set('Cookie', s.c.cookie), 'view')).body;
      const list = (await must(t.http().get('/account/bookings').set('Cookie', s.c.cookie), 'list')).body as { items: Array<{ reference: string; package: { name: Record<string, string> } }> };
      const mail = await t.app.get(CrmEmails).renderBooking('requested', { tx: t.prisma, email: { relatedEntityId: s.bookingId, locale: 'en-AU' } } as never);
      return [view.booking.package.name['en-AU'], list.items.find((i) => i.reference === s.reference)!.package.name['en-AU'], mail.text.includes(CLAIM)];
    };
    const namesOf = async (version: number) => (await snapshotOf(t, s.bookingId, version) as { shownNames: unknown }).shownNames;
    const bought = [CLAIM, CLAIM, true];

    await amend(t, admin, s.bookingId, { extraNightsAfter: 1 });
    expect((await f.booking(s.bookingId)).currentSnapshotVersion).toBe(2);
    expect(await namesOf(2)).toBeNull();
    expect(await read()).toEqual(bought);

    await must(moveDates(admin, w.pkgId, shifted(21)), 'move', 201);
    expect((await f.booking(s.bookingId)).currentSnapshotVersion).toBe(3);
    expect(await namesOf(3)).toBeNull();
    expect(await read()).toEqual(bought);
  });
});
