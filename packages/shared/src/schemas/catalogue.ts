import { z } from 'zod';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug';
import { RACE_ACCENT_KEYS } from '../brand/race-accents';
import { customFieldValuesSchema, customFiltersParamSchema } from './custom-field-values';
import type { PayReadinessView } from './pay-readiness';

// Request bodies and queries of the catalogue routes (task 1.1), shared by the API (validation) and the panel.
// Strict objects: an unknown field is a 422. `isDemo` is in none of them, so the API cannot set or change it.
// Amounts travel as strings of digits (plan 1.1); nothing here computes a price.

export const LOCALE_PATTERN = /^[a-z]{2}-[A-Z]{2}$/;
export const DEFAULT_LOCALE = 'en-AU';
/** The only currency sold for now (plan 0.1, assumption 2). The database column admits others. */
export const SUPPORTED_CURRENCIES = ['AUD'] as const;
/** Business validation limit for one deposit amount: A$1,000,000 in cents. */
export const MAX_DEPOSIT_MINOR = 100_000_000n;

const text = (max: number) => z.string().trim().min(1).max(max);
const localeKey = z.string().regex(LOCALE_PATTERN);

/** `{ "en-AU": "…", "es-ES": "…" }`; en-AU is mandatory. */
export const localisedTextSchema = (max = 300) =>
  z.record(localeKey, text(max)).refine((v) => typeof v[DEFAULT_LOCALE] === 'string', { message: 'en-AU is required' });
/** Same shape, but the field may be empty. */
export const optionalLocalisedTextSchema = (max = 5000) => z.record(localeKey, z.string().trim().max(max));

export const slugSchema = z.string().regex(SLUG_PATTERN).max(SLUG_MAX_LENGTH);
export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), { message: 'Not a calendar date' });
export const versionSchema = z.number().int().min(0);
export const uuidSchema = z.uuid();
const countryCode = z.string().regex(/^[A-Z]{2}$/);
const latitudeE7 = z.number().int().min(-900_000_000).max(900_000_000);
const longitudeE7 = z.number().int().min(-1_800_000_000).max(1_800_000_000);
const seoSchema = z.strictObject({ title: text(70).optional(), description: text(200).optional() });
const reason = z.string().trim().min(1).max(500).optional();

