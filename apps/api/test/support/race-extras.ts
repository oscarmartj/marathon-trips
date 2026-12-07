// Test helpers for the race extras catalogue (task 16.1a; plan docs/plans/16.1a-race-extras-catalogue.md). An extra is
// an offer of a catalogue entry and copies its fields (migration 0049 refuses a copy that differs), so fixtures that
// write extras straight to the database go through these.
import type { Prisma, PrismaClient } from '../../src/generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;
type EntryFields = Pick<Prisma.RaceExtraUncheckedCreateInput, 'kind' | 'name' | 'description' | 'pricingUnit' | 'availableTo'>;
type OfferFields = Omit<Prisma.ExtraUncheckedCreateInput, 'packageId' | 'raceExtraId' | keyof EntryFields | 'id'>;

/** A new catalogue entry of the package's race, offered by the package. */
export async function createOfferedExtra(db: Db, packageId: string, entry: EntryFields, offer: OfferFields = {}) {
  const pkg = await db.package.findUniqueOrThrow({ where: { id: packageId }, select: { edition: { select: { raceId: true } } } });
  const row = await db.raceExtra.create({ data: { raceId: pkg.edition.raceId, ...entry } });
  return db.extra.create({ data: { packageId, raceExtraId: row.id, kind: row.kind, name: row.name as Prisma.InputJsonValue, description: row.description as Prisma.InputJsonValue, pricingUnit: row.pricingUnit, availableTo: row.availableTo, ...offer } });
}

/** Changes the catalogue entry of an extra (the database copies it onto every offer) and, optionally, the offer itself. */
export async function changeExtra(db: Db, extraId: string, entry: Partial<EntryFields>, offer: Prisma.ExtraUncheckedUpdateInput = {}) {
  const x = await db.extra.findUniqueOrThrow({ where: { id: extraId }, select: { raceExtraId: true } });
  if (Object.keys(entry).length > 0) await db.raceExtra.update({ where: { id: x.raceExtraId }, data: entry });
  if (Object.keys(offer).length > 0) await db.extra.update({ where: { id: extraId }, data: offer });
}
