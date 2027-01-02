import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { isReservedRedirectSource, parseRedirectTarget, raceSlugOfSource } from '@mt/shared';
import type { ContentAllowed, createRedirectSchema, updateRedirectSchema } from '@mt/shared';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { conflict, notFound, unprocessable } from '../../platform/http/api-error';
import { CONTENT_PERMISSIONS } from './manifest';
import { withNotApplied } from './redirect-rules';
import { type Tx, assertVersion, defined, orConflict, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };

const MAX_HOPS = 10;

/** `/faq/` and `/faq` are the same address. The root is never a redirect source. */
export const normalisePath = (p: string): string => (p.length > 1 && p.endsWith('/') ? p.replace(/\/+$/, '') : p);
/** Leads outside the site. An address the rule cannot read counts as outside: only a row from before the rule can hold one. */
const isExternal = (target: string): boolean => parseRedirectTarget(target)?.external ?? true;
const pathOf = (target: string): string | null => (target.startsWith('/') ? normalisePath(target.split(/[?#]/, 1)[0]!) : null);

/**
 * Follows the redirects from `start` and says whether they come back to a path already visited (a loop) or run past
 * MAX_HOPS (a chain browsers will not follow). Only enabled redirects count; an address outside the site ends the chain.
 */
export function redirectProblem(start: string, target: string, others: ReadonlyArray<{ fromPath: string; toPath: string }>): 'loop' | 'chain' | null {
  const next = new Map(others.map((r) => [r.fromPath, r.toPath]));
  next.set(start, target);
  const seen = new Set<string>([start]);
  let current: string | null = pathOf(target);
  for (let hops = 1; current !== null; hops++) {
    if (seen.has(current)) return 'loop';
    if (hops >= MAX_HOPS) return 'chain';
    seen.add(current);
    const to = next.get(current);
    current = to === undefined ? null : pathOf(to);
  }
  return null;
}

/** Redirects staff manage in the panel. The web app reads the enabled ones from the public API and applies them. */
@Injectable()
export class RedirectService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  /** With what the person asking may do, as for the other kinds of content (task 22.3). A redirect has no draft state. */
  async list(auth: AuthContext) {
    const rows = await this.prisma.contentRedirect.findMany({ orderBy: [{ fromPath: 'asc' }], take: 1000 });
    const manage = (await this.access.effectiveFor(this.prisma, auth)).keys.has(CONTENT_PERMISSIONS.redirectManage);
    const allowed: ContentAllowed = { edit: manage, proposeChange: false, publish: false, remove: manage, legalReview: false };
    return view({ items: (await withNotApplied(this.prisma, rows)).map((r) => ({ ...r, allowed })), allowed: { create: manage } });
  }

  async get(id: string) {
    const row = await this.prisma.contentRedirect.findUnique({ where: { id } });
    if (!row) throw notFound('content_not_found', 'Not found');
    return view(row);
  }

  async create(actor: Actor, auth: AuthContext | undefined, input: z.infer<typeof createRedirectSchema>) {
    const { reason, ...data } = input;
    const fromPath = normalisePath(data.fromPath);
    const row = await orConflict('redirect_exists', 'There is already a redirect from this address', () =>
      this.prisma.$transaction(async (tx) => {
        await this.assertAllowed(tx, fromPath, data.toPath);
        const by = await this.authorise(tx, actor, auth, [data.toPath]);
        await this.check(tx, null, fromPath, data.toPath, data.enabled);
        const created = await tx.contentRedirect.create({ data: { ...data, fromPath } });
        await this.audit.record(tx, { ...by, action: 'content.redirect.created', entityType: 'ContentRedirect', entityId: created.id, reason, after: view(created) });
        return created;
      }),
    );
    return this.get(row.id);
  }

  async update(actor: Actor, auth: AuthContext | undefined, id: string, input: z.infer<typeof updateRedirectSchema>) {
    const { version, reason, ...rest } = input;
    const changes = defined(rest);
    if (changes.fromPath !== undefined) changes.fromPath = normalisePath(changes.fromPath);
    await orConflict('redirect_exists', 'There is already a redirect from this address', () =>
      this.prisma.$transaction(async (tx) => {
        const before = await tx.contentRedirect.findUnique({ where: { id } });
        assertVersion(before, version, 'Not found');
        const merged = { ...before, ...changes };
        await this.assertAllowed(tx, merged.fromPath, merged.toPath);
        const by = await this.authorise(tx, actor, auth, [before.toPath, merged.toPath]);
        await this.check(tx, id, merged.fromPath, merged.toPath, merged.enabled);
        const res = await tx.contentRedirect.updateMany({ where: { id, version }, data: { ...changes, version: { increment: 1 } } });
        if (res.count !== 1) throw versionConflict();
        const after = await tx.contentRedirect.findUniqueOrThrow({ where: { id } });
        await this.audit.record(tx, { ...by, action: 'content.redirect.updated', entityType: 'ContentRedirect', entityId: id, reason, before: view(before), after: view(after) });
      }),
    );
    return this.get(id);
  }

  async remove(actor: Actor, auth: AuthContext | undefined, id: string, reason?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.contentRedirect.findUnique({ where: { id } });
      if (!before) throw notFound('content_not_found', 'Not found');
      // As for a change: otherwise deleting and creating again would be a way round it.
      const by = await this.authorise(tx, actor, auth, [before.toPath]);
      await tx.contentRedirect.delete({ where: { id } });
      await this.audit.record(tx, { ...by, action: 'content.redirect.deleted', entityType: 'ContentRedirect', entityId: id, reason, before: view(before) });
    });
  }

  /**
   * The rule shared with the web app (`packages/shared/src/redirects.ts`), on the row as it will be stored: a change to
   * another field does not get a row from before the rule past it. Nor may it start from the address of a race that exists,
   * published or not: only one a race has left.
   */
  private async assertAllowed(tx: Tx, fromPath: string, toPath: string): Promise<void> {
    if (isReservedRedirectSource(fromPath)) throw unprocessable('redirect_path_reserved', 'This address belongs to the site itself, so it cannot be redirected');
    if (parseRedirectTarget(toPath) === null) throw unprocessable('redirect_target_not_allowed', 'Use a path on this site such as /faq, or an https address without a user name or password');
    const slug = raceSlugOfSource(fromPath);
    if (slug !== null && (await tx.race.count({ where: { slug, deletedAt: null } })) > 0) throw conflict('redirect_race_exists', 'A race has this address now. Change the address of the race first.');
  }

  /**
   * Sending visitors outside the site (now, or before this change) needs step-up on top of the route's permission. Returns
   * who the audit log records and, for these, that the redirect leaves the site.
   */
  private async authorise(tx: Tx, actor: Actor, auth: AuthContext | undefined, targets: readonly string[]): Promise<{ actor: Actor; context?: { externalTarget: true } }> {
    if (!targets.some(isExternal)) return { actor };
    const checked = await this.access.authoriseWithStepUp(tx, auth, CONTENT_PERMISSIONS.redirectManage, actor);
    return { actor: checked.actor, context: { externalTarget: true } };
  }

  /** A redirect to itself, and loops or long chains through the enabled redirects. */
  private async check(tx: Tx, selfId: string | null, fromPath: string, toPath: string, enabled: boolean): Promise<void> {
    if (pathOf(toPath) === fromPath) throw conflict('redirect_loop', 'This redirect would send visitors back to the same address');
    if (!enabled) return;
    const others = await tx.contentRedirect.findMany({ where: { enabled: true, ...(selfId ? { id: { not: selfId } } : {}) }, select: { fromPath: true, toPath: true } });
    // A stored redirect the web app does not apply sends nobody anywhere, so it is no part of a loop or a chain.
    const problem = redirectProblem(fromPath, toPath, (await withNotApplied(tx, others)).filter((r) => r.notApplied === null));
    if (problem === 'loop') throw conflict('redirect_loop', 'These redirects would send visitors round in a circle');
    if (problem === 'chain') throw conflict('redirect_chain_too_long', 'These redirects form a chain that is too long. Point this one at the final address.');
  }
}
