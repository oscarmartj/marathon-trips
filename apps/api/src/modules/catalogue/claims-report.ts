import type { Prisma } from '../../generated/prisma/client';
import { NO_CLAIMS, claimsIn, isLegalAddress, omitClaims, type AllowedClaims, type ClaimModel, type ClaimOptions } from '../../platform/claims';
import { packageClaimsAllowed, raceClaimsAllowed } from './claims';

export interface ClaimRow {
  model: ClaimModel; id: string; field: string; word: string; kind: string;
  /** Set for a race's own texts. */
  raceId?: string;
  /** A content page's address, and the paragraphs the website leaves out of it. */
  slug?: string; omitted?: Array<{ number: number; text: string }>;
}

type Row = { id: string } & Record<string, unknown>;

/**
 * Task 22.5: the stored texts that use a claim word they may not, as things stand now. Read only: nothing is changed, and
 * the public answers already leave these texts out. With `raceId`, only that race's own texts.
 */
export async function claimsReport(db: Prisma.TransactionClient, opts: { raceId?: string } = {}): Promise<ClaimRow[]> {
  const out: ClaimRow[] = [];
  const add = (model: ClaimModel, rows: object[], allowed: AllowedClaims = NO_CLAIMS, options: ClaimOptions = {}) => {
    for (const row of rows as Row[]) for (const hit of claimsIn(model, row, allowed, options)) out.push({ model, id: row.id, ...hit });
  };

  const races = await db.race.findMany({
    where: { deletedAt: null, ...(opts.raceId ? { id: opts.raceId } : {}) },
    orderBy: { slug: 'asc' },
    include: {
      claims: { where: { enabled: true } }, distances: true, extras: true, mediaItems: true, contentGuides: true,
      editions: {
        include: {
          packages: {
            where: { deletedAt: null },
            include: { entryOptions: { include: { entryPool: true } }, hotels: { include: { rooms: true } }, extras: { where: { deletedAt: null } } },
          },
        },
      },
    },
  });
  for (const race of races) {
    const before = out.length;
    const allowed = raceClaimsAllowed(race.claims);
    add('Race', [race], allowed);
    add('RaceDistance', race.distances, allowed);
    add('RaceExtra', race.extras, allowed);
    add('RaceMediaItem', race.mediaItems, allowed);
    add('ImageAsset', await db.imageAsset.findMany({ where: { ownerModule: 'catalogue', ownerId: race.id, status: { not: 'retired' } } }), allowed);
    add('ContentGuide', race.contentGuides, allowed);
    add('RaceEdition', race.editions, allowed);
    for (const edition of race.editions) {
      for (const p of edition.packages) {
        const own = packageClaimsAllowed(race.claims, p.entryOptions.map((o) => o.entryPool), edition);
        add('Package', [p], own);
        add('RoomOption', p.hotels.flatMap((h) => h.rooms), own);
        add('Extra', p.extras, own);
      }
    }
    for (const row of out.slice(before)) row.raceId = race.id;
  }
  if (opts.raceId) return out;

  add('Hotel', await db.hotel.findMany({ where: { deletedAt: null } }));
  add('RaceCollection', await db.raceCollection.findMany());
  const pages = await db.contentPage.findMany();
  for (const p of pages) {
    const legal = isLegalAddress(p.slug);
    for (const hit of claimsIn('ContentPage', p, NO_CLAIMS, { legal })) {
      const value = hit.field === 'ContentPage.intro' ? p.intro : hit.field === 'ContentPage.body' ? p.body : null;
      const omitted = !legal && value !== null ? omitClaims(value, NO_CLAIMS).omitted : [];
      out.push({ model: 'ContentPage', id: p.id, ...hit, slug: p.slug, ...(omitted.length ? { omitted } : {}) });
    }
  }
  add('ContentFaq', await db.contentFaq.findMany());
  add('ContentBanner', await db.contentBanner.findMany());
  add('ContentMenuItem', await db.contentMenuItem.findMany());
  add('MediaAsset', await db.mediaAsset.findMany());
  add('MessageTemplate', await db.messageTemplate.findMany({ where: { status: { not: 'archived' } } }));
  add('CancellationPolicy', await db.cancellationPolicy.findMany({ where: { status: { not: 'archived' } } }), NO_CLAIMS, { legal: true });
  add('PaymentMethodConfig', await db.paymentMethodConfig.findMany());
  add('CustomFieldDefinition', await db.customFieldDefinition.findMany({ where: { archivedAt: null } }));
  return out;
}
