import { Inject, MiddlewareConsumer, Module, NestModule, OnModuleInit, RequestMethod } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PermissionRegistry } from '../../platform/access/permissions';
import { CommonModule } from '../../platform/common/common.module';
import { EntityRegistry } from '../../platform/entities/entity-registry';
import { FlagRegistry } from '../../platform/flags/flag-registry';
import { CatalogueAdminController } from './admin.controller';
import { CatalogueCsvService } from './csv.service';
import { FeaturedRacesService } from './featured.service';
import { InventoryService } from './inventory.service';
import { VIDEO_EMBEDS_FLAG, catalogueManifest } from './manifest';
import { CataloguePanelService } from './panel.service';
import { CatalogueChangeGuards, EditionDatesHooks, EditionStatusHooks, PackageCopyHooks, PackageOpenGates, PublicPackagePrices } from './open-gates';
import { PackageService } from './package.service';
import { PackageReadiness } from './readiness';
import { EditionGoLiveReader } from './go-live-read';
import { PackagePricingReader } from './pricing-view';
import { CataloguePublicController } from './public.controller';
import { PublicCatalogueService } from './public.service';
import { RaceCollectionsService } from './race-collections.service';
import { RaceExtrasService } from './race-extras.service';
import { RaceService } from './race.service';
import { RacePageRateLimitGuard } from './race-page-rate-limit.guard';
import { RaceStoryService } from './race-story.service';
import { MediaUploadGuard, RaceMediaController, UPLOAD_ROUTE } from './race-media.controller';
import { RaceMediaService } from './race-media.service';
import { ClaimsSweepService } from './claims-sweep.service';

@Module({
  imports: [CommonModule],
  controllers: [CatalogueAdminController, CataloguePublicController, RaceMediaController],
  providers: [RacePageRateLimitGuard, RaceService, RaceStoryService, RaceCollectionsService, RaceExtrasService, RaceMediaService, MediaUploadGuard, FeaturedRacesService, PackageService, InventoryService, PublicCatalogueService, PackageOpenGates, PackageCopyHooks, PublicPackagePrices, PackageReadiness, CatalogueChangeGuards, EditionDatesHooks, EditionStatusHooks, PackagePricingReader, CataloguePanelService, CatalogueCsvService, EditionGoLiveReader, ClaimsSweepService],
  exports: [EditionGoLiveReader, PackageService, InventoryService, PublicCatalogueService, PackageOpenGates, PublicPackagePrices, PackageCopyHooks, CatalogueChangeGuards, EditionDatesHooks, EditionStatusHooks, PackagePricingReader],
})
export class CatalogueModule implements OnModuleInit, NestModule {
  constructor(
    @Inject(PermissionRegistry) private readonly permissions: PermissionRegistry,
    @Inject(EntityRegistry) private readonly entities: EntityRegistry,
    @Inject(FlagRegistry) private readonly flags: FlagRegistry,
    @Inject(RaceMediaService) private readonly media: RaceMediaService,
  ) {}

  /**
   * Task 15.2a: a refused upload must not be drained. Connection: close is set before any guard runs, so when a guard
   * answers 401/403/404/429 without reading the body, the socket closes instead of receiving the rest of it.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Connection', 'close');
        next();
      })
      .forRoutes({ path: UPLOAD_ROUTE, method: RequestMethod.POST });
  }

  /** Runs before AccessService syncs the permission table (onApplicationBootstrap). */
  onModuleInit(): void {
    this.permissions.register(catalogueManifest.permissions);
    this.flags.declare({ key: VIDEO_EMBEDS_FLAG, description: 'Race pages show YouTube and Vimeo videos (loaded only when a visitor presses play). Switch on only after the privacy policy names the video providers.', seedEnabled: false });
    this.media.register();
    // A stock movement may name the booking it held places for (task 5.5): no personal data, append-only, kept on erasure.
    this.entities.register({
      entityType: 'InventoryMovement', model: 'InventoryMovement', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
      handlers: { export: async () => [], anonymise: async () => undefined },
    });
  }
}
