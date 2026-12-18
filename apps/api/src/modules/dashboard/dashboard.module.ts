import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { PermissionRegistry } from '../../platform/access/permissions';
import { AlertsModule } from '../alerts';
import { BookingsModule } from '../bookings';
import { CatalogueModule } from '../catalogue';
import { KeyDatesModule } from '../keydates';
import { PaymentsModule } from '../payments';
import { DashboardController } from './controller';
import { DashboardService } from './dashboard.service';
import { GoLiveController } from './go-live.controller';
import { GoLiveService } from './go-live.service';
import { dashboardManifest } from './manifest';
import { NeedsYouService } from './needs-you.service';

/**
 * The staff start page (task 5.6) and the go-live checklist of an edition (task 19.5): no tables and no flag; they read
 * other modules through their public APIs.
 */
@Module({
  imports: [AlertsModule, BookingsModule, CatalogueModule, KeyDatesModule, PaymentsModule],
  controllers: [DashboardController, GoLiveController],
  providers: [DashboardService, GoLiveService, NeedsYouService],
})
export class DashboardModule implements OnModuleInit {
  constructor(@Inject(PermissionRegistry) private readonly permissions: PermissionRegistry) {}

  onModuleInit(): void {
    this.permissions.register(dashboardManifest.permissions);
  }
}
