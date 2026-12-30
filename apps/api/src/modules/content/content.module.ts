import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { PermissionRegistry } from '../../platform/access/permissions';
import { CommonModule } from '../../platform/common/common.module';
import { ContentAdminController } from './admin.controller';
import { ContentService } from './content.service';
import { contentManifest } from './manifest';
import { ContentPublicController } from './public.controller';
import { PublicContentService } from './public.service';
import { RedirectService } from './redirect.service';
import { SettingsService } from '../../platform/flags/flags.service';
import { SiteLocalesController } from './site-locales.controller';
import { SiteLocalesService, defineSiteLocalesSetting } from './site-locales.service';

@Module({
  imports: [CommonModule],
  controllers: [SiteLocalesController, ContentAdminController, ContentPublicController],
  providers: [ContentService, RedirectService, PublicContentService, SiteLocalesService],
  exports: [PublicContentService],
})
export class ContentModule implements OnModuleInit {
  constructor(
    @Inject(PermissionRegistry) private readonly permissions: PermissionRegistry,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  /** Runs before AccessService syncs the permission table (onApplicationBootstrap). */
  onModuleInit(): void {
    this.permissions.register(contentManifest.permissions);
    defineSiteLocalesSetting(this.settings);
  }
}