export const RACE_TYPES = ['road', 'trail', 'ultra', 'other'] as const;
export const RACE_STATUSES = ['draft', 'published', 'archived'] as const;
export const DISTANCE_KINDS = ['marathon', 'half', 'ten_k', 'five_k', 'ultra', 'other'] as const;
export const CLAIM_KINDS = ['official_partner', 'accredited_agent', 'guaranteed_entry', 'other'] as const;
export const EDITION_STATUSES = ['draft', 'announced', 'active', 'completed', 'cancelled'] as const;
export const SALE_STATUSES = ['draft', 'coming_soon', 'open', 'waitlist', 'sold_out', 'closed'] as const;
export const PARTICIPATION_TYPES = ['runner_with_entry', 'runner_own_entry', 'supporter'] as const;
export const ROOM_TYPES = ['single', 'twin', 'double', 'triple', 'quad', 'other'] as const;
export const EXTRA_KINDS = ['excursion', 'experience', 'transfer', 'meal', 'merchandise', 'other'] as const;
export const POOL_KINDS = ['entry', 'room', 'extra'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export type SaleStatus = (typeof SALE_STATUSES)[number];

/** Task 16.3: the steps of the package page, in order, and what the readiness check says about each. */
export const PACKAGE_SETUP_STEPS = ['details', 'entries', 'hotels', 'extras', 'prices', 'deposit', 'publish'] as const;
export type PackageSetupStep = (typeof PACKAGE_SETUP_STEPS)[number];
export const READINESS_STEP_STATES = ['done', 'todo', 'optional', 'not_needed'] as const;
export type ReadinessStepState = (typeof READINESS_STEP_STATES)[number];
/** Every code GET /admin/catalogue/packages/:id/readiness can list (the pricing gate's codes included). */
export const READINESS_CODES = [
  'demo_cannot_be_published', 'deposit_not_configured', 'no_current_price_version', 'price_version_incomplete', 'price_terms_changed',
  'no_participation', 'entries_missing', 'entry_stock_empty', 'no_room', 'room_stock_empty',
] as const;
export interface ReadinessItem {
  code: string;
  step: PackageSetupStep;
  message: string;
}
export interface PackageReadinessView {
  packageId: string;
  saleStatus: SaleStatus;
  ready: boolean;
  canOpenNow: boolean;
  missing: ReadinessItem[];
  steps: Record<PackageSetupStep, ReadinessStepState>;
}
/**
 * Task 19.5: GET /admin/catalogue/editions/:id/go-live, read only. A part the session may not read is null (never a false
 * "done"): `packages` needs catalogue.package.read, `pricesDraftDiffers` pricing.priceVersion.read and `payReadiness`
 * payments.providerAccount.read. No amounts.
 */
export interface GoLivePackageView {
  id: string;
  slug: string;
  name: string;
  currency: string;
  saleStatus: SaleStatus;
  version: number;
  extrasCount: number;
  ready: boolean;
  canOpenNow: boolean;
  missing: ReadinessItem[];
  steps: Record<PackageSetupStep, ReadinessStepState>;
  /** A draft with price changes not published yet; null when the session may not read prices. */
  pricesDraftDiffers: boolean | null;
  /** Whether the public website shows the package, by the rule the public catalogue uses, and if not the first reason. */
  publiclyVisible: boolean;
  hiddenReason: GoLiveHiddenReason | null;
}
export const GO_LIVE_HIDDEN_REASONS = ['demo', 'raceArchived', 'raceDraft', 'editionDraft', 'packageDraft'] as const;
export type GoLiveHiddenReason = (typeof GO_LIVE_HIDDEN_REASONS)[number];
export interface GoLiveView {
  race: { id: string; slug: string; name: string; status: RaceStatus; version: number; isDemo: boolean; distanceCount: number };
  edition: { id: string; year: number; status: EditionStatus; version: number };
  /** The booking terms page (`terms`) is published: a public fact. */
  termsPublished: boolean;
  /**
   * Task 20.2: "Can customers pay?", per currency the edition's packages charge in (AUD when none, or when the session may
   * not read packages). Null without payments.providerAccount.read.
   */
  payReadiness: PayReadinessView[] | null;
  /**
   * At most `packageLimit` packages, in slug order; `packagesTotal` counts them all (null with `packages`). Task 19.6: the
   * package named by `?packageId=` is added after them when it belongs to the edition and is not among them.
   */
  packages: GoLivePackageView[] | null;
  packagesTotal: number | null;
  packageLimit: number;
  visibility: { packages: boolean; pricing: boolean; payments: boolean };
  /** What the session may do from the checklist's buttons (the API checks again on each request). */
  can: { publishRace: boolean; announceEdition: boolean; openPackage: boolean };
}
/** Task 19.6: GET /admin/catalogue/editions/:id/go-live?packageId=<uuid> reads that package even beyond the limit. */
// Unknown query fields are ignored, as they were before the parameter existed (review 19.6, round 1).
export const goLiveQuerySchema = z.object({ packageId: z.uuid().optional() });
export type RaceStatus = (typeof RACE_STATUSES)[number];
export type EditionStatus = (typeof EDITION_STATUSES)[number];

// ---- Races, distances, claims, editions ----

const raceFields = {
  slug: slugSchema,
  name: localisedTextSchema(150),
  countryCode,
  city: text(100),
  timeZone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z_+\-0-9]+){0,2}$/).max(60),
  raceType: z.enum(RACE_TYPES),
  typicalMonth: z.number().int().min(1).max(12).nullable(),
  summary: localisedTextSchema(2000),
  websiteUrl: z.url({ protocol: /^https?$/ }).max(300).nullable(),
  latitudeE7: latitudeE7.nullable(),
  longitudeE7: longitudeE7.nullable(),
  seo: seoSchema,
  /** Values of the custom fields defined in the panel (task 7.5): `{ key: value }`, null clears. */
  customFields: customFieldValuesSchema,
};

