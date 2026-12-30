import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { contentListQuerySchema, contentStatusSchema, createRedirectSchema, legalReviewSchema, pendingChangeReadSchema, pendingChangeSchema, publishPendingChangeSchema, updateRedirectSchema } from '@mt/shared';
import type { ContentKind } from '@mt/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../platform/access/access.decorators';
import { actorOf } from '../../platform/access/actor';
import { notFound } from '../../platform/http/api-error';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { ContentService } from './content.service';
import { KINDS, isContentKind } from './kinds';
import { CONTENT_PERMISSIONS as P } from './manifest';
import { RedirectService } from './redirect.service';

const uuid = () => new ParseUUIDPipe();
type In<T extends z.ZodType> = z.infer<T>;

/** An unknown kind in the path is a 404, so the generic routes never answer for something that is not content. */
const kindOf = (k: string): ContentKind => {
  if (!isContentKind(k)) throw notFound('not_found', 'Not found');
  return k;
};

/**
 * The panel's content routes. Pages, guides, FAQs, banners, menu items and images share one set of routes
 * (`/admin/content/:kind`), each body checked against that kind's shared schema; redirects have their own routes
 * because they have their own permission.
 */
@Controller('admin/content')
export class ContentAdminController {
  constructor(
    @Inject(ContentService) private readonly content: ContentService,
    @Inject(RedirectService) private readonly redirects: RedirectService,
  ) {}

  /** One row as the panel gets it, with what the person asking may do with it (task 22.3). */
  private async answer(req: ApiRequest, kind: ContentKind, row: Promise<unknown>) {
    return (await this.content.forStaff(req.auth!, kind, [(await row) as never])).items[0];
  }

  // ---- Redirects (fixed path first, so it is not read as a kind) ----
  @Get('redirects') @RequirePermission(P.contentRead)
  listRedirects(@Req() req: ApiRequest) { return this.redirects.list(req.auth!); }

  @Post('redirects') @RequirePermission(P.redirectManage)
  createRedirect(@Body(new ZodPipe(createRedirectSchema)) b: In<typeof createRedirectSchema>, @Req() req: ApiRequest) { return this.redirects.create(actorOf(req), req.auth, b); }

  @Get('redirects/:id') @RequirePermission(P.contentRead)
  getRedirect(@Param('id', uuid()) id: string) { return this.redirects.get(id); }

  @Patch('redirects/:id') @RequirePermission(P.redirectManage)
  updateRedirect(@Param('id', uuid()) id: string, @Body(new ZodPipe(updateRedirectSchema)) b: In<typeof updateRedirectSchema>, @Req() req: ApiRequest) { return this.redirects.update(actorOf(req), req.auth, id, b); }

  @Delete('redirects/:id') @HttpCode(204) @RequirePermission(P.redirectManage)
  async removeRedirect(@Param('id', uuid()) id: string, @Req() req: ApiRequest) { await this.redirects.remove(actorOf(req), req.auth, id); }

  // ---- Legal review ----
  @Post('pages/:id/legal-review') @HttpCode(200) @RequirePermission(P.legalReview)
  legalReview(@Param('id', uuid()) id: string, @Body(new ZodPipe(legalReviewSchema)) b: In<typeof legalReviewSchema>, @Req() req: ApiRequest) { return this.answer(req, 'pages', this.content.setLegalReview(actorOf(req), id, b)); }

  // ---- Pages, guides, FAQs, banners, menu items and images ----
  @Get(':kind') @RequirePermission(P.contentRead)
  async list(@Param('kind') kind: string, @Query(new ZodPipe(contentListQuerySchema)) q: In<typeof contentListQuerySchema>, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    const page = await this.content.list(k, q);
    return { ...page, ...(await this.content.forStaff(req.auth!, k, page.items as never)) };
  }

  @Post(':kind') @RequirePermission(P.contentManage)
  create(@Param('kind') kind: string, @Body() body: unknown, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.create(actorOf(req), k, KINDS[k].create.parse(body ?? {}) as Record<string, unknown>));
  }

  @Get(':kind/:id') @RequirePermission(P.contentRead)
  get(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.get(k, id));
  }

  @Patch(':kind/:id') @RequirePermission(P.contentManage)
  update(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Body() body: unknown, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.update(actorOf(req), req.auth, k, id, KINDS[k].update.parse(body ?? {}) as Record<string, unknown>));
  }

  // A change to something published, waiting for someone who may publish it (task 22.3).
  @Put(':kind/:id/pending') @RequirePermission(P.contentManage)
  saveChange(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(pendingChangeSchema)) b: In<typeof pendingChangeSchema>, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.saveChange(actorOf(req), k, id, b));
  }

  @Post(':kind/:id/pending/publish') @HttpCode(200) @RequirePermission(P.contentPublish)
  publishChange(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(publishPendingChangeSchema)) b: In<typeof publishPendingChangeSchema>, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.publishChange(actorOf(req), req.auth, k, id, b));
  }

  @Delete(':kind/:id/pending') @HttpCode(204) @RequirePermission(P.contentManage)
  async discardChange(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Query(new ZodPipe(pendingChangeReadSchema)) q: In<typeof pendingChangeReadSchema>, @Req() req: ApiRequest) { await this.content.discardChange(actorOf(req), kindOf(kind), id, q); }

  @Post(':kind/:id/status') @HttpCode(200) @RequirePermission(P.contentPublish)
  status(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(contentStatusSchema)) b: In<typeof contentStatusSchema>, @Req() req: ApiRequest) {
    const k = kindOf(kind);
    return this.answer(req, k, this.content.setStatus(actorOf(req), req.auth, k, id, b));
  }

  @Delete(':kind/:id') @HttpCode(204) @RequirePermission(P.contentManage)
  async remove(@Param('kind') kind: string, @Param('id', uuid()) id: string, @Req() req: ApiRequest) { await this.content.remove(actorOf(req), req.auth, kindOf(kind), id); }
}
