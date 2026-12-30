import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { ContentAllowed, ContentKind, contentListQuerySchema, contentStatusSchema, legalReviewSchema, PendingChangeRead, pendingChangeSchema, publishPendingChangeSchema } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { canonicalJson, sha256Hex } from '../../platform/crypto/hmac';
import { PrismaService } from '../../platform/database/prisma.service';
import { conflict, notFound } from '../../platform/http/api-error';
import { type Delegate, KINDS, type KindSpec, mediaExists } from './kinds';
import { assertContentClaims } from './claims';
import { CONTENT_PERMISSIONS as P } from './manifest';
import { type Tx, assertVersion, defined, differences, orConflict, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };
type Row = Record<string, unknown> & { id: string; version: number };
type Auth = AuthContext | undefined;

interface Pending { id: string; version: number; changes: Record<string, unknown>; base: Record<string, unknown>; updatedAt: Date | string }

/** Whether a published row already says nothing: one from before it had to. It can be corrected without filling it in. */
const isEmpty = (spec: KindSpec, row: Row): boolean => {
  try {
    spec.publishGuard?.(row);
    return false;
  } catch {
    return true;
  }
};

/** What was published changed, in a field this would change, after the change was written. */
const isOutdated = (row: Row, p: Pick<Pending, 'base'>): boolean => Object.keys(differences(row, p.base)).length > 0;

/** What visitors see of an image. Its name in the library and its credit are for staff. */
const SHOWN_OF_AN_IMAGE = { src: true, altText: true, decorative: true, width: true, height: true } as const;
type Image = Record<keyof typeof SHOWN_OF_AN_IMAGE, unknown>;

/** Names exactly what someone read: this change and no other, its words, and its image as it is shown. */
const digestOf = (p: Pending, image: Image | null): string => sha256Hex(canonicalJson(view({ id: p.id, changes: p.changes, image })));

/**
 * Staff-side content: pages, race guides, FAQs, banners, menu items and the image library. One service for all of them,
 * driven by the table in kinds.ts, because they all behave the same way: optimistic version, audit entry in the same
 * transaction, draft and published states. Edits to published content go live on the next page revalidation (about a minute).
 *
 * Whatever visitors already see changes only with content.content.publish, and a legal page also with step-up (task 22.3):
 * every write asks `visible` which published rows it touches and `authoriseVisible` for the permission. Someone who may
 * only write drafts saves a pending change instead, which leaves the published row alone until it is published.
 */
