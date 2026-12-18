import { Module } from '@nestjs/common';
import { PanelSearchController } from './controller';
import { PanelSearchRateLimitGuard } from './rate-limit.guard';
import { PanelSearchService } from './search.service';

/** The search at the top of the panel (task 19.3): no tables and no flag; one bounded read per kind the caller may read. */
@Module({
  controllers: [PanelSearchController],
  providers: [PanelSearchService, PanelSearchRateLimitGuard],
})
export class PanelSearchModule {}
