import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import {
  TEMPLATE_CHANNELS, archiveCustomTemplateSchema, createCustomTemplateSchema, createTemplateSchema, listTemplatesQuerySchema, previewTemplateSchema, renameCustomTemplateSchema,
  templateStatusSchema, testSendTemplateSchema, updateTemplateSchema,
} from '@mt/shared';
import type { TemplateChannelValue } from '@mt/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { RequirePermission } from '../../platform/access/access.decorators';
import { AccessService } from '../../platform/access/access.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { actorOf } from '../../platform/access/actor';
import { notFound } from '../../platform/http/api-error';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { TEMPLATES_PERMISSIONS as P } from './manifest';
import { TemplatesService } from './templates.service';
import { CustomTemplatesService } from './custom-templates.service';
import { TemplateTestSendService } from './test-send';
import { contentDisposition } from '../../platform/http/content-disposition';

const uuid = () => new ParseUUIDPipe();
type In<T extends z.ZodType> = z.infer<T>;

/** An unknown channel in the path is a 404, so the generic routes never answer for something that is not a template. */
const channelOf = (c: string): TemplateChannelValue => {
  if (!(TEMPLATE_CHANNELS as readonly string[]).includes(c)) throw notFound('not_found', 'Not found');
  return c as TemplateChannelValue;
};

/**
 * The panel's template routes (task 5.4): emails and PDF documents share one set, told apart by the channel in the path.
 * Task 12.2: the `custom` routes come first, so the generic `:channel` routes never answer for them (Nest matches in order).
 */
@Controller('admin/templates')
export class TemplatesAdminController {
  constructor(
    @Inject(TemplatesService) private readonly templates: TemplatesService,
    @Inject(CustomTemplatesService) private readonly custom: CustomTemplatesService,
    @Inject(TemplateTestSendService) private readonly testSends: TemplateTestSendService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  @Get('definitions') @RequirePermission(P.read)
  async definitions() { return { items: await this.templates.definitions() }; }

  @Post('custom') @RequirePermission(P.manage)
  createCustom(@Body(new ZodPipe(createCustomTemplateSchema)) b: In<typeof createCustomTemplateSchema>, @Req() req: ApiRequest) { return this.custom.create(actorOf(req), b); }

  @Patch('custom/:id') @RequirePermission(P.manage)
  renameCustom(@Param('id', uuid()) id: string, @Body(new ZodPipe(renameCustomTemplateSchema)) b: In<typeof renameCustomTemplateSchema>, @Req() req: ApiRequest) { return this.custom.rename(actorOf(req), id, b); }

  @Post('custom/:id/archive') @HttpCode(200) @RequirePermission(P.manage)
  archiveCustom(@Param('id', uuid()) id: string, @Body(new ZodPipe(archiveCustomTemplateSchema)) b: In<typeof archiveCustomTemplateSchema>, @Req() req: ApiRequest) { return this.custom.archive(actorOf(req), id, b); }

  /**
   * Task 12.2: a [Test] copy of an email revision with sample data, to the signed-in staff member only. The body takes
   * nothing (a recipient in it is refused). Needs reading templates as well. In MAIL_MODE=catch an address outside the
   * development allow-list is suppressed by the mail guard, so the answer says queued, never sent.
   */
  @Post(':channel/:id/test-send') @HttpCode(200) @RequirePermission(P.testSend)
  async testSend(@Param('channel') channel: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(testSendTemplateSchema)) _b: In<typeof testSendTemplateSchema>, @Req() req: ApiRequest) {
    if (channelOf(channel) !== 'email') throw notFound('not_found', 'Not found');
    await this.access.assertPermission(this.prisma, req.auth, P.read);
    return this.testSends.send(actorOf(req), id);
  }

  @Get(':channel') @RequirePermission(P.read)
  list(@Param('channel') channel: string, @Query(new ZodPipe(listTemplatesQuerySchema)) q: In<typeof listTemplatesQuerySchema>) { return this.templates.list(channelOf(channel), q); }

  @Post(':channel') @RequirePermission(P.manage)
  create(@Param('channel') channel: string, @Body(new ZodPipe(createTemplateSchema)) b: In<typeof createTemplateSchema>, @Req() req: ApiRequest) { return this.templates.create(actorOf(req), channelOf(channel), b); }

  @Post(':channel/preview') @HttpCode(200) @RequirePermission(P.read)
  preview(@Param('channel') channel: string, @Body(new ZodPipe(previewTemplateSchema)) b: In<typeof previewTemplateSchema>) { return this.templates.previewWording(channelOf(channel), b); }

  @Get(':channel/:id') @RequirePermission(P.read)
  get(@Param('channel') channel: string, @Param('id', uuid()) id: string) { return this.templates.get(channelOf(channel), id); }

  @Patch(':channel/:id') @RequirePermission(P.manage)
  update(@Param('channel') channel: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(updateTemplateSchema)) b: In<typeof updateTemplateSchema>, @Req() req: ApiRequest) { return this.templates.update(actorOf(req), channelOf(channel), id, b); }

  @Get(':channel/:id/preview') @RequirePermission(P.read)
  previewSaved(@Param('channel') channel: string, @Param('id', uuid()) id: string) { return this.templates.previewSaved(channelOf(channel), id); }

  /** The saved document as a PDF with sample data. Documents only. */
  @Get(':channel/:id/pdf') @RequirePermission(P.read)
  async pdf(@Param('channel') channel: string, @Param('id', uuid()) id: string, @Res({ passthrough: true }) res: Response) {
    if (channelOf(channel) !== 'document') throw notFound('not_found', 'Not found');
    const pdf = await this.templates.previewPdf(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': contentDisposition('inline', 'preview.pdf'), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return new StreamableFile(pdf);
  }

  @Post(':channel/:id/activate') @HttpCode(200) @RequirePermission(P.publish)
  activate(@Param('channel') channel: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(templateStatusSchema)) b: In<typeof templateStatusSchema>, @Req() req: ApiRequest) { return this.templates.activate(actorOf(req), channelOf(channel), id, b); }

  @Post(':channel/:id/archive') @HttpCode(200) @RequirePermission(P.publish)
  archive(@Param('channel') channel: string, @Param('id', uuid()) id: string, @Body(new ZodPipe(templateStatusSchema)) b: In<typeof templateStatusSchema>, @Req() req: ApiRequest) { return this.templates.archive(actorOf(req), channelOf(channel), id, b); }
}