@Injectable()
export class ContentService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  private delegate(tx: Tx | PrismaService, spec: KindSpec): Delegate {
    return (tx as unknown as Record<string, Delegate>)[spec.model]!;
  }

  /** The pages and guides that use an image, drafts included. */
  private async using(tx: Tx, imageId: string): Promise<{ pages: Row[]; guides: Row[] }> {
    const where = { heroMediaId: imageId };
    return { pages: await tx.contentPage.findMany({ where }), guides: await tx.contentGuide.findMany({ where }) };
  }

  /** The published rows a change to this one would alter: itself, or the pages and guides that show the image. */
  private async visible(tx: Tx, spec: KindSpec, row: Row): Promise<Row[]> {
    if (spec.hasStatus) return row.status === 'published' ? [row] : [];
    const { pages, guides } = await this.using(tx, row.id);
    return [...pages, ...guides].filter((r) => r.status === 'published');
  }

  /** The publishing permission when visitors see any of these rows, with step-up when one is a legal page. */
  private async authoriseVisible(tx: Tx, actor: Actor, auth: Auth, rows: readonly Row[]): Promise<Actor> {
    if (rows.length === 0) return actor;
    if (rows.some((r) => r.kind === 'legal')) return (await this.access.authoriseWithStepUp(tx, auth, P.contentPublish, actor)).actor;
    return (await this.access.authorise(tx, auth, P.contentPublish, actor)).actor;
  }

  /** Reads the row to change. An image is locked first, so that no page starts showing it until this change is over. */
  private async rowToChange(tx: Tx, spec: KindSpec, id: string): Promise<Row> {
    if (spec.model === 'mediaAsset') await tx.$queryRaw`SELECT id FROM content_media WHERE id = ${id}::uuid FOR UPDATE`;
    const row = (await this.delegate(tx, spec).findFirst({ where: { id } })) as Row | null;
    if (!row) throw notFound('content_not_found', 'Not found');
    return row;
  }

  /**
   * Whether a row may have these changes, just before they are written or kept to be published. Claim words (task 22.5):
   * only what changes is checked, but the whole row as it will read with `whole`, when a waiting change is published.
   */
  private async assertAcceptable(tx: Tx, spec: KindSpec, before: Row, changes: Record<string, unknown>, whole = false): Promise<void> {
    if (spec.prepareUpdate) await spec.prepareUpdate(tx, before, changes);
    const merged = { ...before, ...changes };
    if (before.status === 'published' && !isEmpty(spec, before)) spec.publishGuard?.(merged);
    if (whole) await assertContentClaims(tx, spec, merged);
    else await assertContentClaims(tx, spec, changes, before);
  }

  /** Writes changes to a row once they are checked. A legal page whose words change goes back to pending review in the same write. */
  private async write(tx: Tx, actor: Actor, spec: KindSpec, before: Row, changes: Record<string, unknown>, action: string, reason?: string, whole = false): Promise<Row> {
    await this.assertAcceptable(tx, spec, before, changes, whole);
    const review = before.kind === 'legal' && Object.keys(differences(before, changes)).length > 0 ? { legalReviewPending: true } : {};
    const d = this.delegate(tx, spec);
    const res = await d.updateMany({ where: { id: before.id, version: before.version }, data: { ...changes, ...review, version: { increment: 1 } } });
    if (res.count !== 1) throw versionConflict();
    const after = (await d.findFirst({ where: { id: before.id } })) as Row;
    await this.audit.record(tx, { actor, action: `content.${spec.noun}.${action}`, entityType: spec.entityType, entityId: before.id, reason, before: view(before), after: view(after) });
    await this.syncReviewTask(tx, after);
    return after;
  }

  /** One open task while visitors read a legal page nobody has reviewed as it is; none otherwise. */
  private async syncReviewTask(tx: Tx, page: Row): Promise<void> {
    if (page.kind !== 'legal') return;
    if (page.status !== 'published' || !page.legalReviewPending) {
      await this.tasks.closeSystemIn(tx, `content:legal_review:${page.id}`);
      return;
    }
    await this.tasks.createSystemIn(tx, {
      title: `Review the legal page ${String(page.slug)} (${String(page.locale)})`,
      description: 'What visitors read on this page has not had a legal review. Once it has, mark the page as reviewed in Content, Pages.',
      entityType: 'ContentPage', entityId: page.id, sourceRef: `content:legal_review:${page.id}`,
    });
  }

  /** The row as the panel gets it: what the person asking may do with it, and the change waiting on it, if any. */
  async forStaff(auth: AuthContext, kind: ContentKind, rows: readonly Row[]) {
    const spec = KINDS[kind];
    const { keys } = await this.access.effectiveFor(this.prisma, auth);
    const manage = keys.has(P.contentManage);
    const publish = keys.has(P.contentPublish);
    const shown = new Set<unknown>();
    if (!spec.hasStatus) {
      const where = { status: 'published' as const, heroMediaId: { in: rows.map((r) => r.id) } };
      for (const r of [...(await this.prisma.contentPage.findMany({ where, select: { heroMediaId: true } })), ...(await this.prisma.contentGuide.findMany({ where, select: { heroMediaId: true } }))]) shown.add(r.heroMediaId);
    }
    const pendingImage = (r: Row) => (r.pendingChange as Pending | null | undefined)?.changes.heroMediaId as string | null | undefined;
    const imageIds = rows.map(pendingImage).filter((id): id is string => typeof id === 'string');
    const images = new Map(imageIds.length === 0 ? [] : (await this.prisma.mediaAsset.findMany({ where: { id: { in: imageIds } }, select: { id: true, ...SHOWN_OF_AN_IMAGE } })).map(({ id, ...image }) => [id, image]));
    const items = rows.map((row) => {
      const live = spec.hasStatus ? row.status === 'published' : shown.has(row.id);
      const allowed: ContentAllowed = {
        edit: manage && (!live || publish), proposeChange: manage && spec.hasStatus && live, publish: publish && spec.hasStatus,
        remove: manage && (!live || publish), legalReview: keys.has(P.legalReview) && row.kind === 'legal',
      };
      if (!spec.pendingOwner) return { ...row, allowed };
      const p = row.pendingChange as Pending | null;
      const image = images.get(pendingImage(row) ?? '') ?? null;
      return { ...row, allowed, pendingChange: p && { id: p.id, digest: digestOf(p, image), changes: p.changes, base: p.base, image, updatedAt: p.updatedAt, outdated: isOutdated(row, p) } };
    });
    return { items, allowed: { create: manage } };
  }

  async list(kind: ContentKind, q: z.infer<typeof contentListQuerySchema>) {
    const spec = KINDS[kind];
    const where: Record<string, unknown> = {};
    for (const f of spec.filters) if (q[f] !== undefined) where[f] = q[f];
    const d = this.delegate(this.prisma, spec);
    const [total, rows] = await Promise.all([
      d.count({ where }),
      d.findMany({ where, include: spec.include, orderBy: spec.orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return view({ items: rows, page: q.page, pageSize: q.pageSize, total });
  }

  async get(kind: ContentKind, id: string) {
    const spec = KINDS[kind];
    const row = await this.delegate(this.prisma, spec).findFirst({ where: { id }, include: spec.include });
    if (!row) throw notFound('content_not_found', 'Not found');
    return view(row);
  }

  async create(actor: Actor, kind: ContentKind, input: Record<string, unknown>) {
    const spec = KINDS[kind];
    const { reason, ...rest } = input;
    const row = await orConflict(spec.uniqueConflict?.code ?? 'content_conflict', spec.uniqueConflict?.message ?? 'This already exists', () =>
      this.prisma.$transaction(async (tx) => {
        const data = spec.prepareCreate ? await spec.prepareCreate(tx, rest) : rest;
        await assertContentClaims(tx, spec, data);
        const created = (await this.delegate(tx, spec).create({ data })) as Row;
        await this.audit.record(tx, { actor, action: `content.${spec.noun}.created`, entityType: spec.entityType, entityId: created.id, reason: reason as string | undefined, after: view(created) });
        return created;
      }),
    );
    return this.get(kind, row.id);
  }

  async update(actor: Actor, auth: Auth, kind: ContentKind, id: string, input: Record<string, unknown>) {
    const spec = KINDS[kind];
    const { version, reason, ...rest } = input as { version: number; reason?: string } & Record<string, unknown>;
    const changes = defined(rest);
    await orConflict(spec.uniqueConflict?.code ?? 'content_conflict', spec.uniqueConflict?.message ?? 'This already exists', () =>
      this.prisma.$transaction(async (tx) => {
        const before = await this.rowToChange(tx, spec, id);
        const visible = await this.visible(tx, spec, before);
        const by = await this.authoriseVisible(tx, actor, auth, visible);
        assertVersion(before, version, 'Not found');
        await this.write(tx, by, spec, before, changes, 'updated', reason);
        if (spec.model === 'mediaAsset' && Object.keys(differences(before, changes)).some((f) => f in SHOWN_OF_AN_IMAGE)) await this.imageChanged(tx, by, id);
      }),
    );
    return this.get(kind, id);
  }

  /**
   * Whatever uses the image is no longer what anyone read, published or not: its version moves on, so publishing what was
   * read before is a conflict, and a legal page goes back to pending review as it does when its words change.
   */
  private async imageChanged(tx: Tx, actor: Actor, imageId: string): Promise<void> {
    const { pages, guides } = await this.using(tx, imageId);
    for (const g of guides) if ((await tx.contentGuide.updateMany({ where: { id: g.id, version: g.version }, data: { version: { increment: 1 } } })).count !== 1) throw versionConflict();
    for (const page of pages) {
      const legal = page.kind === 'legal';
      const res = await tx.contentPage.updateMany({ where: { id: page.id, version: page.version }, data: { ...(legal ? { legalReviewPending: true } : {}), version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      if (!legal) continue;
      const after = await tx.contentPage.findUniqueOrThrow({ where: { id: page.id } });
      await this.audit.record(tx, { actor, action: 'content.page.legal_review_requested', entityType: 'ContentPage', entityId: page.id, before: view(page), after: view(after), context: { cause: 'image_changed' } });
      await this.syncReviewTask(tx, after);
    }
  }

  // ---- A change to something published, waiting to be published ----

  /** Saves the change, or replaces the one waiting. Only what differs from the published row is kept. */
  async saveChange(actor: Actor, kind: ContentKind, id: string, input: z.infer<typeof pendingChangeSchema>) {
    const spec = KINDS[kind];
    const owner = spec.pendingOwner;
    if (!owner) throw notFound('content_not_found', 'Not found');
    const { version: _v, reason: _r, ...rest } = spec.update.parse({ ...input.changes, version: input.version }) as Record<string, unknown>;
    // Two people saving the first change at once: the second is told to reload, like any other conflict.
    await orConflict('version_conflict', 'Someone else changed this. Reload and try again.', () =>
      this.prisma.$transaction(async (tx) => {
        const row = await this.rowToChange(tx, spec, id);
        if (row.status !== 'published') throw conflict('content_not_published', 'This is not published. Edit the draft itself.');
        assertVersion(row, input.version, 'Not found');
        const changes = differences(row, defined(rest));
        if (Object.keys(changes).length === 0) throw conflict('content_unchanged', 'This is the same as what is published');
        await this.assertAcceptable(tx, spec, row, changes);
        const base = Object.fromEntries(Object.keys(changes).map((f) => [f, view(row)[f] ?? null]));
        const data = { changes: changes as Prisma.InputJsonObject, base: base as Prisma.InputJsonObject };
        if (input.replaces === null) await tx.contentPendingChange.create({ data: { ...data, [owner]: id } });
        else {
          const p = await this.waiting(tx, spec, id, input.replaces);
          const res = await tx.contentPendingChange.updateMany({ where: { id: p.id, version: p.version }, data: { ...data, version: { increment: 1 } } });
          if (res.count !== 1) throw versionConflict();
        }
        await this.audit.record(tx, { actor, action: `content.${spec.noun}.change_saved`, entityType: spec.entityType, entityId: id, reason: input.reason, before: base, after: changes });
      }),
    );
    return this.get(kind, id);
  }

  /** The change waiting on a row, if it still is what the person read. Its image stays as it is until the transaction ends. */
  private async waiting(tx: Tx, spec: KindSpec, id: string, read: PendingChangeRead): Promise<Pending> {
    const found = spec.pendingOwner ? await tx.contentPendingChange.findFirst({ where: { [spec.pendingOwner]: id } }) : null;
    if (!found) throw notFound('pending_change_not_found', 'There is no change waiting to be published');
    const p = found as unknown as Pending;
    const imageId = p.changes.heroMediaId as string | null | undefined;
    await mediaExists(tx, imageId);
    const image = imageId ? await tx.mediaAsset.findUnique({ where: { id: imageId }, select: SHOWN_OF_AN_IMAGE }) : null;
    if (p.id !== read.id || digestOf(p, image) !== read.digest) throw conflict('pending_change_changed', 'This is not the change you read. Read it again.');
    return p;
  }

  /** Publishes the change exactly as the person read it, over what they saw published. */
  async publishChange(actor: Actor, auth: Auth, kind: ContentKind, id: string, input: z.infer<typeof publishPendingChangeSchema>) {
    const spec = KINDS[kind];
    await orConflict(spec.uniqueConflict?.code ?? 'content_conflict', spec.uniqueConflict?.message ?? 'This already exists', () =>
      this.prisma.$transaction(async (tx) => {
        const row = await this.rowToChange(tx, spec, id);
        const by = await this.authoriseVisible(tx, actor, auth, [row]);
        const p = await this.waiting(tx, spec, id, input.change);
        if (row.status !== 'published') throw conflict('content_not_published', 'This is not published any more. Publish it first.');
        assertVersion(row, input.version, 'Not found');
        if (isOutdated(row, p)) throw conflict('pending_change_outdated', 'What is published has changed since this was written. Save the change again.');
        // By the rules of today: they may have changed since it was saved.
        const { version: _v, ...changes } = spec.update.parse({ ...p.changes, version: row.version }) as Record<string, unknown>;
        await this.write(tx, by, spec, row, defined(changes), 'change_published', input.reason, true);
        const res = await tx.contentPendingChange.deleteMany({ where: { id: p.id, version: p.version } });
        if (res.count !== 1) throw versionConflict();
      }),
    );
    return this.get(kind, id);
  }

  async discardChange(actor: Actor, kind: ContentKind, id: string, read: PendingChangeRead): Promise<void> {
    const spec = KINDS[kind];
    await this.prisma.$transaction(async (tx) => {
      await this.rowToChange(tx, spec, id);
      const p = await this.waiting(tx, spec, id, read);
      const res = await tx.contentPendingChange.deleteMany({ where: { id: p.id, version: p.version } });
      if (res.count !== 1) throw versionConflict();
      await this.audit.record(tx, { actor, action: `content.${spec.noun}.change_discarded`, entityType: spec.entityType, entityId: id, before: p.changes });
    });
  }

  /** Publishes or unpublishes. Publishing an empty page or guide is refused (409), so a blank page never goes public. */
  async setStatus(actor: Actor, auth: Auth, kind: ContentKind, id: string, input: z.infer<typeof contentStatusSchema>) {
    const spec = KINDS[kind];
    if (!spec.hasStatus) throw notFound('content_not_found', 'Not found');
    await this.prisma.$transaction(async (tx) => {
      const d = this.delegate(tx, spec);
      const before = await this.rowToChange(tx, spec, id);
      const by = await this.authoriseVisible(tx, actor, auth, [before]);
      assertVersion(before, input.version, 'Not found');
      if (before.status === input.status) throw conflict('content_status_unchanged', `This is already ${input.status}`);
      if (input.status === 'published') {
        spec.publishGuard?.(before);
        await mediaExists(tx, before.heroMediaId);
        await assertContentClaims(tx, spec, before);
      }
      const publishedAt = spec.hasPublishedAt ? { publishedAt: input.status === 'published' ? new Date() : null } : {};
      const res = await d.updateMany({ where: { id, version: input.version }, data: { status: input.status, ...publishedAt, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      const after = (await d.findFirst({ where: { id } })) as Row;
      await this.audit.record(tx, {
        actor: by, action: `content.${spec.noun}.${input.status === 'published' ? 'published' : 'unpublished'}`, entityType: spec.entityType, entityId: id,
        reason: input.reason, before: view(before), after: view(after),
      });
      await this.syncReviewTask(tx, after);
    });
    return this.get(kind, id);
  }

  async remove(actor: Actor, auth: Auth, kind: ContentKind, id: string, reason?: string): Promise<void> {
    const spec = KINDS[kind];
    await this.prisma.$transaction(async (tx) => {
      const before = await this.rowToChange(tx, spec, id);
      const by = await this.authoriseVisible(tx, actor, auth, await this.visible(tx, spec, before));
      if (spec.deleteGuard) await spec.deleteGuard(tx, before);
      // With its version: a draft that someone publishes meanwhile is not a draft any more.
      const res = await this.delegate(tx, spec).deleteMany({ where: { id, version: before.version } });
      if (res.count !== 1) throw versionConflict();
      await this.syncReviewTask(tx, { ...before, status: 'deleted' });
      await this.audit.record(tx, { actor: by, action: `content.${spec.noun}.deleted`, entityType: spec.entityType, entityId: id, reason, before: view(before) });
    });
  }

  /**
   * Sets or clears "pending legal review" on a legal page. The only way to clear it; editing the text never does (it
   * sets it), so a page stays marked until someone with the review permission says it has been reviewed.
   */
  async setLegalReview(actor: Actor, id: string, input: z.infer<typeof legalReviewSchema>) {
    await this.prisma.$transaction(async (tx) => {
      const before = (await tx.contentPage.findFirst({ where: { id } })) as Row | null;
      assertVersion(before, input.version, 'Not found');
      if (before.kind !== 'legal') throw conflict('page_not_legal', 'Only a legal page has a legal review state');
      if (before.legalReviewPending === input.pending) throw conflict('content_status_unchanged', 'The review state is already set to this');
      const res = await tx.contentPage.updateMany({ where: { id, version: input.version }, data: { legalReviewPending: input.pending, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.contentPage.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, {
        actor, action: input.pending ? 'content.page.legal_review_requested' : 'content.page.legal_reviewed', entityType: 'ContentPage', entityId: id,
        reason: input.reason, before: view(before), after: view(after),
      });
      await this.syncReviewTask(tx, after);
    });
    return this.get('pages', id);
  }
}

