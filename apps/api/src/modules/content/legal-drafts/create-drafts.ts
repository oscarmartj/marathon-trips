import { createPageSchema } from '@mt/shared';
import { SYSTEM_ACTOR } from '../../../platform/audit/audit.service';
import type { AuditActor } from '../../../platform/audit/audit.service';
import type { PrismaService } from '../../../platform/database/prisma.service';
import { ApiError } from '../../../platform/http/api-error';
import type { ContentService } from '../content.service';
import { type LegalDraft, pendingMarkers } from './support';

export const LEGAL_DRAFT_LOCALE = 'en-AU';
export const LEGAL_DRAFT_REASON = 'Legal draft created from the command line (task 12.3)';

/** A draft that cannot be created; names the page, never its text. Nothing is written for that page. */
export class LegalDraftError extends Error {
  constructor(readonly slug: string, readonly code: string) {
    super(`${code} (${slug})`);
  }
}

export type LegalDraftOutcome =
  | { slug: string; result: 'created'; id: string; markers: string[] }
  | { slug: string; result: 'left'; status: string | null };

/**
 * Creates each legal draft as a draft legal page in en-AU, unless a page with that address already exists in any
 * status, which is left exactly as it is (plan 12.3, section 4). Creation goes through ContentService.create, so the
 * content manager's own rules apply: legalReviewPending starts true, the page is a draft, and the audit entry is written
 * in the same transaction. Never publishes and never changes the legal review state of anything.
 */
export async function createLegalDrafts(
  prisma: Pick<PrismaService, 'contentPage'>,
  content: Pick<ContentService, 'create'>,
  drafts: readonly LegalDraft[],
  actor: AuditActor = SYSTEM_ACTOR,
): Promise<LegalDraftOutcome[]> {
  // Every draft is checked before any is created, so an invalid one never leaves the others half done.
  const inputs = drafts.map((d) => {
    const parsed = createPageSchema.safeParse({ locale: LEGAL_DRAFT_LOCALE, kind: 'legal', slug: d.slug, title: d.title, intro: d.intro, body: d.body, seoTitle: d.seoTitle, seoDescription: d.seoDescription, reason: LEGAL_DRAFT_REASON });
    if (!parsed.success) throw new LegalDraftError(d.slug, 'legal_draft_invalid');
    return { d, input: parsed.data };
  });
  const out: LegalDraftOutcome[] = [];
  for (const { d, input } of inputs) {
    const existing = await prisma.contentPage.findUnique({ where: { locale_slug: { locale: LEGAL_DRAFT_LOCALE, slug: input.slug } }, select: { status: true } });
    if (existing) {
      out.push({ slug: input.slug, result: 'left', status: existing.status });
      continue;
    }
    try {
      // ContentService types its actor as a staff member; the id only reaches the audit entry, which takes the system
      // actor's null id (as every other console command does).
      const page = (await content.create(actor as AuditActor & { id: string }, 'pages', input)) as { id: string };
      out.push({ slug: input.slug, result: 'created', id: page.id, markers: pendingMarkers(`${d.intro}\n\n${d.body}`) });
    } catch (err) {
      // Someone created it between the read and the write: theirs stays.
      if (err instanceof ApiError && err.code === 'page_slug_taken') out.push({ slug: input.slug, result: 'left', status: null });
      else throw new LegalDraftError(input.slug, err instanceof ApiError ? err.code : 'legal_draft_failed');
    }
  }
  return out;
}
