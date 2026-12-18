import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WindowLimiter } from '../../platform/auth/attempt-limiter';
import { tooManyRequests } from '../../platform/http/api-error';
import { rateLimitKey } from '../../platform/http/client-ip-watch';
import type { ApiRequest } from '../../platform/http/request-context';

/** Searches per staff user and minute. The panel asks at most once per pause in typing (300 ms), from two characters. */
export const PANEL_SEARCHES_PER_MINUTE_PER_USER = 60;
/** Searches per client address (IPv4 address or IPv6 /64) and minute, for several people behind one office address. */
export const PANEL_SEARCHES_PER_MINUTE_PER_IP = 120;

/** In memory, like the other limiters (one API instance, plan 0.3). Runs after the access guard, so req.auth is set. */
@Injectable()
export class PanelSearchRateLimitGuard implements CanActivate {
  private readonly perUser = new WindowLimiter(PANEL_SEARCHES_PER_MINUTE_PER_USER, 60_000);
  private readonly perIp = new WindowLimiter(PANEL_SEARCHES_PER_MINUTE_PER_IP, 60_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`panel-search:ip:${rateLimitKey(req.ip)}`)) throw tooManyRequests(60);
    if (!this.perUser.allow(`panel-search:user:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(60);
    return true;
  }
}
