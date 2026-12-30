import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { PermissionRegistry } from '../../platform/access/permissions';
import { PrismaService } from '../../platform/database/prisma.service';
import { EntityRegistry } from '../../platform/entities/entity-registry';
import { SettingsService } from '../../platform/flags/flags.service';
import { CommonModule } from '../../platform/common/common.module';
import { CatalogueChangeGuards, CatalogueModule, EditionDatesHooks, EditionStatusHooks } from '../catalogue';
import { TasksService } from '../../platform/common/tasks/tasks.service';
import { FromPriceLimits, PricingModule } from '../pricing';
import { WaitlistModule } from '../waitlist';
import { BookingAdminService } from './admin.service';
import { BookingAmendmentHooks } from './amendment-hooks';
import { BookingAmendmentService } from './amendment.service';
import { BookingCancellationHooks } from './cancellation-hooks';
import { BookingCancellationService } from './cancellation.service';
import { BookingOverviewService } from './overview.service';
import { BookingCoverage } from './coverage';
import { BookingRequestsController, BookingsAdminController, CustomersAdminController, PackageMovesController, WaitlistEntriesController } from './controllers';
import { CustomerAdminService } from './customer-admin.service';
import { QuotedBookingService } from './quoted-booking.service';
import { CustomerService } from './customer.service';
import { editionDatesHook } from './edition-dates-task';
import { editionCancelledHook } from './edition-task';
import { BOOKING_ENTITIES } from './entities';
import { BookingExpiryService } from './expiry.service';
import { BookingInstantApproval } from './instant';
import { BookingTransitionHooks } from './hooks';
import { bookingsManifest } from './manifest';
import { PackageMoveService, liveBookingsGuard } from './package-move.service';
import { setOwnershipDb } from './ownership';
import { BookingRequestRateLimitGuard } from './rate-limit.guard';
import { BookingRequestService } from './request.service';
import { BOOKING_SETTINGS, defineBookingSettings } from './settings';
import { BookingStateMachine } from './state-machine';
import { WaitlistOffersService } from './waitlist-offers.service';
import { ReferenceGenerator } from './support';

@Module({
  imports: [CatalogueModule, PricingModule, WaitlistModule, CommonModule],
  controllers: [BookingRequestsController, BookingsAdminController, PackageMovesController, CustomersAdminController, WaitlistEntriesController],
  providers: [
    BookingRequestService, BookingStateMachine, BookingAdminService, BookingExpiryService, BookingTransitionHooks, CustomerService,
    ReferenceGenerator, BookingRequestRateLimitGuard, CustomerAdminService, QuotedBookingService, BookingCoverage, WaitlistOffersService,
    BookingAmendmentHooks, BookingAmendmentService, BookingCancellationHooks, BookingCancellationService, BookingInstantApproval, BookingOverviewService,
    PackageMoveService,
  ],
  exports: [BookingTransitionHooks, BookingStateMachine, QuotedBookingService, ReferenceGenerator, BookingCoverage, CustomerService, BookingAmendmentHooks, BookingAmendmentService, BookingCancellationHooks, BookingCancellationService, BookingInstantApproval],
})
export class BookingsModule implements OnModuleInit {
  constructor(
    @Inject(PermissionRegistry) private readonly permissions: PermissionRegistry,
    @Inject(EntityRegistry) private readonly entities: EntityRegistry,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(FromPriceLimits) private readonly fromPriceLimits: FromPriceLimits,
    @Inject(EditionStatusHooks) private readonly editionHooks: EditionStatusHooks,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(CatalogueChangeGuards) private readonly changeGuards: CatalogueChangeGuards,
    @Inject(EditionDatesHooks) private readonly editionDates: EditionDatesHooks,
  ) {}

  /** Permissions, settings, the customer links of every bookings table and the ownership check, before serving. */
  onModuleInit(): void {
    this.permissions.register(bookingsManifest.permissions);
    defineBookingSettings(this.settings);
    for (const e of BOOKING_ENTITIES) this.entities.register(e);
    setOwnershipDb(this.prisma);
    // Task 17.4: a "from" price is only for a party one customer can request (too_many_places_held).
    this.fromPriceLimits.registerMaxHeldPlaces(() => this.settings.get(BOOKING_SETTINGS.maxHeldPlaces.key, BOOKING_SETTINGS.maxHeldPlaces.fallback));
    // Task 21.4: calling an edition off tells staff which bookings it leaves.
    this.editionHooks.register('bookings.edition_cancelled', editionCancelledHook(this.tasks));
    // Task 22.1: the dates its bookings copied do not change under them.
    this.changeGuards.register('bookings.live_bookings', liveBookingsGuard);
    this.editionDates.register(editionDatesHook(this.tasks));
  }
}
