import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../platform/database/prisma.service';
import { listTexts } from './claim-task';
import { claimsReport, type ClaimRow } from './claims-report';

/** What visitors and customers have lost, said first and never cut off by the length of the list. */
function urgent(rows: ClaimRow[]): string[] {
  const pages = rows.filter((r) => r.emptied).map((r) => `Nothing is left to show on /${r.slug}: it says only "This page is being updated." Correct it first.`);
  // One line for a template, however many of its texts use a word.
  const documents = [...new Map(rows.flatMap((r) => (r.document ? [[r.id, r.document] as const] : []))).values()].map(({ key, locale }) =>
    `Document template ${key} (${locale}) is not used because of a claim word: customers get the ${locale === 'en-AU' ? 'built-in wording' : 'en-AU or built-in wording'} instead, so anything staff had added to it is missing. Put a corrected revision into use.`);
  return [...pages, ...documents];
}

/**
 * Task 22.5: texts stored before claim words were checked are put in front of staff once, on the first start that finds
 * them. A published page stays up meanwhile, without the claim. Idempotent: one task ever, whatever its state.
 */
@Injectable()
export class ClaimsSweepService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Claims');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.JOBS_WORKERS !== 'on') return;
    // Never a reason not to start: the report command lists the same texts.
    await this.openTaskForStoredTexts().catch(() => this.logger.warn('The stored claim texts could not be checked; run claims:report'));
  }

  async openTaskForStoredTexts(): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Two instances starting together take turns, so there is one task.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('catalogue:claim_texts_after_deploy'))::text`;
      if (await tx.task.findFirst({ where: { sourceRef: 'catalogue:claim_texts_after_deploy' }, select: { id: true } })) return;
      // A race that already has its own task is not listed a second time.
      const told = new Set((await tx.task.findMany({ where: { sourceRef: { startsWith: 'catalogue:claim_off:' }, deletedAt: null }, select: { entityId: true } })).map((r) => r.entityId));
      // Pages with nothing left to show first, then the other pages: they stay visible.
      const rank = (r: ClaimRow) => (r.emptied ? 2 : Number(r.model === 'ContentPage'));
      const rows = (await claimsReport(tx)).filter((r) => !r.raceId || !told.has(r.raceId)).sort((a, b) => rank(b) - rank(a));
      const first = rows[0];
      if (!first) return;
      await this.tasks.createSystemIn(tx, {
        title: 'Correct the texts that use a claim word',
        description: [
          'These stored texts use a claim word that is not switched on.',
          ...urgent(rows),
          'Published general pages stay up without the paragraphs listed (a title with the word is replaced).',
          'FAQ entries, banners and menu items are hidden, and race, package and guide texts are left out of the website.',
          'Email templates are sent as written, and legal texts are shown as written.',
          listTexts(rows),
        ].join('\n'),
        entityType: first.model, entityId: first.id, sourceRef: `catalogue:claim_texts_after_deploy`,
      });
    }, { timeout: 60_000 });
  }
}
