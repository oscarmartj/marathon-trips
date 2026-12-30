import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../platform/database/prisma.service';
import { listTexts } from './claim-task';
import { claimsReport } from './claims-report';

/**
 * Task 22.5: texts stored before claim words were checked are put in front of staff once, on the first start that finds
 * them. A published page stays up meanwhile. Idempotent: one task ever, whatever its state.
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
      // Pages first: they stay visible as written.
      const rows = (await claimsReport(tx)).sort((a, b) => Number(b.model === 'ContentPage') - Number(a.model === 'ContentPage'));
      const first = rows[0];
      if (!first) return;
      await this.tasks.createSystemIn(tx, {
        title: 'Correct the texts that use a claim word',
        description: `These stored texts use a claim word that is not switched on. Published pages are still shown as written.\n${listTexts(rows)}`,
        entityType: first.model, entityId: first.id, sourceRef: `catalogue:claim_texts_after_deploy`,
      });
    }, { timeout: 60_000 });
  }
}