/** The first edition, created with the race when the admin already knows the date (task 14.2). Calendar dates, no time zone. */
export const firstEditionSchema = z.strictObject({
  startDate: isoDateSchema,
  endDate: isoDateSchema.nullable().default(null),
  dateStatus: z.enum(['provisional', 'confirmed']).default('provisional'),
});

export const createRaceSchema = z
  .strictObject({
    ...raceFields,
    firstEdition: firstEditionSchema.optional(),
    typicalMonth: raceFields.typicalMonth.default(null),
    websiteUrl: raceFields.websiteUrl.default(null),
    latitudeE7: raceFields.latitudeE7.default(null),
    longitudeE7: raceFields.longitudeE7.default(null),
    seo: raceFields.seo.default({}),
    customFields: raceFields.customFields.optional(),
    externalSource: text(40).optional(),
    externalId: text(100).optional(),
    reason,
  })
  .refine((v) => (v.externalSource === undefined) === (v.externalId === undefined), { message: 'externalSource and externalId go together' });
export const updateRaceSchema = z.strictObject({ ...Object.fromEntries(Object.entries(raceFields).map(([k, s]) => [k, s.optional()])) as { [K in keyof typeof raceFields]: z.ZodOptional<(typeof raceFields)[K]> }, version: versionSchema, reason });
export const statusChangeSchema = <T extends readonly [string, ...string[]]>(values: T) => z.strictObject({ status: z.enum(values), version: versionSchema, reason });
export const raceStatusChangeSchema = statusChangeSchema(RACE_STATUSES);
export const editionStatusChangeSchema = statusChangeSchema(EDITION_STATUSES);
export const saleStatusChangeSchema = statusChangeSchema(SALE_STATUSES);

/** The most races the home page features at once (task 15.1). */
export const MAX_FEATURED_RACES = 6;
export const setRaceFeaturedSchema = z.strictObject({ featured: z.boolean(), version: versionSchema, reason });
export const reorderFeaturedRacesSchema = z.strictObject({ raceIds: z.array(z.uuid()).min(1).max(MAX_FEATURED_RACES), reason });

export const distanceSchema = z.strictObject({
  kind: z.enum(DISTANCE_KINDS),
  distanceMetres: z.number().int().min(1).max(1_000_000),
  name: localisedTextSchema(100),
});
export const updateDistanceSchema = distanceSchema.partial();

export const setClaimSchema = z.strictObject({ enabled: z.boolean(), evidenceNote: z.string().trim().max(2000).default(''), reason });

const editionFields = {
  year: z.number().int().min(2000).max(2200),
  startDate: isoDateSchema.nullable().default(null),
  endDate: isoDateSchema.nullable().default(null),
  dateStatus: z.enum(['provisional', 'confirmed']).default('provisional'),
  notes: optionalLocalisedTextSchema(2000).default({}),
};
export const createEditionSchema = z.strictObject({ ...editionFields, reason });
export const updateEditionSchema = z.strictObject({
  startDate: isoDateSchema.nullable().optional(),
  endDate: isoDateSchema.nullable().optional(),
  dateStatus: z.enum(['provisional', 'confirmed']).optional(),
  notes: optionalLocalisedTextSchema(2000).optional(),
  version: versionSchema,
  reason,
});

// ---- Task 17.2: the story of a race (accent, challenge facts, "know before you go") and of an edition (itinerary) ----
// Plan: docs/plans/17.2-race-story-data.md. All optional; nothing is shown on the public page that staff did not write.

export const MAX_CHALLENGE_FACTS = 4;
export const MAX_KNOW_BEFORE_YOU_GO = 12;
export const MAX_ITINERARY_DAYS = 21;
export const STORY_LIMITS = { factValue: 24, factLabel: 60, knowItem: 300, dayTitle: 80, dayText: 400 } as const;

/** One figure of the strip on the race page: a short value ("42.2 km") and its label ("Marathon, Saturday"). */
export const challengeFactSchema = z.strictObject({
  value: localisedTextSchema(STORY_LIMITS.factValue),
  label: localisedTextSchema(STORY_LIMITS.factLabel),
});

