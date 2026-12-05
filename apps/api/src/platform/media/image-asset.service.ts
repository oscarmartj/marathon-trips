import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { ImageAsset } from '../../generated/prisma/client';
import type { AppConfig } from '../config/config';
import { sha256Hex } from '../crypto/hmac';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { conflict, notFound, unprocessable } from '../http/api-error';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { CROPPED_KINDS, type DerivativePlan, FOCUS_MAX, planDerivatives, type MediaAreaName, type StoredDerivative } from './derivatives';
import { IMAGE_PROCESSOR, type ImageProcessor } from './image-processor';
import { MediaGate } from './media-gate';
import { mediaErrors } from './media-errors';
import { MEDIA_CONTENT_TYPES } from './media-headers';
import { MEDIA_PREFIX, type MediaStore, PRIVATE_MEDIA_STORE, PUBLIC_MEDIA_STORE, derivativeKey, masterKey, uuidv7 } from './media-storage';
import { DECLARED_TYPES, sniffImage } from './sniff';

type Tx = Prisma.TransactionClient;
type PurgeReason = 'replaced' | 'retired' | 'takedown' | 'race_deleted' | 'stale_processing';
export type RetireReason = 'retired' | 'takedown' | 'stale_processing';

const HOUR = 3_600_000;
/** Section 4: unreferenced keys wait longer than page revalidation, so a cached page never points at a missing file. */
export const PURGE_DELAY_MS = 24 * HOUR;
/** Section 4: a takedown keeps the master 30 days as evidence. */
export const TAKEDOWN_MASTER_KEEP_MS = 30 * 24 * HOUR;
/** Section 2.11: an upload still processing after this long crashed. */
export const STALE_PROCESSING_MS = 10 * 60_000;
/** Section 3: the orphan sweep leaves files younger than this alone (an upload may be writing them). */
export const ORPHAN_MIN_AGE_MS = 24 * HOUR;

/** What a module that owns images tells the platform (the catalogue for races). */
export interface MediaOwnerHooks {
  /** Removes every use of the asset, in the caller's transaction, taking the owner's locks before the asset's. */
  detach(tx: Tx, assetId: string): Promise<void>;
  /** Whether the owner's images may be public now (false for a deleted race). */
  publicAllowed(ownerId: string): Promise<boolean>;
  /**
   * Locks the owner row in the caller's transaction (taken before the asset lock: one lock order) and says whether its
   * images may be public now. Used by changes that write files outside the transaction (focal point).
   */
  lockOwner(tx: Tx, ownerId: string): Promise<{ publicAllowed: boolean }>;
  /** Owner upkeep run by the media maintenance job (the catalogue retires the images of races deleted long ago). */
  maintenance?(now: Date): Promise<void>;
}

export interface IngestInput {
  ownerModule: string;
  ownerId: string;
  uploadedById: string;
  contentType: string;
  bytes: Buffer;
}

export interface AssetDetails {
  altText?: string;
  decorative?: boolean;
  credit?: string;
  licence?: 'own' | 'permission' | 'creative_commons' | 'other' | null;
  licenceUrl?: string | null;
  /** true confirms the rights now (who and when are stored); false withdraws the confirmation. */
  rightsConfirmed?: boolean;
}

export function derivativesOf(asset: Pick<ImageAsset, 'derivatives'>): StoredDerivative[] {
  return Array.isArray(asset.derivatives) ? (asset.derivatives as unknown as StoredDerivative[]) : [];
}

const asJson = (d: StoredDerivative[]) => d as unknown as Prisma.InputJsonValue;
const contentTypeOf = (key: string) => MEDIA_CONTENT_TYPES[key.slice(key.lastIndexOf('.') + 1)] ?? 'image/jpeg';

/**
 * Task 15.2a (plan docs/plans/15.2-race-media.md, sections 1 to 4): the upload pipeline and the lifecycle of image files.
 * Every stored and served byte is produced by our encoder from decoded pixels; the upload itself lives only in memory.
 * The owning module decides who may do what and records the audit; this service never touches the owner's tables.
 */
