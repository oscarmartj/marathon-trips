import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { MAX_GALLERY_ITEMS } from '@mt/shared';
import type { addGalleryImageSchema, addGalleryVideoSchema, imageFocusSchema, reorderGallerySchema, setMainImageSchema, updateGalleryItemSchema, updateImageDetailsSchema } from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import type { ImageAsset } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../platform/database/prisma.service';
import { ApiError, conflict, notFound, unprocessable } from '../../platform/http/api-error';
import { MAIN_MIN } from '../../platform/media/derivatives';
import { ImageAssetService, type RetireReason, derivativesOf } from '../../platform/media/image-asset.service';
import { assertClaimFree } from '../../platform/claims';
import { raceClaimsAllowed } from './claims';
import { Tx, versionConflict, view } from './support';
import { parseVideoUrl } from './video-url';

type Actor = AuditActor & { id: string };
export const MEDIA_OWNER = 'catalogue';
/** Section 4: images of a race deleted this long ago are retired. */
export const DELETED_RACE_MEDIA_RETIRE_DAYS = 90;

/**
 * The refusals a concurrent change can cause, and only those: the deferred gallery-position unique (checked at commit) and
 * the two approval triggers of migration 0047. They become 409 media_conflict; any other database error stays a 500.
 */
export function isMediaRace(err: unknown): boolean {
  const meta = err instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(err.meta ?? {}) : '';
  const text = `${(err as Error)?.message ?? ''} ${meta} ${JSON.stringify((err as { cause?: unknown })?.cause ?? '')}`;
  return /race_media_items_position_key/.test(text) || /race media: image [0-9a-f-]{36} is not approved for this race|image_assets: image [0-9a-f-]{36} is (in use|a main image)/.test(text);
}

const mediaConflict = () => conflict('media_conflict', 'Someone else changed the images of this race. Reload and try again.');

/** An asset view for the panel: details, sizes and where it is used; never file bytes or anything from the upload's name. */
function assetView(a: ImageAsset, uses: string[] = []) {
  const { derivatives: _d, masterKey: _m, ...rest } = a;
  return view({
    ...rest,
    derivatives: derivativesOf(a).map((d) => ({ kind: d.kind, width: d.width, height: d.height, public: d.area === 'public' })),
    rightsConfirmed: a.rightsConfirmedAt !== null,
    approved: a.status === 'ready' && a.rightsConfirmedAt !== null && (a.altText.trim().length > 0 || a.decorative),
    uses,
  });
}

/** Task 22.5: the words of an image (alt text, credit) and of its gallery entry (video title, caption). */
function assertMediaClaims(allowed: ReadonlySet<string>, image: { altText?: string; credit?: string }, item: { videoTitle?: unknown; caption?: unknown } = {}, previous?: ImageAsset): void {
  const { altText, credit } = image;
  assertClaimFree('ImageAsset', { altText, credit }, allowed, { code: 'media_claim_text', previous });
  assertClaimFree('RaceMediaItem', item, allowed, { code: 'media_claim_text' });
}

/**
 * Task 15.2a (plan docs/plans/15.2-race-media.md, sections 4, 5 and 8): how races use uploaded images. Every write that
 * assigns, retires, reorders or adds takes the race row (FOR UPDATE), then the asset row, in that order, and checks again
 * inside the lock. The database repeats the approval rule in triggers.
 */