/** The race story. A field that is left out is not changed; `accent: null` clears it, `[]` clears a list. */
export const updateRaceStorySchema = z
  .strictObject({
    accent: z.enum(RACE_ACCENT_KEYS).nullable().optional(),
    challengeFacts: z.array(challengeFactSchema).max(MAX_CHALLENGE_FACTS).optional(),
    knowBeforeYouGo: z.array(localisedTextSchema(STORY_LIMITS.knowItem)).max(MAX_KNOW_BEFORE_YOU_GO).optional(),
    version: versionSchema,
    reason,
  })
  .refine((v) => v.accent !== undefined || v.challengeFacts !== undefined || v.knowBeforeYouGo !== undefined, { message: 'Send at least one of accent, challengeFacts and knowBeforeYouGo' });

/** One day of an edition's itinerary: a date or a day number (all days of an edition use the same kind), a title, an optional text and the race-day mark. */
export const storyDaySchema = z
  .strictObject({
    dayNumber: z.number().int().min(1).max(60).nullable().default(null),
    date: isoDateSchema.nullable().default(null),
    title: localisedTextSchema(STORY_LIMITS.dayTitle),
    text: optionalLocalisedTextSchema(STORY_LIMITS.dayText).default({}),
    raceDay: z.boolean().default(false),
  })
  .refine((d) => (d.dayNumber === null) !== (d.date === null), { message: 'Give a day number or a date, not both and not neither' });

export const updateEditionItinerarySchema = z.strictObject({
  days: z.array(storyDaySchema).max(MAX_ITINERARY_DAYS),
  version: versionSchema,
  reason,
});
export type ChallengeFact = z.infer<typeof challengeFactSchema>;
export type StoryDay = z.infer<typeof storyDaySchema>;

// ---- Task 17.3: race collections ----
// Plan: docs/plans/17.3-race-collections.md. Staff manage collections; "Leaving soon" is computed from edition dates and has no row.

/** The slug of the automatic collection. Reserved: no managed collection can use it. */
export const LEAVING_SOON_SLUG = 'leaving-soon';
/** A race is "leaving soon" when a visible edition with a confirmed date starts today or within this many days. */
export const LEAVING_SOON_DAYS = 90;
export const MAX_COLLECTION_RACES = 100;
export const COLLECTION_LIMITS = { name: 60, description: 200 } as const;

const collectionSlug = slugSchema.refine((s) => s !== LEAVING_SOON_SLUG, { message: `"${LEAVING_SOON_SLUG}" is reserved for the automatic collection` });
const collectionFields = {
  slug: collectionSlug,
  name: localisedTextSchema(COLLECTION_LIMITS.name),
  description: optionalLocalisedTextSchema(COLLECTION_LIMITS.description),
  displayOrder: z.number().int().min(0).max(999),
  published: z.boolean(),
};
export const createCollectionSchema = z.strictObject({
  ...collectionFields,
  description: collectionFields.description.default({}),
  displayOrder: collectionFields.displayOrder.default(0),
  published: collectionFields.published.default(false),
  reason,
});
export const updateCollectionSchema = z
  .strictObject({
    slug: collectionFields.slug.optional(),
    name: collectionFields.name.optional(),
    description: collectionFields.description.optional(),
    displayOrder: collectionFields.displayOrder.optional(),
    published: collectionFields.published.optional(),
    version: versionSchema,
    reason,
  })
  .refine((v) => Object.entries(v).some(([k, x]) => !['version', 'reason'].includes(k) && x !== undefined), { message: 'Send at least one field to change' });
/** The whole set of races in a collection (replaces the old set). */
export const setCollectionRacesSchema = z.strictObject({
  raceIds: z.array(z.uuid()).max(MAX_COLLECTION_RACES).refine((ids) => new Set(ids).size === ids.length, { message: 'Each race can be listed once' }),
  version: versionSchema,
  reason,
});

// ---- Packages ----

const amountMinor = z
  .string()
  .regex(/^\d{1,12}$/)
  // zod 4 runs every check, so the refinement must not trust the regex: BigInt('1.5') would throw (a 500, not a 422).
  .refine((s) => /^\d{1,12}$/.test(s) && BigInt(s) <= MAX_DEPOSIT_MINOR, { message: 'Amount is above the allowed limit' });
