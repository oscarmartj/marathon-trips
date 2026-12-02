import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { MAX_ACTIVE_CUSTOM_TEMPLATES, isCustomTemplateKey } from '@mt/shared';
import type { archiveCustomTemplateSchema, createCustomTemplateSchema, renameCustomTemplateSchema } from '@mt/shared';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { conflict, notFound, unprocessable } from '../../platform/http/api-error';
import { type CustomAudience, type CustomDefinitionRow } from './definitions';
import { type Tx, orConflict, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };
const ENTITY = 'CustomTemplateDefinition';
const SLUG_MAX = 48;

/**
 * The key of a custom template, from its first name: accents dropped, lower case, every run of other characters one
 * underscore, at most 48 characters (cut at an underscore when that keeps at least half). Empty when the name has no
 * letter or digit. The key never changes afterwards, whatever the template is renamed to.
 */
export function slugOf(label: string): string {
  const base = label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (base.length <= SLUG_MAX) return base;
  const cut = base.slice(0, SLUG_MAX);
  const at = cut.lastIndexOf('_');
  return (at >= SLUG_MAX / 2 ? cut.slice(0, at) : cut).replace(/_+$/, '');
}

const sameLabel = (label: string): string => label.trim().toLowerCase();

/**
 * Email templates staff create (task 12.2). A definition is a name and an audience; its wording is ordinary revisions of
 * message_templates under its key. The audience picks one of the two variable lists that code fills (customer notice or
 * staff notice): a custom template can never ask for a value code does not provide. Never deleted; archiving takes it
 * out of the panel's choices and stops it being sent.
 */