@Injectable()
export class RaceMediaService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ImageAssetService) private readonly assets: ImageAssetService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Hooks the platform calls (restore re-apply, rebuild, maintenance). */
  register(): void {
    this.assets.registerOwner(MEDIA_OWNER, {
      detach: async (tx, assetId) => void (await this.detachEverywhere(tx, assetId)),
      publicAllowed: async (raceId) => (await this.prisma.race.count({ where: { id: raceId, deletedAt: null } })) === 1,
      lockOwner: async (tx, raceId) => ({ publicAllowed: !(await this.lockRace(tx, raceId, { includeDeleted: true })).deletedAt }),
      maintenance: async (now) => void (await this.retireMediaOfLongDeletedRaces(now)),
    });
  }

  /** 404 for a missing or deleted race (checked before an upload body is read). */
  async assertRace(raceId: string): Promise<void> {
    if ((await this.prisma.race.count({ where: { id: raceId, deletedAt: null } })) !== 1) throw notFound('race_not_found', 'Race not found');
  }

  private async lockRace(tx: Tx, raceId: string, opts: { includeDeleted?: boolean } = {}) {
    await tx.$queryRaw`SELECT 1 FROM races WHERE id = ${raceId}::uuid FOR UPDATE`;
    const race = await tx.race.findUnique({ where: { id: raceId }, include: { claims: { where: { enabled: true } } } });
    if (!race || (!opts.includeDeleted && race.deletedAt)) throw notFound('race_not_found', 'Race not found');
    return { ...race, enabledClaims: raceClaimsAllowed(race.claims) };
  }

  private async lockOwnedAsset(tx: Tx, raceId: string, id: string): Promise<ImageAsset> {
    const a = await this.assets.lock(tx, id);
    if (!a || a.ownerModule !== MEDIA_OWNER || a.ownerId !== raceId) throw notFound('media_not_found', 'Image not found');
    return a;
  }

  private async usesOf(tx: Tx | PrismaService, assetId: string): Promise<string[]> {
    const [main, items] = await Promise.all([
      tx.race.count({ where: { mainImageId: assetId } }),
      tx.raceMediaItem.findMany({ where: { OR: [{ imageId: assetId }, { posterImageId: assetId }] }, select: { imageId: true } }),
    ]);
    return [...(main > 0 ? ['main_image'] : []), ...items.map((i) => (i.imageId === assetId ? 'gallery_image' : 'video_poster'))];
  }

  private async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (isMediaRace(err)) throw mediaConflict();
      throw err;
    }
  }

  // ---- Reads ----

  async list(raceId: string) {
    const race = await this.prisma.race.findFirst({ where: { id: raceId, deletedAt: null }, select: { id: true, version: true, mainImageId: true } });
    if (!race) throw notFound('race_not_found', 'Race not found');
    const [assets, items] = await Promise.all([
      this.prisma.imageAsset.findMany({ where: { ownerModule: MEDIA_OWNER, ownerId: raceId, status: { not: 'retired' } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.raceMediaItem.findMany({ where: { raceId }, orderBy: { position: 'asc' } }),
    ]);
    const usesOf = (id: string) => [
      ...(race.mainImageId === id ? ['main_image'] : []),
      ...items.filter((i) => i.imageId === id).map(() => 'gallery_image'),
      ...items.filter((i) => i.posterImageId === id).map(() => 'video_poster'),
    ];
    return {
      race: { id: race.id, version: race.version, mainImageId: race.mainImageId },
      images: assets.map((a) => assetView(a, usesOf(a.id))),
      gallery: view(items),
      limits: { maxGalleryItems: MAX_GALLERY_ITEMS, maxBytes: this.config.MEDIA_MAX_BYTES, mainMinWidth: MAIN_MIN.width, mainMinHeight: MAIN_MIN.height },
      status: this.assets.status(),
    };
  }

  async getImage(raceId: string, id: string) {
    await this.assertRace(raceId);
    const a = await this.assets.getOwned(MEDIA_OWNER, raceId, id);
    if (a.status === 'retired') throw notFound('media_not_found', 'Image not found');
    return assetView(a, await this.usesOf(this.prisma, id));
  }

  async preview(raceId: string, id: string, kind: string) {
    await this.assertRace(raceId);
    return this.assets.previewBytes(await this.assets.getOwned(MEDIA_OWNER, raceId, id), kind);
  }

  // ---- Upload and details ----

  async upload(actor: Actor, raceId: string, contentType: string, bytes: Buffer) {
    await this.assertRace(raceId);
    // The audit line is written in the transaction that makes the image ready (no image without its record).
    const { asset, duplicate } = await this.assets.ingest({ ownerModule: MEDIA_OWNER, ownerId: raceId, uploadedById: actor.id, contentType, bytes }, new Date(), (tx, ready) => this.audit.record(tx, {
      actor, action: 'catalogue.media.uploaded', entityType: 'ImageAsset', entityId: ready.id, fieldClasses: { sizeBytes: 'nopii', raceId: 'nopii' },
      after: { raceId, checksumSha256: ready.checksumSha256, sizeBytes: bytes.length, width: ready.width, height: ready.height },
    }).then(() => undefined));
    return { ...assetView(asset, duplicate ? await this.usesOf(this.prisma, asset.id) : []), duplicate };
  }

  async updateDetails(actor: Actor, raceId: string, id: string, input: z.infer<typeof updateImageDetailsSchema>) {
    return this.run(async (tx) => {
      const race = await this.lockRace(tx, raceId);
      const before = await this.lockOwnedAsset(tx, raceId, id);
      assertMediaClaims(race.enabledClaims, { altText: input.altText, credit: input.credit }, {}, before);
      const uses = await this.usesOf(tx, id);
      const alt = input.altText ?? before.altText;
      const decorative = input.decorative ?? before.decorative;
      if (uses.includes('main_image') && (decorative || !alt.trim())) throw unprocessable('media_main_needs_alt', 'The main image needs alt text and cannot be decorative');
      if (uses.length > 0 && ((!alt.trim() && !decorative) || input.rightsConfirmed === false)) throw unprocessable('media_in_use_needs_approval', 'An image in use needs alt text and confirmed rights. Remove it from the race first.');
      const after = await this.assets.updateDetails(tx, before, input.version, input, actor.id);
      const pick = (a: ImageAsset) => ({ altText: a.altText, decorative: a.decorative, credit: a.credit, licence: a.licence, licenceUrl: a.licenceUrl, rightsConfirmedAt: a.rightsConfirmedAt });
      await this.audit.record(tx, { actor, action: 'catalogue.media.updated', entityType: 'ImageAsset', entityId: id, before: view(pick(before)), after: view(pick(after)) });
      if (!before.rightsConfirmedAt && after.rightsConfirmedAt) {
        await this.audit.record(tx, { actor, action: 'catalogue.media.rights_confirmed', entityType: 'ImageAsset', entityId: id, after: { rightsConfirmedAt: after.rightsConfirmedAt.toISOString(), licence: after.licence } });
      }
      return assetView(after, uses);
    });
  }

  async setFocus(actor: Actor, raceId: string, id: string, input: z.infer<typeof imageFocusSchema>) {
    await this.assertRace(raceId);
    // The race is locked inside the focal point's transaction (lockOwner hook), and the audit line is written there too.
    const after = await this.assets.setFocus({ ownerModule: MEDIA_OWNER, ownerId: raceId }, id, input, new Date(), (tx, before, changed) => this.audit.record(tx, {
      actor, action: 'catalogue.media.updated', entityType: 'ImageAsset', entityId: id,
      before: { focusXBp: before.focusXBp, focusYBp: before.focusYBp }, after: { focusXBp: changed.focusXBp, focusYBp: changed.focusYBp },
    }).then(() => undefined));
    return assetView(after, await this.usesOf(this.prisma, id));
  }

  // ---- Approval rule (section 4) ----

  private assertUsable(a: ImageAsset, version: number | null, use: 'main' | 'gallery' | 'poster'): void {
    if (a.status !== 'ready') throw conflict('media_not_ready', 'This image cannot be used');
    if (version !== null && a.version !== version) throw versionConflict();
    if (!a.rightsConfirmedAt) throw unprocessable('media_not_approved', 'Confirm the rights to this image before using it');
    const hasAlt = a.altText.trim().length > 0;
    if (use === 'main' && (!hasAlt || a.decorative)) throw unprocessable('media_not_approved', 'The main image needs alt text and cannot be decorative');
    if (use !== 'main' && !hasAlt && !a.decorative) throw unprocessable('media_not_approved', 'Add alt text, or mark the image as decorative');
    if (use === 'main' && (a.width < MAIN_MIN.width || a.height < MAIN_MIN.height)) throw unprocessable('media_too_small', 'The main image must be at least 1200 x 630 pixels', { minWidth: MAIN_MIN.width, minHeight: MAIN_MIN.height });
  }

  async setMainImage(actor: Actor, raceId: string, input: z.infer<typeof setMainImageSchema>) {
    return this.run(async (tx) => {
      const race = await this.lockRace(tx, raceId);
      if (race.version !== input.version) throw versionConflict();
      let imageId: string | null = null;
      // Publishing moves the image's version on; the answer carries the new one so the panel can keep editing (15.2b).
      let imageVersion: number | null = null;
      if (input.imageId !== null) {
        const a = await this.lockOwnedAsset(tx, raceId, input.imageId);
        this.assertUsable(a, input.imageVersion, 'main');
        assertMediaClaims(race.enabledClaims, a);
        imageVersion = (await this.assets.publish(tx, a)).version;
        imageId = a.id;
      }
      if (race.mainImageId === imageId) return { raceId, version: race.version, mainImageId: imageId, imageVersion };
      const updated = await tx.race.update({ where: { id: raceId }, data: { mainImageId: imageId, version: { increment: 1 } } });
      if (race.mainImageId) await this.audit.record(tx, { actor, action: 'catalogue.media.detached', entityType: 'ImageAsset', entityId: race.mainImageId, after: { raceId, use: 'main_image' } });
      if (imageId) await this.audit.record(tx, { actor, action: 'catalogue.media.attached', entityType: 'ImageAsset', entityId: imageId, after: { raceId, use: 'main_image' } });
      return { raceId, version: updated.version, mainImageId: imageId, imageVersion };
    });
  }

  // ---- Gallery ----

  private async nextPosition(tx: Tx, raceId: string): Promise<number> {
    const agg = await tx.raceMediaItem.aggregate({ where: { raceId }, _count: { _all: true }, _max: { position: true } });
    if (agg._count._all >= MAX_GALLERY_ITEMS) throw unprocessable('gallery_full', `A race can have at most ${MAX_GALLERY_ITEMS} gallery items`, { max: MAX_GALLERY_ITEMS });
    return (agg._max.position ?? 0) + 1;
  }

  /** The approved, published poster and its version after publishing (null when none). */
  private async approvedPoster(tx: Tx, raceId: string, posterId: string | null | undefined, enabled: ReadonlySet<string>): Promise<{ id: string; version: number } | null> {
    if (!posterId) return null;
    const p = await this.lockOwnedAsset(tx, raceId, posterId);
    this.assertUsable(p, null, 'poster');
    assertMediaClaims(enabled, p);
    return { id: p.id, version: (await this.assets.publish(tx, p)).version };
  }

  async addGalleryImage(actor: Actor, raceId: string, input: z.infer<typeof addGalleryImageSchema>) {
    return this.run(async (tx) => {
      const race = await this.lockRace(tx, raceId);
      const position = await this.nextPosition(tx, raceId);
      const a = await this.lockOwnedAsset(tx, raceId, input.imageId);
      this.assertUsable(a, input.imageVersion, 'gallery');
      assertMediaClaims(race.enabledClaims, a, { caption: input.caption });
      const imageVersion = (await this.assets.publish(tx, a)).version;
      const item = await tx.raceMediaItem.create({ data: { raceId, position, kind: 'image', imageId: a.id, caption: input.caption ?? {} } });
      await this.audit.record(tx, { actor, action: 'catalogue.media.attached', entityType: 'ImageAsset', entityId: a.id, after: { raceId, use: 'gallery_image', itemId: item.id, position } });
      return { ...view(item), imageVersion };
    });
  }

  parseVideo(url: string) {
    return parseVideoUrl(url);
  }

  async addGalleryVideo(actor: Actor, raceId: string, input: z.infer<typeof addGalleryVideoSchema>) {
    const video = parseVideoUrl(input.url);
    return this.run(async (tx) => {
      const race = await this.lockRace(tx, raceId);
      assertMediaClaims(race.enabledClaims, {}, { videoTitle: input.title, caption: input.caption });
      const position = await this.nextPosition(tx, raceId);
      const poster = await this.approvedPoster(tx, raceId, input.posterImageId, race.enabledClaims);
      const posterImageId = poster?.id ?? null;
      const item = await tx.raceMediaItem.create({
        data: {
          raceId, position, kind: 'video', videoProvider: video.provider, videoId: video.videoId, videoUnlistedCode: video.unlistedCode, videoTitle: input.title,
          hasCaptions: input.hasCaptions, transcriptUrl: input.transcriptUrl ?? null, posterImageId, caption: input.caption ?? {},
        },
      });
      await this.audit.record(tx, { actor, action: 'catalogue.media.attached', entityType: 'RaceMediaItem', entityId: item.id, after: { raceId, use: 'gallery_video', provider: video.provider, videoId: video.videoId, position } });
      return { ...view(item), posterImageVersion: poster?.version ?? null };
    });
  }

  async updateGalleryItem(actor: Actor, raceId: string, itemId: string, input: z.infer<typeof updateGalleryItemSchema>) {
    return this.run(async (tx) => {
      const race = await this.lockRace(tx, raceId);
      const before = await tx.raceMediaItem.findFirst({ where: { id: itemId, raceId } });
      if (!before) throw notFound('gallery_item_not_found', 'Gallery item not found');
      if (before.version !== input.version) throw versionConflict();
      const isVideo = before.kind === 'video';
      if (!isVideo && (input.title !== undefined || input.hasCaptions !== undefined || input.transcriptUrl !== undefined || input.posterImageId !== undefined)) {
        throw unprocessable('gallery_item_not_video', 'Only a video has a title, captions, a transcript or a poster');
      }
      assertMediaClaims(race.enabledClaims, {}, { videoTitle: input.title, caption: input.caption });
      const poster = input.posterImageId === undefined ? undefined : await this.approvedPoster(tx, raceId, input.posterImageId, race.enabledClaims);
      const posterImageId = poster === undefined ? undefined : (poster?.id ?? null);
      const res = await tx.raceMediaItem.updateMany({
        where: { id: itemId, version: input.version },
        data: {
          ...(input.caption !== undefined ? { caption: input.caption } : {}),
          ...(input.title !== undefined ? { videoTitle: input.title } : {}),
          ...(input.hasCaptions !== undefined ? { hasCaptions: input.hasCaptions } : {}),
          ...(input.transcriptUrl !== undefined ? { transcriptUrl: input.transcriptUrl } : {}),
          ...(posterImageId !== undefined ? { posterImageId } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.raceMediaItem.findUniqueOrThrow({ where: { id: itemId } });
      const pick = (i: typeof before) => ({ caption: i.caption, videoTitle: i.videoTitle, hasCaptions: i.hasCaptions, transcriptUrl: i.transcriptUrl, posterImageId: i.posterImageId });
      await this.audit.record(tx, { actor, action: 'catalogue.media.updated', entityType: 'RaceMediaItem', entityId: itemId, fieldClasses: { caption: 'nopii', videoTitle: 'nopii' }, before: view(pick(before)), after: view(pick(after)) });
      return { ...view(after), posterImageVersion: poster?.version ?? null };
    });
  }

  /** Rewrites positions 1..n in the given order (the deferred unique is checked at commit). */
  private async writePositions(tx: Tx, ids: string[]): Promise<void> {
    for (const [i, id] of ids.entries()) await tx.raceMediaItem.update({ where: { id }, data: { position: i + 1, version: { increment: 1 } } });
  }

  async removeGalleryItem(actor: Actor, raceId: string, itemId: string, version: number) {
    await this.run(async (tx) => {
      await this.lockRace(tx, raceId);
      const item = await tx.raceMediaItem.findFirst({ where: { id: itemId, raceId } });
      if (!item) throw notFound('gallery_item_not_found', 'Gallery item not found');
      if (item.version !== version) throw versionConflict();
      await tx.raceMediaItem.delete({ where: { id: itemId } });
      const rest = await tx.raceMediaItem.findMany({ where: { raceId }, orderBy: { position: 'asc' }, select: { id: true, position: true } });
      if (rest.some((r, i) => r.position !== i + 1)) await this.writePositions(tx, rest.map((r) => r.id));
      await this.audit.record(tx, { actor, action: 'catalogue.media.detached', entityType: item.imageId ? 'ImageAsset' : 'RaceMediaItem', entityId: item.imageId ?? item.id, before: { raceId, use: item.kind === 'image' ? 'gallery_image' : 'gallery_video', position: item.position } });
    });
  }

  async reorderGallery(actor: Actor, raceId: string, input: z.infer<typeof reorderGallerySchema>) {
    return this.run(async (tx) => {
      await this.lockRace(tx, raceId);
      const current = await tx.raceMediaItem.findMany({ where: { raceId }, orderBy: { position: 'asc' } });
      const wanted = input.items.map((i) => i.id);
      const same = wanted.length === current.length && new Set(wanted).size === wanted.length && current.every((c) => wanted.includes(c.id));
      if (!same) throw conflict('gallery_set_changed', 'The gallery changed. Reload and try again.');
      for (const w of input.items) if (current.find((c) => c.id === w.id)!.version !== w.version) throw versionConflict();
      await this.writePositions(tx, wanted);
      await this.audit.record(tx, { actor, action: 'catalogue.media.reordered', entityType: 'Race', entityId: raceId, before: { order: current.map((c) => c.id) }, after: { order: wanted } });
      return view(await tx.raceMediaItem.findMany({ where: { raceId }, orderBy: { position: 'asc' } }));
    });
  }

  // ---- Delete and takedown ----

  async deleteImage(actor: Actor, raceId: string, id: string, version: number) {
    await this.run(async (tx) => {
      await this.lockRace(tx, raceId);
      const a = await this.lockOwnedAsset(tx, raceId, id);
      if (a.status === 'retired') throw notFound('media_not_found', 'Image not found');
      const uses = await this.usesOf(tx, id);
      if (uses.length > 0) throw conflict('media_in_use', 'This image is in use. Remove it from the race first.', { uses });
      if (a.version !== version) throw versionConflict();
      await this.assets.retire(tx, a, 'retired');
      await this.audit.record(tx, { actor, action: 'catalogue.media.deleted', entityType: 'ImageAsset', entityId: id, before: { status: a.status }, after: { status: 'retired', raceId } });
    });
  }

  /** Removes every use of an asset (main image, gallery image, poster) under the race lock, then the asset lock. */
  private async detachEverywhere(tx: Tx, assetId: string, actor?: AuditActor): Promise<string[]> {
    const a = await tx.imageAsset.findUnique({ where: { id: assetId } });
    if (!a || a.ownerModule !== MEDIA_OWNER) return [];
    await this.lockRace(tx, a.ownerId, { includeDeleted: true });
    await this.assets.lock(tx, assetId);
    const detached: string[] = [];
    const main = await tx.race.updateMany({ where: { id: a.ownerId, mainImageId: assetId }, data: { mainImageId: null, version: { increment: 1 } } });
    if (main.count > 0) detached.push('main_image');
    await tx.raceMediaItem.updateMany({ where: { posterImageId: assetId }, data: { posterImageId: null, version: { increment: 1 } } }).then((r) => r.count > 0 && detached.push('video_poster'));
    const items = await tx.raceMediaItem.findMany({ where: { imageId: assetId } });
    if (items.length > 0) {
      await tx.raceMediaItem.deleteMany({ where: { imageId: assetId } });
      const rest = await tx.raceMediaItem.findMany({ where: { raceId: a.ownerId }, orderBy: { position: 'asc' }, select: { id: true, position: true } });
      if (rest.some((r, i) => r.position !== i + 1)) await this.writePositions(tx, rest.map((r) => r.id));
      detached.push('gallery_image');
    }
    if (actor) for (const use of detached) await this.audit.record(tx, { actor, action: 'catalogue.media.detached', entityType: 'ImageAsset', entityId: assetId, before: { raceId: a.ownerId, use } });
    return detached;
  }

  /**
   * Copyright or privacy complaint (section 4): in one transaction the image leaves the race and gallery, is retired, and
   * its public files are queued for now; the purge runs at once, so /media stops serving them immediately. The master is
   * kept 30 days as evidence.
   */
  async takedown(actor: AuditActor, raceId: string, id: string, reason: string, now: Date = new Date()) {
    const detached = await this.run(async (tx) => {
      // A complaint can be about an image of a deleted race: the takedown still applies.
      await this.lockRace(tx, raceId, { includeDeleted: true });
      const a = await this.lockOwnedAsset(tx, raceId, id);
      if (a.status === 'retired') throw notFound('media_not_found', 'Image not found');
      const uses = await this.detachEverywhere(tx, id, actor);
      const locked = (await this.assets.lock(tx, id))!;
      await this.assets.retire(tx, locked, 'takedown', now);
      await this.audit.record(tx, { actor, action: 'catalogue.media.taken_down', entityType: 'ImageAsset', entityId: id, reason, before: { status: a.status, uses }, after: { status: 'retired', raceId } });
      return uses;
    });
    await this.assets.runDue(now);
    return { id, detached, filesRemoved: true, note: 'browsers_and_crawlers_may_keep_cached_copies' };
  }

  // ---- Race deletion (section 4) ----

  /** In the race deletion's transaction: the public files of its images are queued for now (the race is hidden). */
  async onRaceDeleted(tx: Tx, raceId: string, now: Date = new Date()): Promise<void> {
    await this.assets.unpublishOwner(tx, MEDIA_OWNER, raceId, now);
  }

  /** After the deletion commits: delete what is due. */
  async purgeNow(now: Date = new Date()): Promise<void> {
    await this.assets.runDue(now);
  }

  /** Images of races deleted more than 90 days ago are detached and retired (maintenance job). */
  async retireMediaOfLongDeletedRaces(now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - DELETED_RACE_MEDIA_RETIRE_DAYS * 86_400_000);
    const races = await this.prisma.race.findMany({ where: { deletedAt: { lt: before } }, select: { id: true } });
    if (races.length === 0) return 0;
    const assets = await this.prisma.imageAsset.findMany({ where: { ownerModule: MEDIA_OWNER, ownerId: { in: races.map((r) => r.id) }, status: { not: 'retired' } }, select: { id: true } });
    for (const { id } of assets) {
      await this.prisma.$transaction(async (tx) => {
        await this.detachEverywhere(tx, id);
        const locked = await this.assets.lock(tx, id);
        if (locked && locked.status !== 'retired') await this.assets.retire(tx, locked, 'retired', now);
      });
    }
    return assets.length;
  }

  /** Takedown from the command line (media:takedown): the same path as the panel, found by image id, audited as system. */
  async takedownById(actor: AuditActor, imageId: string, reason: string, now: Date = new Date()) {
    const a = await this.prisma.imageAsset.findUnique({ where: { id: imageId } });
    if (!a || a.ownerModule !== MEDIA_OWNER) throw notFound('media_not_found', 'Image not found');
    return this.takedown(actor, a.ownerId, imageId, reason, now);
  }

  /** Audit line for a retirement re-applied after a restore (CLI), with its original meaning: a takedown or a deletion. */
  async auditReapplied(tx: Tx, asset: ImageAsset, actor: AuditActor, reason: RetireReason): Promise<void> {
    const takedown = reason === 'takedown';
    await this.audit.record(tx, {
      actor, action: takedown ? 'catalogue.media.taken_down' : 'catalogue.media.deleted', entityType: 'ImageAsset', entityId: asset.id,
      reason: takedown ? 'Takedown re-applied after a restore' : 'Deletion re-applied after a restore', after: { status: 'retired', raceId: asset.ownerId, original: reason },
    });
  }
}
