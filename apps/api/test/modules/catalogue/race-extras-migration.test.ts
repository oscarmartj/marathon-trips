// Task 16.1a: the backfill of migration 0049, run again on data built through the API (plan
// docs/plans/16.1a-race-extras-catalogue.md, "Migration 0049" and plan review point 4). Each test detaches the extras of
// its races from the catalogue, runs the block of the migration exactly as written, checks the result and the engine's
// totals in the same transaction, and rolls everything back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '../../../src/generated/prisma/client';
import type { Prisma } from '../../../src/generated/prisma/client';
import { QuoteService } from '../../../src/modules/pricing';
import { TestApp, makeApp } from '../../support/auth';
import { Client, buildWorld, closeCatalogue, pricePackageFully, slug, staffClient } from '../../support/catalogue';
import type { World } from '../../support/catalogue';
import { makeBookingFor } from '../../support/bookings';
import { must, text } from '../../support/pricing';
import { trip } from '../../support/trip';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

let t: TestApp;
let admin: Client;
let owner: PrismaClient;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
  owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL! }) });
});
afterAll(async () => {
  await owner.$disconnect();
  await closeCatalogue(t);
});

const migration = readFileSync(join(process.cwd(), 'prisma/migrations/0049_race_extras_catalogue/migration.sql'), 'utf8');
const block = /-- BEGIN race extras backfill[\s\S]*?-- END race extras backfill/.exec(migration)![0];
const statements = block.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter((s) => s.length > 0);

