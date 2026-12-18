import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { panelSearchRequestSchema } from '@mt/shared';
import type { PanelSearchRequest } from '@mt/shared';
import { OwnedBy } from '../../platform/access/access.decorators';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { PanelSearchRateLimitGuard } from './rate-limit.guard';
import { PanelSearchService } from './search.service';

/**
 * The search at the top of the panel (task 19.3). Any staff session may call it (API keys may not); it returns a group of
 * results only for each kind of record that session may read. POST so the words never appear in a URL; it changes nothing.
 */
@Controller('admin/search')
export class PanelSearchController {
  constructor(@Inject(PanelSearchService) private readonly service: PanelSearchService) {}

  @Post('records')
  @HttpCode(200)
  @OwnedBy({ kind: 'staff', resource: 'self' })
  @UseGuards(PanelSearchRateLimitGuard)
  records(@Body(new ZodPipe(panelSearchRequestSchema)) body: PanelSearchRequest, @Req() req: ApiRequest) {
    return this.service.search(req.auth!, body.q);
  }
}
