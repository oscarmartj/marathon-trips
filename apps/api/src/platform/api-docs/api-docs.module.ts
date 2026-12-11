import { Inject, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../database/prisma.service';
import { FLAGS, PUBLIC_API_DOCS_DESCRIPTION } from '../flags/flag-registry';
import { FeatureFlagService } from '../flags/flags.service';
import { ApiDocsController } from './api-docs.controller';
import { ApiDocsService } from './api-docs.service';

/** Task 18.1: the OpenAPI documents (plan docs/plans/18.1-openapi-swagger.md). */
@Module({
  controllers: [ApiDocsController],
  providers: [ApiDocsService],
})
export class ApiDocsModule implements OnApplicationBootstrap {
  private readonly logger = new Logger('ApiDocs');

  constructor(
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * The public page is on everywhere except production until Oscar decides (phase 18). `ensure` creates the row only
   * when it is missing and never changes a value set in the panel. A failure here must not stop the API.
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.flags.ensure(FLAGS.publicApiDocs, this.config.APP_ENV !== 'production', PUBLIC_API_DOCS_DESCRIPTION);
    } catch {
      this.logger.warn(`could not set up the ${FLAGS.publicApiDocs} flag; it stays as it is (missing = off)`);
    }
  }
}

