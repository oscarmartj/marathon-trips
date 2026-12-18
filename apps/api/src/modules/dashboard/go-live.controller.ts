import { Controller, Get, Inject, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { goLiveQuerySchema } from '@mt/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../platform/access/access.decorators';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { CATALOGUE_PERMISSIONS } from '../catalogue';
import { GoLiveService } from './go-live.service';

/**
 * Task 19.5: the go-live checklist of an edition, under the catalogue's path because it is about one edition. Opening it
 * needs only the right to see races and editions; each part inside is filtered by the caller's own permissions. Task 19.6:
 * `?packageId=` adds that package (the page it is shown on) when it is beyond the first packages read.
 */
@Controller('admin/catalogue')
export class GoLiveController {
  constructor(@Inject(GoLiveService) private readonly service: GoLiveService) {}

  @Get('editions/:id/go-live') @RequirePermission(CATALOGUE_PERMISSIONS.raceRead)
  view(@Param('id', new ParseUUIDPipe()) id: string, @Query(new ZodPipe(goLiveQuerySchema)) q: z.infer<typeof goLiveQuerySchema>, @Req() req: ApiRequest) {
    return this.service.view(req.auth!, id, q.packageId);
  }
}
