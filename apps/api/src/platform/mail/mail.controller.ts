import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../access/access.decorators';
import { actorOf } from '../access/actor';
import { PERMISSIONS } from '../access/permissions';
import type { ApiRequest } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { MailAdminService } from './mail-admin.service';
import { FAILURE_REASONS } from './mail.service';

const failedQuerySchema = z.strictObject({
  reason: z.enum(FAILURE_REASONS).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

/** Task 24.13: staff accept that an email from before a restore may be delivered a second time. */
const resendSchema = z.strictObject({ confirmBeforeRestore: z.boolean().optional() }).optional();

/** Task 24.2: emails that did not go out. Staff with platform.mail.resend. */
@Controller('admin/mail')
export class MailAdminController {
  constructor(@Inject(MailAdminService) private readonly mail: MailAdminService) {}

  @Get('failed')
  @RequirePermission(PERMISSIONS.mailResend)
  failed(@Query(new ZodPipe(failedQuerySchema)) q: z.infer<typeof failedQuerySchema>) {
    return this.mail.failed(q);
  }

  @Post(':id/resend')
  @HttpCode(200)
  @RequirePermission(PERMISSIONS.mailResend)
  resend(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(resendSchema)) body: z.infer<typeof resendSchema>, @Req() req: ApiRequest) {
    return this.mail.resend(actorOf(req), id, body?.confirmBeforeRestore === true);
  }
}
