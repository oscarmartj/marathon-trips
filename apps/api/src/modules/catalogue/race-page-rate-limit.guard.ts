import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { WindowLimiter } from '../../platform/auth/attempt-limiter';
import { PROXIED_HEADER, rateLimitKey } from '../../platform/http/client-ip-watch';
import { tooManyRequests } from '../../platform/http/api-error';

/** Race pages per client address and minute through the web's /api proxy (task 17.4, code review round 1). */
export const PUBLIC_RACE_PAGES_PER_MINUTE = 60;

/**
 * Each read of a race page prices its open packages with the engine (task 17.4), so visitors are limited per address.
 * Only requests the web proxy marks as coming from a visitor (`x-mt-proxied`, set when the hosting proxy's
 * X-Forwarded-For arrives; WEB_TRUSTED_PROXY_HOPS ≥ 1 in production) are counted, keyed by Express's req.ip (the
 * forwarded client address, TRUST_PROXY) per IPv4 address or IPv6 /64 (rateLimitKey, task 8.5). The web server's own server-side reads (ISR regeneration, sitemap, structured
 * data) carry no such mark and all share the web container's address: they are not limited, or one busy regeneration
 * would lock every race page. A visitor cannot drop the mark: the proxy sets it itself and never forwards it. In memory,
 * like the other limiters (one API instance, plan 0.3).
 */
@Injectable()
export class RacePageRateLimitGuard implements CanActivate {
  private readonly limiter = new WindowLimiter(PUBLIC_RACE_PAGES_PER_MINUTE, 60_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.headers[PROXIED_HEADER] !== '1') return true;
    if (!this.limiter.allow(`race-page:${rateLimitKey(req.ip)}`)) throw tooManyRequests(60);
    return true;
  }
}
