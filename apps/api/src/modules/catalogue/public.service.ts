import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { SaleStatus, publicRaceQuerySchema } from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import { CustomFieldsService, type PublicCustomField } from '../../platform/common/custom-fields/custom-fields.service';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../platform/database/prisma.service';
import { FeatureFlagService } from '../../platform/flags/flags.service';
import type { ImageAsset } from '../../generated/prisma/client';
import { VIDEO_EMBEDS_FLAG } from './manifest';
import { publicGallery, publicImage } from './media-public';
import { guaranteedEntryOf, packageClaimsAllowed, publicFields, raceClaimsAllowed } from './claims';
import { FALLBACK_NAMES, NO_CLAIMS, publicName, publicString, withoutClaims } from '../../platform/claims';
import { publicAccent, publicChallengeFacts, publicItinerary, publicKnowBeforeYouGo } from './race-story';
import { notFound } from '../../platform/http/api-error';
import { FeaturedRacesService } from './featured.service';
import { RaceCollectionsService } from './race-collections.service';
import { collectionWhere } from './race-collections';
import { stockOf } from './inventory.service';
import { depositView } from './package.service';
import { NO_PUBLIC_PRICE, PublicPackagePrices } from './open-gates';
import { editionTakesSales, effectiveSaleStatus } from './sellability';
import type { EditionSaleFacts } from './sellability';
import { PUBLIC_SALE_STATUSES } from './transitions';
import { fromDate } from './support';

/** The sale status a visitor sees (task 21.4): a called-off or finished edition closes its packages. */
const publicSaleStatus = (edition: EditionSaleFacts, pkg: { saleStatus: string }): SaleStatus => effectiveSaleStatus(edition, pkg.saleStatus as SaleStatus);

type Pool = { capacity: number; consumed: number; lowStockThreshold: number | null; confirmedBySupplier: boolean };

/** What a visitor may see of a pool: three states, never the numbers (plan 5.2). */
const availability = (p: Pool) => stockOf(p).state;

export { guaranteedEntryOf };

/** Only these rows reach the public API: published, not demo, not deleted (plan 6.1). */
const PUBLIC_RACE = { status: 'published', isDemo: false, deletedAt: null } satisfies Prisma.RaceWhereInput;
const VISIBLE_PACKAGE = { deletedAt: null, saleStatus: { in: [...PUBLIC_SALE_STATUSES] } } satisfies Prisma.PackageWhereInput;
const VISIBLE_EDITION = { status: { not: 'draft' } } satisfies Prisma.RaceEditionWhereInput;

const localised = (v: unknown): Record<string, string> => (v && typeof v === 'object' ? (v as Record<string, string>) : {});