/** Fixed deposit (per person or per booking, in the package currency) or a percentage in basis points. */
export const depositSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.enum(['per_person', 'per_booking']), amountMinor }),
  z.strictObject({ mode: z.literal('percent'), bps: z.number().int().min(1).max(10000) }),
]);

const packageFields = {
  slug: slugSchema,
  name: localisedTextSchema(150),
  checkInDate: isoDateSchema,
  checkOutDate: isoDateSchema,
  includes: optionalLocalisedTextSchema(),
  excludes: optionalLocalisedTextSchema(),
  // Task 10.4: instantBooking is not here: only an owner changes it, through its own route (setInstantBookingSchema).
  autoConfirmOnDeposit: z.boolean(),
  deposit: depositSchema.nullable(),
  balanceDueDate: isoDateSchema,
  minTravellers: z.number().int().min(1).max(50),
  maxTravellers: z.number().int().min(1).max(50),
  maxExtraNightsBefore: z.number().int().min(0).max(30),
  maxExtraNightsAfter: z.number().int().min(0).max(30),
  seo: seoSchema,
  customFields: customFieldValuesSchema,
};
export const createPackageSchema = z.strictObject({
  ...packageFields,
  includes: packageFields.includes.default({}),
  excludes: packageFields.excludes.default({}),
  autoConfirmOnDeposit: packageFields.autoConfirmOnDeposit.default(true),
  deposit: packageFields.deposit.default(null),
  minTravellers: packageFields.minTravellers.default(1),
  maxExtraNightsBefore: packageFields.maxExtraNightsBefore.default(0),
  maxExtraNightsAfter: packageFields.maxExtraNightsAfter.default(0),
  seo: packageFields.seo.default({}),
  customFields: packageFields.customFields.optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).default('AUD'),
  reason,
});
/** The currency cannot be changed after creation, and the sale status has its own route. */
export const updatePackageSchema = z.strictObject({
  ...(Object.fromEntries(Object.entries(packageFields).map(([k, s]) => [k, s.optional()])) as { [K in keyof typeof packageFields]: z.ZodOptional<(typeof packageFields)[K]> }),
  version: versionSchema,
  reason,
});

/**
 * Task 22.1: moves the dates of a package together with every live booking of it. The three dates are always sent, so what
 * the person confirmed is what is written; there is no amount, because a move never changes a price.
 */
