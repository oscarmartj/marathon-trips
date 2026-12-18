import { Controller, Get, Inject, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { RequirePermission } from '../../platform/access/access.decorators';
import type { ApiRequest } from '../../platform/http/request-context';
import { CATALOGUE_PERMISSIONS } from '../catalogue';
import { GoLiveService } from './go-live.service';

/**
 * Task 19.5: the go-live checklist of an edition, under the catalogue's path because it is about one edition. Opening it
 * needs only the right to see races and editions; each part inside is filtered by the caller's own permissions.
 */
@Controller('admin/catalogue')
export class GoLiveController {
  constructor(@Inject(GoLiveService) private readonly service: GoLiveService) {}

  @Get('editions/:id/go-live') @RequirePermission(CATALOGUE_PERMISSIONS.raceRead)
  view(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: ApiRequest) { return this.service.view(req.auth!, id); }
}