class Rollback extends Error {}
/** Runs `fn` in an owner transaction that is always rolled back. */
async function rolledBack(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  await owner.$transaction(async (tx) => {
    await fn(tx);
    throw new Rollback();
  }, { timeout: 120_000, maxWait: 60_000 }).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

/** Detaches the extras of these races from the catalogue (as before the migration) and runs the migration's backfill. */
async function migrateAgain(tx: Prisma.TransactionClient, raceIds: string[]): Promise<void> {
  await tx.$executeRawUnsafe(`ALTER TABLE "extras" DISABLE TRIGGER "extras_catalogue_copy"`);
  await tx.$executeRawUnsafe(`ALTER TABLE "extras" ALTER COLUMN "raceExtraId" DROP NOT NULL`);
  await tx.$executeRawUnsafe(`UPDATE "extras" SET "raceExtraId" = NULL WHERE "raceExtraId" IN (SELECT id FROM race_extras WHERE "raceId" = ANY($1::uuid[]))`, raceIds);
  await tx.$executeRawUnsafe(`DELETE FROM "race_extras" WHERE "raceId" = ANY($1::uuid[])`, raceIds);
  await backfill(tx);
}
async function backfill(tx: Prisma.TransactionClient): Promise<void> {
  for (const s of statements) await tx.$executeRawUnsafe(s);
  await tx.$executeRawUnsafe(`ALTER TABLE "extras" ALTER COLUMN "raceExtraId" SET NOT NULL`);
  await tx.$executeRawUnsafe(`ALTER TABLE "extras" ENABLE TRIGGER "extras_catalogue_copy"`);
}

/** Every row that points at an extra, as JSON, with the new column left out of the extras. */
async function referencing(tx: Prisma.TransactionClient, packageIds: string[]) {
  const q = (sql: string) => tx.$queryRawUnsafe<Array<{ j: unknown }>>(sql, packageIds);
  return {
    extras: await q(`SELECT to_jsonb(x) - 'raceExtraId' AS j FROM extras x WHERE "packageId" = ANY($1::uuid[]) ORDER BY id`),
    rates: await q(`SELECT to_jsonb(r) AS j FROM extra_rates r JOIN extras x ON x.id = r."extraId" WHERE x."packageId" = ANY($1::uuid[]) ORDER BY r.id`),
    lines: await q(`SELECT to_jsonb(b) AS j FROM booking_extras b JOIN extras x ON x.id = b."extraId" WHERE x."packageId" = ANY($1::uuid[]) ORDER BY b.id`),
    terms: await q(`SELECT id, "pricedTerms" AS j FROM price_versions WHERE "packageId" = ANY($1::uuid[]) ORDER BY id`),
  };
}

const entriesOf = (tx: Prisma.TransactionClient, raceId: string) =>
  tx.raceExtra.findMany({ where: { raceId }, include: { offers: { select: { id: true, packageId: true, deletedAt: true } } }, orderBy: { createdAt: 'asc' } });
const enAU = (v: unknown) => (v as Record<string, string>)['en-AU'];

const inline = (packageId: string, body: Record<string, unknown>) =>
  must(admin.post(`/admin/catalogue/packages/${packageId}/extras`, { kind: 'excursion', description: text('Guided, warm clothes included.'), pricingUnit: 'per_person', ...body }), 'inline extra', 201);
const extrasOf = async (packageId: string) => (await must(admin.get(`/admin/catalogue/packages/${packageId}`), 'package')).body.extras as Array<{ id: string; name: Record<string, string>; version: number; raceExtraId: string }>;
const withdraw = (packageId: string, extraId: string) => must(admin.delete(`/admin/catalogue/packages/${packageId}/extras/${extraId}`), 'withdraw');
const copyOf = async (w: World) =>
  (await must(admin.post(`/admin/catalogue/packages/${w.pkg.id}/duplicate`, { targetEditionId: w.edition.id, slug: slug('copy'), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue }), 'duplicate', 201)).body.id as string;

describe('migration 0049, Polar Circle 2027: four packages with the same four excursions', () => {
  it('gives four entries, keeps every id, rate, booking line and stored term, and every total', async () => {
    const w = await buildWorld(admin, { priced: false });
    await must(admin.put(`/admin/catalogue/packages/${w.pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] }), 'participation');
    // The world's inline "City tour" becomes the first excursion (an exclusive entry, so the PATCH reaches it).
    const tour = (await extrasOf(w.pkg.id))[0]!;
    await must(admin.patch(`/admin/catalogue/packages/${w.pkg.id}/extras/${tour.id}`, { name: text('Ice cap hike'), description: text('Guided, warm clothes included.'), version: tour.version }), 'first excursion');
    await inline(w.pkg.id, { name: text('Musk ox safari'), pricingUnit: 'per_booking', maxPerBooking: 2 });
    await inline(w.pkg.id, { name: text('Kangerlussuaq town tour'), mandatory: true });
    await inline(w.pkg.id, { name: text('Northern lights evening'), kind: 'excursion', availableTo: 'supporters' });
    // Three more packages with the same excursions typed again (Oscar typed them four times).
    const packages = [w.pkg.id];
    for (let i = 0; i < 3; i++) {
      const id = (await must(admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, { slug: slug('polar'), name: text(`Polar package ${i + 2}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } }), 'package', 201)).body.id as string;
      await inline(id, { name: text('Ice cap hike'), poolId: w.extraPoolId });
      await inline(id, { name: text('Musk ox safari'), pricingUnit: 'per_booking', maxPerBooking: 2 });
      await inline(id, { name: text('Kangerlussuaq town tour'), mandatory: true });
      await inline(id, { name: text('Northern lights evening'), availableTo: 'supporters' });
      packages.push(id);
    }
    // Package 2 withdrew the safari and added it again (plan review, point 4): still one entry.
    const p2 = packages[1]!;
    await withdraw(p2, (await extrasOf(p2)).find((x) => enAU(x.name) === 'Musk ox safari')!.id);
    await inline(p2, { name: text('Musk ox safari'), pricingUnit: 'per_booking', maxPerBooking: 2 });
    // Prices: package 1 published and then a draft; a booking of package 1 with two extras.
    const versionId = await pricePackageFully(admin, w.pkg.id);
    await must(admin.post(`/admin/pricing/packages/${w.pkg.id}/price-versions`, { label: 'Next year', copyCurrent: true }), 'draft', 201);
    const { bookingId } = await makeBookingFor(t, { pkg: w.pkg, edition: w.edition, versionId });
    const p1 = await extrasOf(w.pkg.id);
    const byName = (n: string) => p1.find((x) => enAU(x.name) === n)!.id;
    await t.prisma.bookingExtra.createMany({ data: [
      { bookingId, extraId: byName('Ice cap hike'), quantity: 1, travellerSlot: 1 },
      { bookingId, extraId: byName('Musk ox safari'), quantity: 1 },
    ] });
    const roomId = (await must(admin.get(`/admin/catalogue/packages/${w.pkg.id}`), 'package')).body.hotels[0].rooms[0].id as string;
    const runner = { participationType: 'runner_with_entry', raceDistanceId: w.distanceId };
    const supporter = { participationType: 'supporter' };
    const configs: Array<Record<string, unknown>> = [
      { rooms: [{ roomOptionId: roomId, travellers: [runner] }] },
      { rooms: [{ roomOptionId: roomId, travellers: [runner, supporter] }], extras: [{ extraId: byName('Ice cap hike'), travellerSlots: [1, 2] }, { extraId: byName('Musk ox safari'), quantity: 2 }, { extraId: byName('Northern lights evening'), travellerSlots: [2] }] },
      { rooms: [{ roomOptionId: roomId, travellers: [runner, supporter] }, { roomOptionId: roomId, travellers: [supporter] }], extras: [{ extraId: byName('Northern lights evening'), travellerSlots: [2, 3] }] },
      { rooms: [{ roomOptionId: roomId, travellers: [runner, supporter] }, { roomOptionId: roomId, travellers: [supporter, supporter] }], extras: [{ extraId: byName('Ice cap hike'), travellerSlots: [1, 2, 3, 4] }] },
      { rooms: [{ roomOptionId: roomId, travellers: [supporter] }], extraNightsAfter: 1 },
      { rooms: [{ roomOptionId: roomId, travellers: [runner] }], extras: [{ extraId: byName('Northern lights evening'), travellerSlots: [1] }] },
      { rooms: [{ roomOptionId: roomId, travellers: [runner] }], extras: [{ extraId: byName('Musk ox safari'), quantity: 3 }] },
    ];
    const quotes = t.app.get(QuoteService);
    const totals = async (tx: Prisma.TransactionClient) => {
      const out: unknown[] = [];
      for (const c of configs) {
        try {
          const b = await quotes.priceIn(tx, { packageId: w.pkg.id, extraNightsBefore: 0, extraNightsAfter: 0, extras: [], ...c } as never, { audience: 'staff', now: new Date() });
          out.push({ total: b.totalMinor.toString(), version: b.priceVersionId, lines: JSON.stringify({ ...b, computedAt: null }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) });
        } catch (e) {
          out.push({ refused: (e as { code?: string }).code ?? String(e) });
        }
      }
      return out;
    };

    await rolledBack(async (tx) => {
      const before = { rows: await referencing(tx, packages), totals: await totals(tx) };
      expect(before.totals.filter((x) => 'total' in (x as object)).length).toBe(4);
      await migrateAgain(tx, [w.race.id]);
      const entries = await entriesOf(tx, w.race.id);
      expect(entries.map((e) => enAU(e.name)).sort()).toEqual(['Ice cap hike', 'Kangerlussuaq town tour', 'Musk ox safari', 'Northern lights evening']);
      expect(entries.every((e) => e.archivedAt === null)).toBe(true);
      expect(entries.find((e) => enAU(e.name) === 'Musk ox safari')!.offers.length).toBe(5);
      for (const e of entries.filter((x) => enAU(x.name) !== 'Musk ox safari')) expect(e.offers.length).toBe(4);
      expect(await referencing(tx, packages)).toEqual(before.rows);
      expect(await totals(tx)).toEqual(before.totals);
    });
  });
});