/** What the package view needs from the database. The panel preview uses the same include and the same builder. */
export const PACKAGE_VIEW_INCLUDE = {
  edition: true,
  participationOptions: { where: { enabled: true }, orderBy: { type: 'asc' } },
  entryOptions: { include: { raceDistance: true, entryPool: true }, orderBy: { createdAt: 'asc' } },
  hotels: { include: { hotel: true, rooms: { include: { roomPool: true }, orderBy: { createdAt: 'asc' } } }, orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }] },
  extras: { where: { deletedAt: null }, include: { pool: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.PackageInclude;

type ViewRace = Prisma.RaceGetPayload<{ include: { claims: true } }>;
type ViewPackage = Prisma.PackageGetPayload<{ include: typeof PACKAGE_VIEW_INCLUDE }>;

/**
 * The package as a visitor sees it (task 1.1), built from rows. `race.claims` may hold all claims; only enabled ones count.
 * It carries no stock numbers, and `guaranteedEntry` follows guaranteedEntryOf. Callers decide which packages may be shown.
 */
export function packageView(race: ViewRace, pkg: ViewPackage, customFields: PublicCustomField[] = []) {
  const claims = race.claims.filter((c) => c.enabled);
  const nights = Math.round((pkg.checkOutDate.getTime() - pkg.checkInDate.getTime()) / 86_400_000);
  const guaranteedClaim = claims.some((c) => c.kind === 'guaranteed_entry');
  // Task 22.5: every text is checked again on read; a claim can be switched off after it was written.
  const raceOwn = raceClaimsAllowed(claims);
  const own = packageClaimsAllowed(claims, pkg.entryOptions.map((o) => o.entryPool), pkg.edition);
  return {
    id: pkg.id, slug: pkg.slug, name: publicName(pkg.name, own, FALLBACK_NAMES.package), saleStatus: publicSaleStatus(pkg.edition, pkg), currency: pkg.currency,
    race: { slug: race.slug, name: publicName(race.name, raceOwn, FALLBACK_NAMES.race), claims: claims.map((c) => c.kind).filter((k) => k !== 'guaranteed_entry') },
    edition: { year: pkg.edition.year, startDate: fromDate(pkg.edition.startDate), dateStatus: pkg.edition.dateStatus, dateConfirmed: pkg.edition.dateStatus === 'confirmed' },
    checkInDate: fromDate(pkg.checkInDate), checkOutDate: fromDate(pkg.checkOutDate), nights,
    includes: withoutClaims(pkg.includes, own), excludes: withoutClaims(pkg.excludes, own),
    // Only fields staff marked visible to customers, with a value; nothing else from the stored object (task 7.5).
    customFields: publicFields(customFields, own),
    // Task 10.4 (plan 10.4, D11): instant booking is not advertised; the server offers it only on a request it can confirm.
    // Task 21.4: nothing to pay for an edition that closed.
    deposit: editionTakesSales(pkg.edition) ? depositView(pkg) : null, balanceDueDate: fromDate(pkg.balanceDueDate),
    minTravellers: pkg.minTravellers, maxTravellers: pkg.maxTravellers, maxExtraNightsBefore: pkg.maxExtraNightsBefore, maxExtraNightsAfter: pkg.maxExtraNightsAfter,
    participation: pkg.participationOptions.map((o) => o.type),
    guaranteedEntry: guaranteedEntryOf(guaranteedClaim && editionTakesSales(pkg.edition), pkg.entryOptions.map((o) => o.entryPool)),
    entries: pkg.entryOptions.map((o) => ({ id: o.id, distance: { id: o.raceDistance.id, kind: o.raceDistance.kind, distanceMetres: o.raceDistance.distanceMetres, name: publicName(o.raceDistance.name, raceOwn, FALLBACK_NAMES.distance) }, availability: availability(o.entryPool) })),
    hotels: pkg.hotels.map((h) => ({
      id: h.id, name: publicString(h.hotel.name, NO_CLAIMS, FALLBACK_NAMES.hotel), address: publicString(h.hotel.address, NO_CLAIMS), city: publicString(h.hotel.city, NO_CLAIMS), countryCode: h.hotel.countryCode, starRating: h.hotel.starRating, description: withoutClaims(h.hotel.description, NO_CLAIMS),
      rooms: h.rooms.map((r) => ({ id: r.id, roomType: r.roomType, name: publicName(r.name, own, FALLBACK_NAMES.room), minOccupancy: r.minOccupancy, maxOccupancy: r.maxOccupancy, availability: availability(r.roomPool) })),
    })),
    extras: pkg.extras.map((x) => ({
      id: x.id, kind: x.kind, name: publicName(x.name, raceOwn, FALLBACK_NAMES.extra), description: withoutClaims(x.description, raceOwn), pricingUnit: x.pricingUnit, availableTo: x.availableTo, mandatory: x.mandatory, maxPerBooking: x.maxPerBooking,
      schedule: publicSchedule(x.schedule, own), availability: x.pool ? availability(x.pool) : ('available' as const),
    })),
  };
}

/** A transfer's departure, origin and destination, without the ones that use a claim that is not allowed. */
const publicSchedule = (v: unknown, allowed: ReadonlySet<string>) =>
  v && typeof v === 'object' ? (Object.fromEntries(Object.entries(v).filter(([, s]) => typeof s !== 'string' || publicString(s, allowed, '') === s)) as Record<string, string>) : null;

/** Public reads. The sitemap and structured data (1.4) use these same methods, so a draft can never leak through them. */
@Injectable()
export class PublicCatalogueService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CustomFieldsService) private readonly customFields: CustomFieldsService,
    @Inject(FeaturedRacesService) private readonly featured: FeaturedRacesService,
    @Inject(RaceCollectionsService) private readonly collections: RaceCollectionsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
    @Inject(PublicPackagePrices) private readonly prices: PublicPackagePrices,
  ) {}

  /** The customer-visible custom fields of a package, for the public view and for the panel preview. */
  packageCustomFields(pkg: { customFields: unknown }): Promise<PublicCustomField[]> {
    return this.customFields.publicView('Package', pkg.customFields);
  }

  async searchRaces(q: z.infer<typeof publicRaceQuerySchema>) {
    const and: Prisma.RaceWhereInput[] = [];
    if (q.q) and.push({ OR: [{ slug: { contains: q.q, mode: 'insensitive' } }, { city: { contains: q.q, mode: 'insensitive' } }, { name: { path: ['en-AU'], string_contains: q.q, mode: 'insensitive' } }] });
    if (q.month) {
      const rows = await this.prisma.$queryRaw<Array<{ raceId: string }>>`SELECT DISTINCT "raceId" FROM race_editions WHERE status <> 'draft' AND "startDate" IS NOT NULL AND EXTRACT(MONTH FROM "startDate") = ${q.month}`;
      and.push({ OR: [{ typicalMonth: q.month }, { id: { in: rows.map((r) => r.raceId) } }] });
    }
    if (q.year) and.push({ editions: { some: { ...VISIBLE_EDITION, year: q.year } } });
    if (q.distance) and.push({ distances: { some: { kind: q.distance } } });
    // Task 17.3: a collection narrows the list; PUBLIC_RACE below still applies, so a collection never shows a draft, demo or deleted race.
    if (q.collection) and.push(collectionWhere(q.collection, new Date()));
    const where: Prisma.RaceWhereInput = { ...PUBLIC_RACE, ...(q.country ? { countryCode: q.country } : {}), ...(q.type ? { raceType: q.type } : {}), ...(and.length ? { AND: and } : {}) };
    const [total, rows] = await Promise.all([
      this.prisma.race.count({ where }),
      this.prisma.race.findMany({
        where, orderBy: [{ slug: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { distances: { orderBy: { distanceMetres: 'desc' } }, claims: { where: { enabled: true } }, editions: { where: VISIBLE_EDITION, orderBy: { year: 'desc' } }, mainImage: true },
      }),
    ]);
    return { items: rows.map((r) => this.raceSummary(r)), page: q.page, pageSize: q.pageSize, total };
  }

  private raceSummary(r: {
    slug: string; name: unknown; countryCode: string; city: string; raceType: string; typicalMonth: number | null; summary: unknown; websiteUrl: string | null;
    distances: Array<{ id: string; kind: string; distanceMetres: number; name: unknown }>;
    claims: Array<{ kind: string }>;
    editions: Array<{ year: number; startDate: Date | null; endDate: Date | null; dateStatus: string; status: string }>;
    mainImage: ImageAsset | null;
  }) {
    const allowed = raceClaimsAllowed(r.claims);
    const name = publicName(r.name, allowed, FALLBACK_NAMES.race);
    return {
      slug: r.slug, name, countryCode: r.countryCode, city: publicString(r.city, allowed), raceType: r.raceType, typicalMonth: r.typicalMonth, summary: withoutClaims(r.summary, allowed), websiteUrl: r.websiteUrl,
      distances: r.distances.map((d) => ({ id: d.id, kind: d.kind, distanceMetres: d.distanceMetres, name: publicName(d.name, allowed, FALLBACK_NAMES.distance) })),
      // guaranteed_entry is never a race-level badge: it depends on confirmed stock and is reported per package.
      claims: r.claims.map((c) => c.kind).filter((k) => k !== 'guaranteed_entry'),
      editions: r.editions.map((e) => ({ year: e.year, startDate: fromDate(e.startDate), endDate: fromDate(e.endDate), dateStatus: e.dateStatus, dateConfirmed: e.dateStatus === 'confirmed', status: e.status })),
      // Task 15.2a: the approved main image (null shows a placeholder); claims are checked again on read (plan 15.2, section 8).
      mainImage: publicImage(r.mainImage, this.config.PUBLIC_MEDIA_BASE_URL, name['en-AU']!, allowed),
    };
  }

  /** Task 17.3: published collections with at least one visible race, and "Leaving soon" when it has any. */
  publicCollections() {
    return this.collections.publicList();
  }

  /** The home page's featured races in the owner's order (task 15.1): the same filters and summary as the race list. */
  async featuredRaces() {
    const ids = await this.featured.publicIds();
    if (ids.length === 0) return { items: [] };
    const rows = await this.prisma.race.findMany({
      where: { ...PUBLIC_RACE, id: { in: ids } },
      include: { distances: { orderBy: { distanceMetres: 'desc' } }, claims: { where: { enabled: true } }, editions: { where: VISIBLE_EDITION, orderBy: { year: 'desc' } }, mainImage: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { items: ids.flatMap((id) => (byId.has(id) ? [this.raceSummary(byId.get(id)!)] : [])) };
  }

  async getRace(slug: string) {
    const race = await this.prisma.race.findFirst({
      where: { ...PUBLIC_RACE, slug },
      include: {
        distances: { orderBy: { distanceMetres: 'desc' } }, claims: { where: { enabled: true } }, mainImage: true,
        mediaItems: { orderBy: { position: 'asc' }, include: { image: true, posterImage: true } },
        editions: { where: VISIBLE_EDITION, orderBy: { year: 'desc' }, include: { packages: { where: VISIBLE_PACKAGE, orderBy: { slug: 'asc' }, include: { entryOptions: { include: { entryPool: true } } } } } },
      },
    });
    if (!race) throw notFound('race_not_found', 'Race not found');
    const guaranteedClaim = race.claims.some((c) => c.kind === 'guaranteed_entry');
    const videos = await this.flags.isEnabled(VIDEO_EMBEDS_FLAG);
    const claimsOn = raceClaimsAllowed(race.claims);
    const raceName = publicName(race.name, claimsOn, FALLBACK_NAMES.race)['en-AU']!;
    // Task 17.4: "from" prices, only for packages this read saw open (the provider checks again in its own snapshot).
    const openIds = race.editions.flatMap((e) => e.packages.filter((p) => publicSaleStatus(e, p) === 'open').map((p) => p.id));
    const prices = await this.prices.forPackages(openIds);
    const priceOf = (e: EditionSaleFacts, p: { id: string; saleStatus: string }) => (publicSaleStatus(e, p) === 'open' ? (prices.get(p.id) ?? NO_PUBLIC_PRICE) : NO_PUBLIC_PRICE);
    return {
      ...this.raceSummary(race),
      // Task 17.2: the race story. Empty when staff wrote nothing; text is checked again against the claims switched on now.
      accent: publicAccent(race.accent),
      challengeFacts: publicChallengeFacts(race.challengeFacts, claimsOn),
      knowBeforeYouGo: publicKnowBeforeYouGo(race.knowBeforeYouGo, claimsOn),
      gallery: publicGallery(race.mediaItems, this.config.PUBLIC_MEDIA_BASE_URL, raceName, claimsOn, videos),
      customFields: publicFields(await this.customFields.publicView('Race', race.customFields), claimsOn),
      editions: race.editions.map((e) => ({
        year: e.year, startDate: fromDate(e.startDate), endDate: fromDate(e.endDate), dateStatus: e.dateStatus, dateConfirmed: e.dateStatus === 'confirmed', status: e.status, notes: withoutClaims(e.notes, claimsOn),
        itinerary: publicItinerary(e.itinerary, claimsOn),
        packages: e.packages.map((p) => ({
          id: p.id, slug: p.slug, name: publicName(p.name, packageClaimsAllowed(race.claims, p.entryOptions.map((o) => o.entryPool), e), FALLBACK_NAMES.package), saleStatus: publicSaleStatus(e, p), checkInDate: fromDate(p.checkInDate), checkOutDate: fromDate(p.checkOutDate), currency: p.currency,
          guaranteedEntry: guaranteedEntryOf(guaranteedClaim && editionTakesSales(e), p.entryOptions.map((o) => o.entryPool)),
          fromPrice: priceOf(e, p).fromPrice, supporterFromPrice: priceOf(e, p).supporterFromPrice,
        })),
      })),
    };
  }

  async getPackage(raceSlug: string, year: number, packageSlug: string) {
    const race = await this.prisma.race.findFirst({ where: { ...PUBLIC_RACE, slug: raceSlug }, include: { claims: { where: { enabled: true } } } });
    if (!race) throw notFound('package_not_found', 'Package not found');
    const pkg = await this.prisma.package.findFirst({
      where: { ...VISIBLE_PACKAGE, slug: packageSlug, edition: { raceId: race.id, year, ...VISIBLE_EDITION } },
      include: PACKAGE_VIEW_INCLUDE,
    });
    if (!pkg) throw notFound('package_not_found', 'Package not found');
    return packageView(race, pkg, await this.packageCustomFields(pkg));
  }

  /** Every URL-worthy public package, for the sitemap (1.4): the same filters as the pages themselves. */
  async listPublicPackages() {
    const rows = await this.prisma.package.findMany({
      where: { ...VISIBLE_PACKAGE, edition: { ...VISIBLE_EDITION, race: PUBLIC_RACE } },
      select: { slug: true, updatedAt: true, edition: { select: { year: true, race: { select: { slug: true } } } } },
      orderBy: [{ id: 'asc' }],
    });
    return rows.map((r) => ({ raceSlug: r.edition.race.slug, year: r.edition.year, packageSlug: r.slug, updatedAt: r.updatedAt }));
  }

  async listPublicRaceSlugs() {
    return (await this.prisma.race.findMany({ where: PUBLIC_RACE, select: { slug: true, updatedAt: true }, orderBy: { slug: 'asc' } })).map((r) => ({ slug: r.slug, updatedAt: r.updatedAt }));
  }
}