@Injectable()
export class CustomTemplatesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(db: Tx | PrismaService = this.prisma): Promise<CustomDefinitionRow[]> {
    return db.customTemplateDefinition.findMany({ orderBy: [{ status: 'asc' }, { label: 'asc' }, { id: 'asc' }] });
  }

  /** The definition of a key, or null (never throws for a key that is not a custom one). `lock` reads it FOR SHARE. */
  async resolve(db: Tx | PrismaService, key: string, opts: { lock?: boolean } = {}): Promise<CustomDefinitionRow | null> {
    if (!isCustomTemplateKey(key)) return null;
    if (opts.lock) await db.$queryRaw`SELECT id FROM custom_template_definitions WHERE key = ${key} FOR SHARE`;
    return db.customTemplateDefinition.findUnique({ where: { key } });
  }

  /** Audience and status of each custom key that exists (keys that are not custom, or unknown, are left out). */
  async audiences(db: Tx | PrismaService, keys: readonly string[]): Promise<Map<string, { audience: CustomAudience; status: 'active' | 'archived' }>> {
    const wanted = [...new Set(keys.filter(isCustomTemplateKey))];
    if (wanted.length === 0) return new Map();
    const rows = await db.customTemplateDefinition.findMany({ where: { key: { in: wanted } }, select: { key: true, audience: true, status: true } });
    return new Map(rows.map((r) => [r.key, { audience: r.audience, status: r.status }]));
  }

  async get(id: string): Promise<CustomDefinitionRow> {
    const row = await this.prisma.customTemplateDefinition.findUnique({ where: { id } });
    if (!row) throw notFound('custom_template_not_found', 'Not found');
    return view(row);
  }

  /** Name and audience changes serialise here, so the name and key checks below hold under concurrency. */
  private async lockWrites(tx: Tx): Promise<void> {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('custom_templates:write'))`;
  }

  private async assertLabelFree(tx: Tx, label: string, exceptId?: string): Promise<void> {
    const clash = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM custom_template_definitions WHERE status = 'active' AND lower(btrim(label)) = ${sameLabel(label)} LIMIT 2`;
    if (clash.some((c) => c.id !== exceptId)) throw conflict('custom_template_label_taken', 'Another template in use has this name');
  }

  async create(actor: Actor, input: z.infer<typeof createCustomTemplateSchema>): Promise<CustomDefinitionRow> {
    const slug = slugOf(input.label);
    if (slug === '') throw unprocessable('custom_template_name_invalid', 'A name needs at least one letter or digit');
    const key = `custom.${slug}`;
    const id = await orConflict('custom_template_key_taken', 'A template with this name already exists, or did. Choose another name.', () =>
      this.prisma.$transaction(async (tx) => {
        await this.lockWrites(tx);
        if (await tx.customTemplateDefinition.findUnique({ where: { key }, select: { id: true } })) {
          throw conflict('custom_template_key_taken', 'A template with this name already exists, or did. Choose another name.');
        }
        await this.assertLabelFree(tx, input.label);
        if ((await tx.customTemplateDefinition.count({ where: { status: 'active' } })) >= MAX_ACTIVE_CUSTOM_TEMPLATES) {
          throw unprocessable('custom_template_limit', `At most ${MAX_ACTIVE_CUSTOM_TEMPLATES} of your own templates can be in use. Archive one first.`);
        }
        const row = await tx.customTemplateDefinition.create({ data: { key, label: input.label, audience: input.audience } });
        await this.audit.record(tx, { actor, action: 'templates.custom.created', entityType: ENTITY, entityId: row.id, reason: input.reason, after: view(row) });
        return row.id;
      }),
    );
    return this.get(id);
  }

  /** Changes the name only: the key, and so every rule and email that names it, stays the same. */
  async rename(actor: Actor, id: string, input: z.infer<typeof renameCustomTemplateSchema>): Promise<CustomDefinitionRow> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockWrites(tx);
      const before = await tx.customTemplateDefinition.findUnique({ where: { id } });
      if (!before) throw notFound('custom_template_not_found', 'Not found');
      if (before.version !== input.version) throw versionConflict();
      if (before.status !== 'active') throw conflict('custom_template_archived', 'This template is archived');
      await this.assertLabelFree(tx, input.label, id);
      const res = await tx.customTemplateDefinition.updateMany({ where: { id, version: input.version, status: 'active' }, data: { label: input.label, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.customTemplateDefinition.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, { actor, action: 'templates.custom.renamed', entityType: ENTITY, entityId: id, reason: input.reason, before: view(before), after: view(after) });
    });
    return this.get(id);
  }

  /**
   * Archives a template no automation that is on uses (409 with how many do). The row is locked first: a rule being
   * switched on reads it FOR SHARE, so either that rule is counted here or it sees the template archived.
   */
  async archive(actor: Actor, id: string, input: z.infer<typeof archiveCustomTemplateSchema>, now: Date = new Date()): Promise<CustomDefinitionRow> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM custom_template_definitions WHERE id = ${id}::uuid FOR UPDATE`;
      const before = await tx.customTemplateDefinition.findUnique({ where: { id } });
      if (!before) throw notFound('custom_template_not_found', 'Not found');
      if (before.version !== input.version) throw versionConflict();
      if (before.status === 'archived') throw conflict('custom_template_archived', 'This template is already archived');
      const rules = await this.enabledRulesUsing(tx, before.key);
      if (rules > 0) throw conflict('custom_template_in_use', `${rules} automation${rules === 1 ? '' : 's'} that ${rules === 1 ? 'is' : 'are'} on send${rules === 1 ? 's' : ''} this template. Switch ${rules === 1 ? 'it' : 'them'} off or choose another template first.`, { rules });
      await tx.customTemplateDefinition.update({ where: { id }, data: { status: 'archived', archivedAt: now, version: { increment: 1 } } });
      const after = await tx.customTemplateDefinition.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, { actor, action: 'templates.custom.archived', entityType: ENTITY, entityId: id, reason: input.reason, before: view(before), after: view(after) });
    });
    return this.get(id);
  }

  /** Automations that are on (and not deleted) with a send_email action naming this key. */
  async enabledRulesUsing(tx: Tx | PrismaService, key: string): Promise<number> {
    const [row] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM automation_rules
      WHERE enabled AND "deletedAt" IS NULL
        AND jsonb_path_exists(actions, '$[*] ? (@.type == "send_email" && @.template == $k)', jsonb_build_object('k', ${key}::text))`;
    return Number(row?.n ?? 0);
  }
}
