import { Controller, Get, Inject, Req } from '@nestjs/common';
import { RequirePermission } from '../../platform/access/access.decorators';
import type { ApiRequest } from '../../platform/http/request-context';
import { DashboardService } from './dashboard.service';
import { NeedsYouService } from './needs-you.service';
import { DASHBOARD_ROUTE_PERMISSION } from './manifest';

/** The staff start page. One read; each section inside it is filtered by the caller's own permissions. */
@Controller('admin/dashboard')
export class DashboardController {
  constructor(
    @Inject(DashboardService) private readonly service: DashboardService,
    @Inject(NeedsYouService) private readonly needsYou: NeedsYouService,
  ) {}

  @Get() @RequirePermission(DASHBOARD_ROUTE_PERMISSION)
  view(@Req() req: ApiRequest) { return this.service.view(req.auth!); }

  /** Task 19.8: the sources behind the "Needs you" list that the sections above do not cover. Each part follows its own permission. */
  @Get('needs-you') @RequirePermission(DASHBOARD_ROUTE_PERMISSION)
  needsYouView(@Req() req: ApiRequest) { return this.needsYou.view(req.auth!); }

  /** Task 19.fix-7: the customers behind the "emails" line, up to 10 by name. Read-only; needs the dashboard permission here and, checked in the service, the one that reads customers. */
  @Get('needs-you/email-trouble') @RequirePermission(DASHBOARD_ROUTE_PERMISSION)
  emailTrouble(@Req() req: ApiRequest) { return this.needsYou.emailTrouble(req.auth!); }
}