describe('migration 0049, merge rules', () => {
  it('merges only the same race, kind, unit, audience, name and description; keeps one live offer per package; archives withdrawn-only groups; runs again idempotently', async () => {
    const w = await buildWorld(admin, { priced: false });
    const p = w.pkg.id;
    const sled = { name: text('Dog sled'), description: text('Two hours.') };
    await inline(p, sled);
    await inline(p, { ...sled, pricingUnit: 'per_booking' });
    await inline(p, { ...sled, availableTo: 'runners' });
    await inline(p, { ...sled, description: text('Three hours.') });
    await inline(p, { ...sled, kind: 'experience' });
    await inline(p, sled); // a second identical live copy in the same package
    await withdraw(p, (await inline(p, { name: text('Old outing') })).body.extras.at(-1).id);
    await withdraw(p, (await inline(p, { name: text('Boat trip') })).body.extras.at(-1).id);
    await inline(p, { name: text('Boat trip') }); // withdrawn and added again
    const q = await copyOf(w); // a second package with the same live extras
    const s = await copyOf(w); // a package that will be deleted
    await inline(s, { name: text('Only in the deleted package') });
    const other = await buildWorld(admin, { priced: false });
    await inline(other.pkg.id, sled);

    await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE packages SET "deletedAt" = now() WHERE id = $1::uuid`, s);
      const before = await referencing(tx, [p, q, s, other.pkg.id]);
      await migrateAgain(tx, [w.race.id, other.race.id]);
      const entries = await entriesOf(tx, w.race.id);
      const key = (e: (typeof entries)[number]) => `${enAU(e.name)}|${e.kind}|${e.pricingUnit}|${e.availableTo}|${enAU(e.description) ?? ''}`;
      const keys = entries.map(key).sort();
      expect(keys).toEqual([
        'Boat trip|excursion|per_person|all|Guided, warm clothes included.',
        'City tour|excursion|per_person|all|',
        'Dog sled|excursion|per_booking|all|Two hours.',
        'Dog sled|excursion|per_person|all|Three hours.',
        'Dog sled|excursion|per_person|all|Two hours.',
        'Dog sled|excursion|per_person|all|Two hours.',
        'Dog sled|excursion|per_person|runners|Two hours.',
        'Dog sled|experience|per_person|all|Two hours.',
        'Old outing|excursion|per_person|all|Guided, warm clothes included.',
        'Only in the deleted package|excursion|per_person|all|Guided, warm clothes included.',
      ]);
      // Archived: only the groups with no live offer in a live package.
      expect(entries.filter((e) => e.archivedAt !== null).map((e) => enAU(e.name)).sort()).toEqual(['Old outing', 'Only in the deleted package']);
      // One live offer of an entry per live package, and the two identical copies of one package in two entries.
      for (const e of entries) {
        const live = e.offers.filter((o) => o.deletedAt === null && o.packageId !== s);
        expect(new Set(live.map((o) => o.packageId)).size).toBe(live.length);
      }
      const plainSled = entries.filter((e) => key(e) === 'Dog sled|excursion|per_person|all|Two hours.');
      expect(plainSled.map((e) => e.offers.filter((o) => o.packageId === p).length)).toEqual([1, 1]);
      const boat = entries.find((e) => enAU(e.name) === 'Boat trip')!;
      expect(boat.archivedAt).toBeNull();
      expect(boat.offers.filter((o) => o.packageId === p).length).toBe(2);
      // Another race never shares an entry.
      expect((await entriesOf(tx, other.race.id)).map((e) => enAU(e.name)).sort()).toEqual(['City tour', 'Dog sled']);
      // Only the new column changed; and a second run changes nothing.
      expect(await referencing(tx, [p, q, s, other.pkg.id])).toEqual(before);
      const count = await tx.raceExtra.count();
      const map = await tx.extra.findMany({ where: { packageId: { in: [p, q, s] } }, select: { id: true, raceExtraId: true }, orderBy: { id: 'asc' } });
      for (const st of statements) await tx.$executeRawUnsafe(st);
      expect(await tx.raceExtra.count()).toBe(count);
      expect(await tx.extra.findMany({ where: { packageId: { in: [p, q, s] } }, select: { id: true, raceExtraId: true }, orderBy: { id: 'asc' } })).toEqual(map);
    });
  });
});