export const movePackageDatesSchema = z.strictObject({
  version: versionSchema,
  checkInDate: isoDateSchema,
  checkOutDate: isoDateSchema,
  balanceDueDate: isoDateSchema,
  reason: z.string().trim().min(1).max(500),
  /**
   * The digest of the bookings the API said need a person's yes (409 package_move_needs_confirmation): those worse off and
   * those that may already have a voucher. It stands for exactly that list, amounts and dates included; any other list is asked about again.
   */
  confirmationDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type MovePackageDates = z.infer<typeof movePackageDatesSchema>;
/**
 * Why a customer is worse off after a move, all that apply: cancelling today costs more; the trip leaves earlier, so the
 * penalty goes up sooner; they get fewer nights; as many or more, but not every night they booked; or something they still
 * owe falls due earlier.
 */
export const PACKAGE_MOVE_WORSE = ['penalty_higher_today', 'penalty_rises_sooner', 'fewer_nights', 'other_nights', 'payment_due_sooner'] as const;
export type PackageMoveWorse = (typeof PACKAGE_MOVE_WORSE)[number];
/** Why a booking cannot be moved with its package. One of them stops the whole move. */
export const PACKAGE_MOVE_BLOCKERS = ['trip_started', 'new_dates_too_soon', 'paid_in_full', 'payment_in_progress', 'refund_in_progress', 'dispute_open', 'cancellation_requested'] as const;
export type PackageMoveBlocker = (typeof PACKAGE_MOVE_BLOCKERS)[number];

export const setParticipationSchema = z.strictObject({
  types: z.array(z.enum(PARTICIPATION_TYPES)).max(3).refine((a) => new Set(a).size === a.length, { message: 'Duplicate type' }),
});
export const entryOptionSchema = z.strictObject({ raceDistanceId: uuidSchema, entryPoolId: uuidSchema });
/**
 * Copy a package to another edition of the same race (task 1.2). The dates are required because they differ every
 * year; stock pools are created afresh in the target edition (empty and unconfirmed). The copy is always a draft.
 */
/**
 * Copies a package as a draft. Task 16.4: the target edition defaults to the package's own, the slug and name to
 * "<slug>-copy" and "<name> (copy)", and the dates to the package's own (only when the target is its own edition).
 */
export const duplicatePackageSchema = z.strictObject({
  targetEditionId: uuidSchema.optional(),
  slug: slugSchema.optional(),
  name: localisedTextSchema(150).optional(),
  checkInDate: isoDateSchema.optional(),
  checkOutDate: isoDateSchema.optional(),
  balanceDueDate: isoDateSchema.optional(),
  reason,
});
export const addPackageHotelSchema = z.strictObject({ hotelId: uuidSchema, displayOrder: z.number().int().min(0).max(100).default(0) });

export const roomOptionSchema = z
  .strictObject({
    roomType: z.enum(ROOM_TYPES),
    name: localisedTextSchema(100),
    minOccupancy: z.number().int().min(1).max(4),
    maxOccupancy: z.number().int().min(1).max(4),
    roomPoolId: uuidSchema,
  })
  .refine((v) => v.minOccupancy <= v.maxOccupancy, { message: 'minOccupancy must not exceed maxOccupancy', path: ['minOccupancy'] });
export const updateRoomOptionSchema = z.strictObject({
  roomType: z.enum(ROOM_TYPES).optional(),
  name: localisedTextSchema(100).optional(),
  minOccupancy: z.number().int().min(1).max(4).optional(),
  maxOccupancy: z.number().int().min(1).max(4).optional(),
  roomPoolId: uuidSchema.optional(),
});

const extraFields = {
  kind: z.enum(EXTRA_KINDS),
  name: localisedTextSchema(150),
  description: optionalLocalisedTextSchema(2000),
  pricingUnit: z.enum(['per_person', 'per_booking']),
  availableTo: z.enum(['all', 'runners', 'supporters']),
  mandatory: z.boolean(),
  maxPerBooking: z.number().int().min(1).max(100).nullable(),
  poolId: uuidSchema.nullable(),
  schedule: z.strictObject({ departure: text(100).optional(), origin: text(150).optional(), destination: text(150).optional() }).nullable(),
};
export const createExtraSchema = z.strictObject({
  ...extraFields,
  description: extraFields.description.default({}),
  availableTo: extraFields.availableTo.default('all'),
  mandatory: extraFields.mandatory.default(false),
  maxPerBooking: extraFields.maxPerBooking.default(null),
  poolId: extraFields.poolId.default(null),
  schedule: extraFields.schedule.default(null),
});
export const updateExtraSchema = z.strictObject({
  ...(Object.fromEntries(Object.entries(extraFields).map(([k, s]) => [k, s.optional()])) as { [K in keyof typeof extraFields]: z.ZodOptional<(typeof extraFields)[K]> }),
  version: versionSchema,
});

// ---- Task 16.1a: a race's catalogue of extras, and a package's offer of an entry ----

export const createRaceExtraSchema = z.strictObject({
  kind: extraFields.kind,
  name: extraFields.name,
  description: extraFields.description.default({}),
  pricingUnit: extraFields.pricingUnit,
  availableTo: extraFields.availableTo.default('all'),
});
export const updateRaceExtraSchema = z.strictObject({
  kind: extraFields.kind.optional(),
  name: extraFields.name.optional(),
  description: extraFields.description.optional(),
  pricingUnit: extraFields.pricingUnit.optional(),
  availableTo: extraFields.availableTo.optional(),
  /** true archives the entry (it can no longer be offered; existing offers keep working); false restores it. */
  archived: z.boolean().optional(),
  version: versionSchema,
});
/** Offers an entry of the package's race catalogue. */
export const offerExtraSchema = z.strictObject({
  raceExtraId: uuidSchema,
  mandatory: extraFields.mandatory.default(false),
  maxPerBooking: extraFields.maxPerBooking.default(null),
  poolId: extraFields.poolId.default(null),
  schedule: extraFields.schedule.default(null),
});
/**
 * POST /admin/catalogue/packages/:id/extras: an offer of a catalogue entry, or (until the panel moves to the catalogue,
 * task 16.1b) an extra typed in the package, which creates a new entry of the race's catalogue just for it.
 */
export const addPackageExtraSchema = z.union([offerExtraSchema, createExtraSchema]);

// ---- Hotels and inventory ----

const hotelFields = {
  name: text(150),
  address: text(300),
  city: text(100),
  countryCode,
  starRating: z.number().int().min(1).max(5).nullable(),
  description: optionalLocalisedTextSchema(2000),
  latitudeE7: latitudeE7.nullable(),
  longitudeE7: longitudeE7.nullable(),
};
export const createHotelSchema = z.strictObject({
  ...hotelFields,
  starRating: hotelFields.starRating.default(null),
  description: hotelFields.description.default({}),
  latitudeE7: hotelFields.latitudeE7.default(null),
  longitudeE7: hotelFields.longitudeE7.default(null),
});
export const updateHotelSchema = z.strictObject({
  ...(Object.fromEntries(Object.entries(hotelFields).map(([k, s]) => [k, s.optional()])) as { [K in keyof typeof hotelFields]: z.ZodOptional<(typeof hotelFields)[K]> }),
  version: versionSchema,
});

export const createPoolSchema = z.strictObject({
  kind: z.enum(POOL_KINDS),
  label: text(120),
  capacity: z.number().int().min(0).max(100_000),
  lowStockThreshold: z.number().int().min(0).max(100_000).nullable().default(null),
  confirmedBySupplier: z.boolean().default(false),
  confirmationNote: z.string().trim().max(1000).nullable().default(null),
});
export const updatePoolSchema = z.strictObject({
  label: text(120).optional(),
  /** Only while nothing uses the pool (task 16.2): otherwise 409 `pool_in_use` or `pool_has_movements`. */
  kind: z.enum(POOL_KINDS).optional(),
  capacity: z.number().int().min(0).max(100_000).optional(),
  lowStockThreshold: z.number().int().min(0).max(100_000).nullable().optional(),
  confirmedBySupplier: z.boolean().optional(),
  confirmationNote: z.string().trim().max(1000).nullable().optional(),
  version: versionSchema,
  reason,
});

// ---- Queries ----

const page = z.coerce.number().int().min(1).max(1000).default(1);
const pageSize = z.coerce.number().int().min(1).max(50).default(20);
export const publicRaceQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(80).optional(),
  country: countryCode.optional(),
  type: z.enum(RACE_TYPES).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  distance: z.enum(DISTANCE_KINDS).optional(),
  year: z.coerce.number().int().min(2000).max(2200).optional(),
  /** Task 17.3: the slug of a collection (a published one, or `leaving-soon`). */
  collection: slugSchema.optional(),
  page,
  pageSize,
});
export const adminRaceQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(80).optional(),
  status: z.enum(RACE_STATUSES).optional(),
  cf: customFiltersParamSchema.optional(),
  page,
  pageSize,
});

export const adminPackageQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(80).optional(),
  saleStatus: z.enum(SALE_STATUSES).optional(),
  editionId: uuidSchema.optional(),
  cf: customFiltersParamSchema.optional(),
  page,
  pageSize,
});
/** CSV export of the catalogue takes no options; the body is an empty object. */
export const catalogueExportBodySchema = z.strictObject({});

export type CreateRace = z.infer<typeof createRaceSchema>;
export type CreatePackage = z.infer<typeof createPackageSchema>;
export type PublicRaceQuery = z.infer<typeof publicRaceQuerySchema>;

/** Task 10.4: switching instant booking on or off for a package (owner and step-up only, plan 10.4, section 10). */
export const setInstantBookingSchema = z.strictObject({ enabled: z.boolean(), version: versionSchema, reason });
export type SetInstantBooking = z.infer<typeof setInstantBookingSchema>;
