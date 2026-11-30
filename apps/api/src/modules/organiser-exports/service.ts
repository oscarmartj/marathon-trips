import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ExportIssue, OrganiserExportBody } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound, unprocessable } from '../../platform/http/api-error';
import { FORMATS, formatsForRace, type FormatDefinition } from './formats';
import { loadRunners } from './reader';
import { problemsOf, renderCsv, safeFilename } from './render';

type Tx = Prisma.TransactionClient;

interface EditionInfo {
  id: string;
  raceId: string;
  raceSlug: string;
  raceName: string;
  year: number;
}

export interface CheckResult {
  runners: number;
  ready: number;
  /** Places left out because the traveller was erased. */
  erased: number;
  issues: ExportIssue[];
}

export type GenerateResult =
  | { kind: 'file'; filename: string; body: string; rowCount: number; excluded: number }
  | { kind: 'issues'; issues: ExportIssue[] };

export interface ExportPlace { reference: string; slot: number }

/** Rows written to organiser_export_places in one statement. */
const PLACES_CHUNK = 1000;

/**
 * Fingerprint of who was in a file (task 11.3): SHA-256 over `reference:slot` lines, sorted by reference then slot with
 * a plain code-unit comparison (never the database collation), so it can be recomputed from the places table.
 */
export function placesDigest(places: readonly ExportPlace[]): string {
  const lines = places.map((p) => `${p.reference}:${p.slot}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

const today = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const nameOf = (v: unknown): string => {
  if (typeof v === 'string') return v;
  const o = (v ?? {}) as Record<string, unknown>;
  const pick = o['en-AU'] ?? o.en ?? Object.values(o).find((x) => typeof x === 'string');
  return typeof pick === 'string' ? pick : '';
};

/**
 * Organiser exports (task 7.2). Reads runners and writes one audit row per generated file; nothing else is stored.
 * The file lives only in the response.
 */
@Injectable()
export class OrganiserExportService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async edition(tx: Tx, editionId: string): Promise<EditionInfo> {
    const e = await tx.raceEdition.findFirst({ where: { id: editionId, race: { deletedAt: null } }, select: { id: true, year: true, race: { select: { id: true, slug: true, name: true } } } });
    if (!e) throw notFound('edition_not_found', 'Edition not found');
    return { id: e.id, raceId: e.race.id, raceSlug: e.race.slug, raceName: nameOf(e.race.name), year: e.year };
  }

  /** Unknown, and a format that is not for this race, are the same answer: formats of other races are not revealed. */
  private format(ed: EditionInfo, formatId: string): FormatDefinition {
    const f = formatsForRace(ed.raceSlug, FORMATS).find((x) => x.id === formatId);
    if (!f) throw notFound('format_not_found', 'Format not found');
    return f;
  }

  private async distance(tx: Tx, ed: EditionInfo, raceDistanceId: string | undefined): Promise<void> {
    if (raceDistanceId && !(await tx.raceDistance.findFirst({ where: { id: raceDistanceId, raceId: ed.raceId }, select: { id: true } }))) throw notFound('distance_not_found', 'Distance not found');
  }

  async formats(editionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const ed = await this.edition(tx, editionId);
      return {
        edition: { id: ed.id, raceName: ed.raceName, year: ed.year },
        formats: formatsForRace(ed.raceSlug, FORMATS).map((f) => ({
          id: f.id, label: f.label, organiser: f.organiser,
          encoding: { charset: 'utf-8', bom: f.file.bom, delimiter: f.file.delimiter },
          columns: f.columns.map((c) => ({ header: c.header, required: c.required })),
        })),
      };
    });
  }

  private async prepare(tx: Tx, body: OrganiserExportBody) {
    const ed = await this.edition(tx, body.editionId);
    const format = this.format(ed, body.formatId);
    await this.distance(tx, ed, body.raceDistanceId);
    const loaded = await loadRunners(tx, format, ed, body.raceDistanceId);
    const checked = loaded.rows.map((r) => ({ ...r, problems: problemsOf(format, r.runner) }));
    const issues: ExportIssue[] = checked.filter((r) => r.problems.length > 0).map((r) => ({ reference: r.reference, slot: r.slot, problems: r.problems }));
    return { ed, format, loaded, issues };
  }

  /** The dry run: counts and per-runner problems, with no personal value in the answer. */
  async check(body: OrganiserExportBody): Promise<CheckResult> {
    return this.prisma.$transaction(async (tx) => {
      const { loaded, issues } = await this.prepare(tx, body);
      return { runners: loaded.rows.length, ready: loaded.rows.length - issues.length, erased: loaded.erased, issues };
    });
  }

  /**
   * The file. Reads and checks again inside the transaction (a runner erased since the check is not exported), and writes
   * the audit entry in the same transaction: no entry, no file. Problems write nothing, because nothing left.
   */
  async generate(actor: AuditActor & { id: string }, body: OrganiserExportBody): Promise<GenerateResult> {
    return this.prisma.$transaction(async (tx) => {
      const { ed, format, loaded, issues } = await this.prepare(tx, body);
      if (loaded.rows.length === 0) throw unprocessable('no_runners', 'No runners are ready to export for this edition');
      if (issues.length > 0) return { kind: 'issues', issues } as const;
      const csv = renderCsv(format, loaded.rows.map((r) => r.runner));
      const places: ExportPlace[] = loaded.rows.map((r) => ({ reference: r.reference, slot: r.slot }));
      const auditLogId = await this.audit.record(tx, {
        actor, action: 'exports.runnerData.generated', entityType: 'RaceEdition', entityId: ed.id,
        // Who was in the file, for a breach notice or a runner asking who got their data: the booking reference (random,
        // @nopii) and the place, never a name or a value from the file (7.fix-3). The audit row holds the count and a
        // digest of the list (task 11.3: 5000 runners were ~175 KB inline); the list itself is one row per place in
        // organiser_export_places, written in this same transaction (no audit row, no file).
        after: { formatId: format.id, raceDistanceId: body.raceDistanceId ?? null, rowCount: loaded.rows.length, placesDigest: placesDigest(places) },
        fieldClasses: { formatId: 'nopii', raceDistanceId: 'nopii', rowCount: 'nopii', placesDigest: 'nopii' },
      });
      for (let i = 0; i < places.length; i += PLACES_CHUNK) {
        await tx.organiserExportPlace.createMany({ data: places.slice(i, i + PLACES_CHUNK).map((p) => ({ auditLogId, reference: p.reference, slot: p.slot })) });
      }
      return { kind: 'file', filename: safeFilename(ed.raceSlug, ed.year, format.id, today()), body: csv, rowCount: loaded.rows.length, excluded: loaded.erased } as const;
    });
  }

  /**
   * Who was in the file of an audit row: the places, sorted, and whether they still match the digest in the row (a
   * breach notice relies on this). Null for an entry that is not an export; entries from before 11.3 hold their list
   * inline in `changes.places`, which is read from there.
   */
  async placesOf(auditLogId: string): Promise<{ places: ExportPlace[]; rowCount: number; digestMatches: boolean } | null> {
    const row = await this.prisma.auditLog.findFirst({ where: { id: auditLogId, action: 'exports.runnerData.generated' }, select: { changes: true } });
    if (!row) return null;
    const changes = row.changes as Record<string, { after?: unknown }>;
    const rowCount = Number(changes.rowCount?.after ?? 0);
    const inline = changes.places?.after;
    const places: ExportPlace[] = Array.isArray(inline)
      ? (inline as ExportPlace[])
      : await this.prisma.organiserExportPlace.findMany({ where: { auditLogId }, select: { reference: true, slot: true } });
    places.sort((a, b) => (a.reference === b.reference ? a.slot - b.slot : a.reference < b.reference ? -1 : 1));
    // Entries from before 11.3 have no digest: their list is the row itself.
    const digest = changes.placesDigest?.after;
    return { places, rowCount, digestMatches: typeof digest === 'string' ? digest === placesDigest(places) && places.length === rowCount : places.length === rowCount };
  }
}
