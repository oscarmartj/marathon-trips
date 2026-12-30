import type { Prisma } from '../../generated/prisma/client';
import { FALLBACK_NAMES, NO_CLAIMS, publicName, publicString, type AllowedClaims } from '../../platform/claims';
import type { PublicCustomField } from '../../platform/common/custom-fields/custom-fields.service';
import { EDITION_SALE_SELECT, editionTakesSales, type EditionSaleFacts } from './sellability';

/**
 * Which claim words a race's and a package's texts may use (task 22.5), from the same flags as the badges.
 */

/**
 * `guaranteedEntry` for one package (plan 5.2): the race has the claim switched on AND the package has at least one
 * entry stock pool AND every one of them is confirmed by the supplier. Task 21.4: never for a closed edition (the callers
 * switch the claim off). The website shows the badge only when this is true.
 */
export function guaranteedEntryOf(claimEnabled: boolean, entryPools: Array<{ confirmedBySupplier: boolean }>): boolean {
  return claimEnabled && entryPools.length > 0 && entryPools.every((p) => p.confirmedBySupplier);
}

type Claims = ReadonlyArray<{ kind: string; enabled?: boolean }>;
const enabledKinds = (claims: Claims): string[] => claims.filter((c) => c.enabled !== false).map((c) => c.kind);

/** What a race's own texts may say. Never "guaranteed": that depends on confirmed stock and is a package's badge. */
export function raceClaimsAllowed(claims: Claims): AllowedClaims {
  return new Set(enabledKinds(claims).filter((k) => k !== 'guaranteed_entry'));
}

export function packageClaimsAllowed(claims: Claims, entryPools: Array<{ confirmedBySupplier: boolean }>, edition: EditionSaleFacts): AllowedClaims {
  const guaranteed = guaranteedEntryOf(enabledKinds(claims).includes('guaranteed_entry') && editionTakesSales(edition), entryPools);
  return new Set([...raceClaimsAllowed(claims), ...(guaranteed ? ['guaranteed_entry'] : [])]);
}

type Db = Prisma.TransactionClient;

export async function raceAllowed(db: Pick<Db, 'raceClaim'>, raceId: string): Promise<AllowedClaims> {
  return raceClaimsAllowed(await db.raceClaim.findMany({ where: { raceId, enabled: true }, select: { kind: true } }));
}

const PACKAGE_CLAIM_SELECT = {
  id: true, name: true,
  entryOptions: { select: { entryPool: { select: { confirmedBySupplier: true } } } },
  edition: { select: { ...EDITION_SALE_SELECT, year: true, race: { select: { name: true, claims: { where: { enabled: true }, select: { kind: true } } } } } },
} satisfies Prisma.PackageSelect;

export async function packageAllowed(db: Pick<Db, 'package'>, packageId: string): Promise<AllowedClaims> {
  const p = await db.package.findUnique({ where: { id: packageId }, select: PACKAGE_CLAIM_SELECT });
  if (!p) return NO_CLAIMS;
  return packageClaimsAllowed(p.edition.race.claims, p.entryOptions.map((o) => o.entryPool), p.edition);
}

export interface PublicTripNames { raceName: Record<string, string>; packageName: Record<string, string> }

/** The race and package names a customer may be shown, in emails, documents and their own pages. */
export async function publicTripNames(db: Pick<Db, 'package'>, packageId: string): Promise<PublicTripNames> {
  const p = await db.package.findUniqueOrThrow({ where: { id: packageId }, select: PACKAGE_CLAIM_SELECT });
  const { claims, name } = p.edition.race;
  return {
    raceName: publicName(name, raceClaimsAllowed(claims), FALLBACK_NAMES.race),
    packageName: publicName(p.name, packageClaimsAllowed(claims, p.entryOptions.map((o) => o.entryPool), p.edition), FALLBACK_NAMES.package),
  };
}

export async function publicRaceName(db: Pick<Db, 'race'>, raceId: string): Promise<Record<string, string>> {
  const r = await db.race.findUniqueOrThrow({ where: { id: raceId }, select: { name: true, claims: { where: { enabled: true }, select: { kind: true } } } });
  return publicName(r.name, raceClaimsAllowed(r.claims), FALLBACK_NAMES.race);
}

/** A field is left out when its label (no claim ever) or its value uses a claim that is not allowed. */
export function publicFields(fields: PublicCustomField[], allowed: AllowedClaims): PublicCustomField[] {
  const clean = (s: unknown, a: AllowedClaims) => typeof s !== 'string' || publicString(s, a, '\u0000') === s;
  return fields.filter((f) =>
    Object.values(f.label).every((s) => clean(s, NO_CLAIMS))
    && (f.options ?? []).every((o) => Object.values(o.label).every((s) => clean(s, NO_CLAIMS)))
    && [f.value].flat().every((s) => clean(s, allowed)));
}
