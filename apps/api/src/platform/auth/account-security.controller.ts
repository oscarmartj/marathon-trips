import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { twoFactorConfirmSchema } from '@mt/shared';
import type { Response } from 'express';
import { OwnedBy } from '../access/access.decorators';
import { sessionOf } from '../access/actor';
import { RequiresFlag } from '../flags/requires-flag.guard';
import { FLAGS } from '../flags/flag-registry';
import { AuthRateLimit } from '../http/rate-limit.guard';
import type { ApiRequest } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { setCookie } from './cookies';
import { CustomerTwoFactorService } from './customer-two-factor.service';
import { SessionListService, ownsSession } from './session-list.service';
import { SessionService } from './session.service';

/**
 * Task 10.3: the customer's security page (plan 5.3, 5.4): two-step verification and the list of sessions. The server
 * decides every step-up; the web page only asks for what the answer says is missing.
 */
@Controller('account')
export class AccountSecurityController {
  constructor(
    @Inject(CustomerTwoFactorService) private readonly twoFactor: CustomerTwoFactorService,
    @Inject(SessionListService) private readonly sessionList: SessionListService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  @Get('security')
  @OwnedBy({ kind: 'customer', resource: 'self' })
  security(@Req() req: ApiRequest) {
    return this.twoFactor.view(sessionOf(req));
  }

  @Post('security/two-factor/setup')
  @HttpCode(200)
  @OwnedBy({ kind: 'customer', resource: 'self' })
  @RequiresFlag(FLAGS.customerTwoFactor)
  setup(@Req() req: ApiRequest) {
    return this.twoFactor.setup(sessionOf(req));
  }

  @Post('security/two-factor/confirm')
  @HttpCode(200)
  @OwnedBy({ kind: 'customer', resource: 'self' })
  @AuthRateLimit()
  async confirm(@Body(new ZodPipe(twoFactorConfirmSchema)) body: { code: string }, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const r = await this.twoFactor.confirm(sessionOf(req), body.code, req.requestId);
    setCookie(res, 'customer', this.sessions.secureCookies, r.session.token, r.session.maxAgeSeconds);
    return { recoveryCodes: r.recoveryCodes };
  }

  @Post('security/two-factor/disable')
  @HttpCode(200)
  @OwnedBy({ kind: 'customer', resource: 'self' })
  async disable(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const r = await this.twoFactor.disable(sessionOf(req), req.requestId);
    if (r.session) setCookie(res, 'customer', this.sessions.secureCookies, r.session.token, r.session.maxAgeSeconds);
    return { disabled: r.disabled };
  }

  @Get('sessions')
  @OwnedBy({ kind: 'customer', resource: 'self' })
  list(@Req() req: ApiRequest) {
    return this.sessionList.list(sessionOf(req));
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @OwnedBy({ kind: 'customer', resource: 'self' })
  revokeOthers(@Req() req: ApiRequest) {
    return this.sessionList.revokeOthers(sessionOf(req), req.requestId);
  }

  @Post('sessions/:sessionId/revoke')
  @HttpCode(200)
  @OwnedBy({ kind: 'customer', resource: 'session', fixture: 'customer-session', owns: (ctx) => ownsSession(ctx) })
  revokeOne(@Param('sessionId') sessionId: string, @Req() req: ApiRequest) {
    return this.sessionList.revokeOne(sessionOf(req), sessionId, req.requestId);
  }
}
