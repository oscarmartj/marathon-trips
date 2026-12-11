import { Controller, Get, Inject } from '@nestjs/common';
import { Public, RequirePermission } from '../access/access.decorators';
import { PERMISSIONS } from '../access/permissions';
import { FLAGS } from '../flags/flag-registry';
import { FeatureFlagService } from '../flags/flags.service';
import { RequiresFlag } from '../flags/requires-flag.guard';
import { ApiDocsService } from './api-docs.service';

/**
 * Task 18.1: the OpenAPI documents. Every API response already carries Cache-Control: no-store (request-context.ts), so
 * switching the public flag off takes effect on the next request, through the web proxy too.
 */
@Controller()
export class ApiDocsController {
  constructor(
    @Inject(ApiDocsService) private readonly docs: ApiDocsService,
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
  ) {}

  @Get('docs/status')
  @Public('whether the public API documentation is switched on; nothing else')
  async status(): Promise<{ publicApi: boolean }> {
    return { publicApi: await this.flags.isEnabled(FLAGS.publicApiDocs) };
  }

  @Get('docs/public/openapi.json')
  @Public('the public OpenAPI document: the published catalogue and content, and the operations API keys can call')
  @RequiresFlag(FLAGS.publicApiDocs)
  publicDocument() {
    return this.docs.documents().public;
  }

  @Get('admin/docs/openapi.json')
  @RequirePermission(PERMISSIONS.systemRead)
  fullDocument() {
    return this.docs.documents().full;
  }
}
