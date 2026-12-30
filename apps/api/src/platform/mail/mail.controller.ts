import { Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { RequirePermission } from '../access/access.decorators';
import { actorOf } from '../access/actor';
import { PERMISSIONS } from '../access/permissions';
import type { ApiRequest } from '../http/request-context';
import { MailAdminService } from './mail-admin.service';

/** Task 24.2: emails that did not go out. Staff with platform.mail.resend. */
@Controller('admin/mail')
export class MailAdminController {
  constructor(@Inject(MailAdminService) private readonly mail: MailAdminService) {}

  @Get('failed')
  @RequirePermission(PERMISSIONS.mailResend)
  failed() {
    return this.mail.failed();
  }

  @Post(':id/resend')
  @HttpCode(200)
  @RequirePermission(PERMISSIONS.mailResend)
  resend(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: ApiRequest) {
    return this.mail.resend(actorOf(req), id);
  }
}
