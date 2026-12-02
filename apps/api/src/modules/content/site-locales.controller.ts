import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common';
import { updateSiteLocalesSchema, type UpdateSiteLocales } from '@mt/shared';
import { RequirePermission } from '../../platform/access/access.decorators';
import { actorOf } from '../../platform/access/actor';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { CONTENT_PERMISSIONS as P } from './manifest';
import { SiteLocalesService } from './site-locales.service';

/**
 * Task 12.1: the panel's language switch. Not under `admin/content/`, where `@Get(':kind')` would answer first, and not a
 * generic setting (`admin/settings/:key` needs no step-up). Reading needs content.content.read; changing needs
 * content.locale.manage, which requires step-up and is never an API key scope.
 */
@Controller('admin/site-locales')
export class SiteLocalesController {
  constructor(@Inject(SiteLocalesService) private readonly locales: SiteLocalesService) {}

  @Get() @RequirePermission(P.contentRead)
  view(@Req() req: ApiRequest) { return this.locales.adminView(req.auth!); }

  @Put() @RequirePermission(P.localeManage)
  update(@Body(new ZodPipe(updateSiteLocalesSchema)) b: UpdateSiteLocales, @Req() req: ApiRequest) { return this.locales.update(actorOf(req), b); }
}