@Injectable()
export class ImageAssetService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Media');
  readonly gate = new MediaGate(1, 30_000);
  private readonly owners = new Map<string, MediaOwnerHooks>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(IMAGE_PROCESSOR) private readonly processor: ImageProcessor,
    @Inject(PRIVATE_MEDIA_STORE) private readonly privateStore: MediaStore,
    @Inject(PUBLIC_MEDIA_STORE) private readonly publicStore: MediaStore,
    @Inject(JobsService) private readonly jobs: JobsService,
  ) {}

  /** Called by PlatformLifecycle after pg-boss has started (workers on). */
  async startWorkers(): Promise<void> {
    await this.jobs.work(QUEUES.mediaMaintenance, async () => void (await this.runMaintenance(new Date())));
    await this.jobs.schedule(QUEUES.mediaMaintenance, '*/15 * * * *');
  }

  onApplicationBootstrap(): void {
    if (!this.processor.status.available) this.logger.warn(`image uploads are off: ${this.processor.status.reason}`);
  }

  registerOwner(module: string, hooks: MediaOwnerHooks): void {
    this.owners.set(module, hooks);
  }

  status() {
    return { uploadsEnabled: this.processor.status.available, reason: this.processor.status.reason, maxBytes: this.config.MEDIA_MAX_BYTES, acceptedTypes: Object.keys(DECLARED_TYPES) };
  }

  store(area: MediaAreaName): MediaStore {
    return area === 'public' ? this.publicStore : this.privateStore;
  }

  /** The asset of this owner, or 404 (another owner's asset looks missing). */
  async getOwned(ownerModule: string, ownerId: string, id: string, db: Tx | PrismaService = this.prisma): Promise<ImageAsset> {
    const a = await db.imageAsset.findFirst({ where: { id, ownerModule, ownerId } });
    if (!a) throw notFound('media_not_found', 'Image not found');
    return a;
  }

  /** Row lock on an asset. Callers lock the owner row first (one lock order, section 4). */
  async lock(tx: Tx, id: string): Promise<ImageAsset | null> {
    await tx.$queryRaw`SELECT 1 FROM image_assets WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.imageAsset.findUnique({ where: { id } });
  }

  // ---- Upload ----

  /** `onReady` runs in the transaction that marks the asset ready (the owner's audit line). */
  async ingest(input: IngestInput, now: Date = new Date(), onReady?: (tx: Tx, asset: ImageAsset) => Promise<void>): Promise<{ asset: ImageAsset; duplicate: boolean }> {
    if (!this.processor.status.available) throw mediaErrors.unavailable();
    const declared = DECLARED_TYPES[input.contentType];
    const sniffed = sniffImage(input.bytes);
    if (sniffed === null) throw mediaErrors.unsupported();
    if (sniffed === 'heic') throw mediaErrors.unsupported('heic');
    if (!declared) throw mediaErrors.unsupported();
    if (sniffed !== declared) throw mediaErrors.mismatch();
    const checksum = sha256Hex(input.bytes);
    const owner = { ownerModule: input.ownerModule, ownerId: input.ownerId };

    // The same file again: the existing asset, nothing written (section 2.11). A crashed upload of it is retired first.
    const existing = await this.prisma.imageAsset.findFirst({ where: { ...owner, checksumSha256: checksum, status: { not: 'retired' } } });
    if (existing) {
      if (existing.status === 'processing' && existing.createdAt.getTime() < now.getTime() - STALE_PROCESSING_MS) await this.retireStaleOne(existing.id, now);
      else return { asset: existing, duplicate: true };
    }

    const id = uuidv7(now.getTime());
    const rendered = await this.gate.run(async () => {
      const master = await this.processor.master(input.bytes, sniffed);
      const files: Array<{ plan: DerivativePlan; data: Buffer }> = [];
      for (const plan of planDerivatives(master.width, master.height, FOCUS_MAX / 2, FOCUS_MAX / 2)) files.push({ plan, data: await this.processor.render(master.data, plan) });
      return { master, files };
    });
    const mKey = masterKey(id, rendered.master.width);
    const derivatives: StoredDerivative[] = rendered.files.map((f) => ({ kind: f.plan.kind, width: f.plan.width, height: f.plan.height, key: derivativeKey(id, f.plan.kind, f.plan.width, f.plan.format), area: 'private' }));

    // Claim the checksum before writing: a concurrent upload of the same file gets the winner's asset.
    try {
      await this.prisma.imageAsset.create({
        data: { id, status: 'processing', masterKey: mKey, width: rendered.master.width, height: rendered.master.height, checksumSha256: checksum, derivatives: asJson(derivatives), uploadedById: input.uploadedById, ...owner },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.prisma.imageAsset.findFirst({ where: { ...owner, checksumSha256: checksum, status: { not: 'retired' } } });
        if (winner) return { asset: winner, duplicate: true };
      }
      throw err;
    }

    const written: string[] = [];
    try {
      await this.privateStore.put(mKey, rendered.master.data, { contentType: 'image/jpeg' });
      written.push(mKey);
      for (const [i, d] of derivatives.entries()) {
        await this.privateStore.put(d.key, rendered.files[i]!.data, { contentType: contentTypeOf(d.key) });
        written.push(d.key);
      }
      const asset = await this.prisma.$transaction(async (tx) => {
        const ready = await tx.imageAsset.update({ where: { id }, data: { status: 'ready' } });
        await onReady?.(tx, ready);
        return ready;
      });
      return { asset, duplicate: false };
    } catch (err) {
      // No half state: the files go, and the row that never became usable is retired.
      for (const k of written) await this.privateStore.delete(k).catch(() => undefined);
      await this.prisma.imageAsset.update({ where: { id }, data: { status: 'retired', retiredAt: now, version: { increment: 1 } } }).catch(() => undefined);
      if (err instanceof AppError) throw err;
      throw mediaErrors.storeFailed();
    }
  }

  // ---- Details, approval and publication ----

  /** Validates the licence rules of section 8 on the details as they would be after the change. */
  static checkDetails(after: { credit: string; licence: string | null; licenceUrl: string | null; rightsConfirmed: boolean }): void {
    if (after.licence === 'creative_commons' && (!after.credit.trim() || !after.licenceUrl)) throw unprocessable('media_licence_incomplete', 'A Creative Commons image needs a credit and a link to its licence');
    if ((after.licence === 'permission' || after.licence === 'other') && !after.credit.trim()) throw unprocessable('media_credit_required', 'Say who owns this image (credit)');
    if (after.rightsConfirmed && !after.licence) throw unprocessable('media_licence_required', 'Choose a licence before confirming the rights');
  }

  /** Changes the editable details of an asset the caller has locked, checking its version. */
  async updateDetails(tx: Tx, asset: ImageAsset, version: number, details: AssetDetails, actorId: string, now: Date = new Date()): Promise<ImageAsset> {
    if (asset.status !== 'ready') throw conflict('media_not_ready', 'This image cannot be changed');
    if (asset.version !== version) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
    const credit = details.credit ?? asset.credit;
    const licence = details.licence === undefined ? asset.licence : details.licence;
    const licenceUrl = details.licenceUrl === undefined ? asset.licenceUrl : details.licenceUrl;
    const rightsConfirmed = details.rightsConfirmed ?? asset.rightsConfirmedAt !== null;
    ImageAssetService.checkDetails({ credit, licence, licenceUrl, rightsConfirmed });
    const rights = details.rightsConfirmed === undefined ? {} : details.rightsConfirmed
      ? (asset.rightsConfirmedAt ? {} : { rightsConfirmedAt: now, rightsConfirmedById: actorId })
      : { rightsConfirmedAt: null, rightsConfirmedById: null };
    return tx.imageAsset.update({
      where: { id: asset.id },
      data: {
        ...(details.altText !== undefined ? { altText: details.altText } : {}),
        ...(details.decorative !== undefined ? { decorative: details.decorative } : {}),
        credit, licence, licenceUrl, ...rights, version: { increment: 1 },
      },
    });
  }

  /**
   * Copies the derivatives of an asset to the public area (an approved image becomes a race image). Files first, then
   * the row in the caller's transaction; a copy left by a transaction that then fails is never referenced as public and
   * the orphan sweep removes it.
   */
  async publish(tx: Tx, asset: ImageAsset): Promise<ImageAsset> {
    const derivatives = derivativesOf(asset);
    const pending = derivatives.filter((d) => d.area === 'private');
    if (pending.length === 0) return asset;
    const copied: string[] = [];
    try {
      for (const d of pending) {
        await this.publicStore.put(d.key, await this.privateStore.get(d.key), { contentType: contentTypeOf(d.key) });
        copied.push(d.key);
      }
    } catch {
      for (const k of copied) await this.publicStore.delete(k).catch(() => undefined);
      throw mediaErrors.storeFailed();
    }
    // The version moves on: a change prepared on the private copy (a focal point being rendered) must not commit over it.
    return tx.imageAsset.update({ where: { id: asset.id }, data: { derivatives: asJson(derivatives.map((d) => ({ ...d, area: 'public' as const }))), version: { increment: 1 } } });
  }

  /**
   * New focal point: the cropped derivatives are made again under new keys; the old keys are queued for 24 h later in
   * the same transaction. On any failure the new files are deleted and the row is unchanged (section 3). Whether the new
   * files are public is decided inside the transaction, from the locked owner and asset rows: an image published or a race
   * deleted while the crops were rendering is honoured. `onCommit` runs in that transaction (the owner's audit line).
   */
  async setFocus(
    owner: { ownerModule: string; ownerId: string }, id: string, input: { focusXBp: number; focusYBp: number; version: number },
    now: Date = new Date(), onCommit?: (tx: Tx, before: ImageAsset, after: ImageAsset) => Promise<void>,
  ): Promise<ImageAsset> {
    if (!this.processor.status.available) throw mediaErrors.unavailable();
    const hooks = this.owners.get(owner.ownerModule);
    if (!hooks) throw notFound('media_not_found', 'Image not found');
    const asset = await this.getOwned(owner.ownerModule, owner.ownerId, id);
    if (asset.status !== 'ready') throw conflict('media_not_ready', 'This image cannot be changed');
    if (asset.version !== input.version) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
    const master = await this.privateStore.get(asset.masterKey);
    const plans = planDerivatives(asset.width, asset.height, input.focusXBp, input.focusYBp).filter((p) => CROPPED_KINDS.includes(p.kind));
    const files = await this.gate.run(async () => {
      const out: Array<{ plan: DerivativePlan; data: Buffer }> = [];
      for (const plan of plans) out.push({ plan, data: await this.processor.render(master, plan) });
      return out;
    });
    const keyed = files.map((f) => ({ ...f, key: derivativeKey(asset.id, f.plan.kind, f.plan.width, f.plan.format) }));
    const written: Array<[MediaAreaName, string]> = [];
    let raceGone = false;
    try {
      for (const f of keyed) {
        await this.privateStore.put(f.key, f.data, { contentType: contentTypeOf(f.key) });
        written.push(['private', f.key]);
      }
      const result = await this.prisma.$transaction(async (tx) => {
        const { publicAllowed } = await hooks.lockOwner(tx, owner.ownerId);
        const locked = await this.lock(tx, asset.id);
        if (!locked || locked.status !== 'ready') throw conflict('media_not_ready', 'This image cannot be changed');
        if (locked.version !== input.version) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
        const current = derivativesOf(locked);
        // Decided now, under the locks: the crops follow the rest of the image.
        const isPublic = current.some((d) => d.area === 'public');
        if (isPublic) {
          for (const f of keyed) {
            await this.publicStore.put(f.key, f.data, { contentType: contentTypeOf(f.key) });
            written.push(['public', f.key]);
          }
        }
        const fresh: StoredDerivative[] = keyed.map((f) => ({ kind: f.plan.kind, width: f.plan.width, height: f.plan.height, key: f.key, area: isPublic ? 'public' : 'private' }));
        const replaced = current.filter((d) => CROPPED_KINDS.includes(d.kind));
        await this.queue(tx, asset.id, keysOf(replaced, false), 'replaced', new Date(now.getTime() + PURGE_DELAY_MS));
        if (isPublic && !publicAllowed) {
          // The race was deleted meanwhile: its public files go now, like the rest of its images.
          await this.queue(tx, asset.id, fresh.map((d): [MediaAreaName, string] => ['public', d.key]), 'race_deleted', now);
          raceGone = true;
        }
        const after = await tx.imageAsset.update({
          where: { id: asset.id },
          data: { focusXBp: input.focusXBp, focusYBp: input.focusYBp, derivatives: asJson([...current.filter((d) => !CROPPED_KINDS.includes(d.kind)), ...fresh]), version: { increment: 1 } },
        });
        await onCommit?.(tx, locked, after);
        return after;
      });
      if (raceGone) await this.runDue(now);
      return result;
    } catch (err) {
      for (const [area, k] of written) await this.store(area).delete(k).catch(() => undefined);
      if (err instanceof AppError) throw err;
      throw mediaErrors.storeFailed();
    }
  }

  // ---- Retire, takedown, purge ----

  /**
   * Retires an asset the caller has locked and detached (the database refuses to retire an image in use). Its keys are
   * queued: 24 h later normally; for a takedown, the public and staging files now and the master after 30 days.
   */
  async retire(tx: Tx, asset: ImageAsset, reason: RetireReason, now: Date = new Date()): Promise<ImageAsset> {
    const later = new Date(now.getTime() + PURGE_DELAY_MS);
    const takedown = reason === 'takedown';
    const derivatives = derivativesOf(asset);
    await this.queue(tx, asset.id, keysOf(derivatives, false), reason, takedown || reason === 'stale_processing' ? now : later);
    await this.queue(tx, asset.id, [['private', asset.masterKey]], reason, takedown ? new Date(now.getTime() + TAKEDOWN_MASTER_KEEP_MS) : reason === 'stale_processing' ? now : later);
    return tx.imageAsset.update({ where: { id: asset.id }, data: { status: 'retired', retiredAt: now, version: { increment: 1 } } });
  }

  /** Queues the public files of an owner's live assets for deletion now (a race was deleted). Keys stay in the rows. */
  async unpublishOwner(tx: Tx, ownerModule: string, ownerId: string, now: Date = new Date()): Promise<number> {
    const assets = await tx.imageAsset.findMany({ where: { ownerModule, ownerId, status: { not: 'retired' } } });
    let n = 0;
    for (const a of assets) {
      const keys = derivativesOf(a).filter((d) => d.area === 'public').map((d): [MediaAreaName, string] => ['public', d.key]);
      n += keys.length;
      await this.queue(tx, a.id, keys, 'race_deleted', now);
    }
    return n;
  }

  async queue(tx: Tx, assetId: string | null, keys: Array<[MediaAreaName, string]>, reason: PurgeReason, dueAt: Date): Promise<void> {
    if (keys.length === 0) return;
    await tx.mediaPurgeEntry.createMany({ data: keys.map(([area, key]) => ({ key, area, reason, dueAt, assetId })) });
  }

  /** Whether a key is part of an asset that is not retired (it must never be deleted then). */
  private async referenced(key: string, area: MediaAreaName): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ hit: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM image_assets a
        WHERE a.status <> 'retired' AND (
          (${area} = 'private' AND a."masterKey" = ${key})
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.derivatives) d WHERE d->>'key' = ${key} AND (${area} = 'private' OR d->>'area' = 'public'))
        )
      ) AS hit`;
    return rows[0]?.hit === true;
  }

  /** Deletes every key whose purge is due (idempotent: a missing file counts as done). Returns how many were deleted. */
  async runDue(now: Date = new Date()): Promise<number> {
    let deleted = 0;
    for (;;) {
      const due = await this.prisma.mediaPurgeEntry.findMany({ where: { doneAt: null, dueAt: { lte: now } }, orderBy: { dueAt: 'asc' }, take: 200 });
      if (due.length === 0) return deleted;
      for (const e of due) {
        // A key still part of a live image is never deleted, except the public files of a deleted race.
        if (e.reason === 'race_deleted' || !(await this.referenced(e.key, e.area))) {
          await this.store(e.area).delete(e.key);
          deleted++;
        }
        await this.prisma.mediaPurgeEntry.update({ where: { id: e.id }, data: { doneAt: now } });
      }
    }
  }

  private async retireStaleOne(id: string, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a && a.status === 'processing' && a.createdAt.getTime() < now.getTime() - STALE_PROCESSING_MS) await this.retire(tx, a, 'stale_processing', now);
    });
  }

  /** Uploads that never finished (a crash between claim and ready): retired, their keys queued now. */
  async retireStale(now: Date = new Date()): Promise<number> {
    const stale = await this.prisma.imageAsset.findMany({ where: { status: 'processing', createdAt: { lt: new Date(now.getTime() - STALE_PROCESSING_MS) } }, select: { id: true } });
    for (const s of stale) await this.retireStaleOne(s.id, now);
    return stale.length;
  }

  /**
   * Deletes files under media/ older than 24 h that no asset refers to (in that area) and no pending purge holds: what a
   * crash between a file write and the commit left behind. Never a referenced or queued key.
   */
  async sweepOrphans(now: Date = new Date()): Promise<number> {
    const assets = await this.prisma.imageAsset.findMany({ select: { masterKey: true, derivatives: true } });
    const known: Record<MediaAreaName, Set<string>> = { private: new Set(), public: new Set() };
    for (const a of assets) {
      known.private.add(a.masterKey);
      for (const d of derivativesOf(a)) {
        known.private.add(d.key);
        if (d.area === 'public') known.public.add(d.key);
      }
    }
    const queued = new Set((await this.prisma.mediaPurgeEntry.findMany({ where: { doneAt: null }, select: { key: true, area: true } })).map((q) => `${q.area}:${q.key}`));
    let deleted = 0;
    for (const area of ['private', 'public'] as const) {
      for (const f of await this.store(area).list(MEDIA_PREFIX)) {
        if (f.modifiedAt.getTime() > now.getTime() - ORPHAN_MIN_AGE_MS) continue;
        if (known[area].has(f.key) || queued.has(`${area}:${f.key}`)) continue;
        await this.store(area).delete(f.key);
        deleted++;
      }
    }
    return deleted;
  }

  async runMaintenance(now: Date = new Date()): Promise<{ stale: number; purged: number; orphans: number }> {
    const stale = await this.retireStale(now);
    for (const hooks of this.owners.values()) await hooks.maintenance?.(now);
    const purged = await this.runDue(now);
    const orphans = await this.sweepOrphans(now);
    return { stale, purged, orphans };
  }

  // ---- Rebuild and restore (section 1) ----

  /**
   * Writes every file of every live asset again from its master, under the same keys (the public area is derived data).
   * Retired assets are skipped. A missing master is reported and the rest continue.
   */
  async rebuild(filter: { ownerModule?: string; ownerId?: string } = {}, now: Date = new Date()): Promise<{ rebuilt: number; missing: string[] }> {
    const assets = await this.prisma.imageAsset.findMany({ where: { status: 'ready', ...filter }, orderBy: { id: 'asc' } });
    const missing: string[] = [];
    let rebuilt = 0;
    for (const a of assets) {
      let master: Buffer;
      try {
        master = await this.privateStore.get(a.masterKey);
      } catch (err) {
        if (err instanceof AppError && err.code === 'file_not_found') {
          missing.push(a.id);
          continue;
        }
        throw err;
      }
      const allowPublic = (await this.owners.get(a.ownerModule)?.publicAllowed(a.ownerId)) ?? false;
      const plans = planDerivatives(a.width, a.height, a.focusXBp, a.focusYBp);
      for (const d of derivativesOf(a)) {
        const plan = plans.find((p) => p.kind === d.kind && p.width === d.width);
        if (!plan) continue;
        const data = await this.gate.run(() => this.processor.render(master, plan));
        await this.privateStore.put(d.key, data, { contentType: contentTypeOf(d.key) });
        if (d.area === 'public' && allowPublic) await this.publicStore.put(d.key, data, { contentType: contentTypeOf(d.key) });
      }
      if (allowPublic) {
        // Files written again for a race that is visible again: a pending purge from its deletion must not remove them.
        await this.prisma.mediaPurgeEntry.updateMany({ where: { assetId: a.id, reason: 'race_deleted', doneAt: null }, data: { doneAt: now } });
      }
      rebuilt++;
    }
    return { rebuilt, missing };
  }

  /** Ids and checksums of retired assets, kept with the server files so a restore cannot bring taken-down images back. */
  async retirementsList(): Promise<Array<{ id: string; checksumSha256: string; retiredAt: string | null; reason: RetireReason }>> {
    const rows = await this.prisma.imageAsset.findMany({ where: { status: 'retired' }, select: { id: true, checksumSha256: true, retiredAt: true }, orderBy: { id: 'asc' } });
    const reasons = await this.prisma.mediaPurgeEntry.findMany({ where: { assetId: { in: rows.map((r) => r.id) }, reason: { in: ['takedown', 'retired', 'stale_processing'] } }, select: { assetId: true, reason: true } });
    // A takedown wins: it is the reason the image must never come back.
    const reasonOf = (id: string): RetireReason => {
      const mine = reasons.filter((r) => r.assetId === id).map((r) => r.reason);
      return mine.includes('takedown') ? 'takedown' : mine.includes('stale_processing') && !mine.includes('retired') ? 'stale_processing' : 'retired';
    };
    return rows.map((r) => ({ id: r.id, checksumSha256: r.checksumSha256, retiredAt: r.retiredAt?.toISOString() ?? null, reason: reasonOf(r.id) }));
  }

  /**
   * After a restore: retires again every listed asset that the restored database has live (detached from its owner first),
   * and deletes its public files at once. Returns what happened to each id.
   */
  async retirementsReapply(list: Array<{ id: string; checksumSha256: string; reason?: RetireReason }>, onRetired: (tx: Tx, asset: ImageAsset, reason: RetireReason) => Promise<void>, now: Date = new Date()): Promise<Array<{ id: string; result: 'retired_again' | 'already_retired' | 'not_found' | 'checksum_differs' }>> {
    const out: Array<{ id: string; result: 'retired_again' | 'already_retired' | 'not_found' | 'checksum_differs' }> = [];
    for (const item of list) {
      const a = await this.prisma.imageAsset.findUnique({ where: { id: item.id } });
      if (!a) { out.push({ id: item.id, result: 'not_found' }); continue; }
      if (a.checksumSha256 !== item.checksumSha256) { out.push({ id: item.id, result: 'checksum_differs' }); continue; }
      if (a.status === 'retired') { out.push({ id: item.id, result: 'already_retired' }); continue; }
      const hooks = this.owners.get(a.ownerModule);
      await this.prisma.$transaction(async (tx) => {
        await hooks?.detach(tx, a.id);
        const locked = await this.lock(tx, a.id);
        if (locked && locked.status !== 'retired') {
          // The original reason is kept: a takedown is retired as one (public files now), a deletion as a deletion.
          const reason: RetireReason = item.reason === 'takedown' || item.reason === 'stale_processing' ? item.reason : 'retired';
          const retired = await this.retire(tx, locked, reason, now);
          await onRetired(tx, retired, reason);
        }
      });
      out.push({ id: item.id, result: 'retired_again' });
    }
    await this.runDue(now);
    return out;
  }

  /** The bytes of a derivative for the panel preview (private area, any status but retired). */
  async previewBytes(asset: ImageAsset, kind: string): Promise<{ data: Buffer; contentType: string }> {
    if (asset.status === 'retired') throw notFound('media_not_found', 'Image not found');
    const candidates = derivativesOf(asset).filter((d) => d.kind === kind).sort((x, y) => y.width - x.width);
    const pick = candidates.find((d) => d.width <= 1600) ?? candidates[candidates.length - 1];
    if (!pick) throw notFound('media_not_found', 'Image not found');
    try {
      return { data: await this.privateStore.get(pick.key), contentType: contentTypeOf(pick.key) };
    } catch (err) {
      if (err instanceof AppError && err.code === 'file_not_found') throw notFound('media_not_found', 'Image not found');
      throw err;
    }
  }
}

/** [area, key] pairs of derivatives: the private copy always, the public copy when published. */
function keysOf(derivatives: StoredDerivative[], publicOnly: boolean): Array<[MediaAreaName, string]> {
  const out: Array<[MediaAreaName, string]> = [];
  for (const d of derivatives) {
    if (!publicOnly) out.push(['private', d.key]);
    if (d.area === 'public') out.push(['public', d.key]);
  }
  return out;
}
