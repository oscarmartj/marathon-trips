import { looksLikeToken, tokenHash } from '../../platform/auth/tokens';
import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG } from '../../platform/database/prisma.service';
import { WindowLimiter } from '../../platform/auth/attempt-limiter';
import { tooManyRequests } from '../../platform/http/api-error';
import type { ApiRequest } from '../../platform/http/request-context';

/** Payment starts per hour, per customer user and per IP (plan 3.1, section 7), in memory like the other limits. */
@Injectable()
export class PaymentAttemptRateLimitGuard implements CanActivate {
  private readonly perUser: WindowLimiter;
  private readonly perIp: WindowLimiter;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.perUser = new WindowLimiter(config.PAYMENT_ATTEMPTS_PER_HOUR_PER_USER, 3_600_000);
    this.perIp = new WindowLimiter(config.PAYMENT_ATTEMPTS_PER_HOUR_PER_IP, 3_600_000);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`payment-start:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    if (!this.perUser.allow(`payment-start:user:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(3600);
    return true;
  }
}

/**
 * Terms acceptance and "where is my payment" calls per hour, per customer user and per IP. Generous: the return page asks a
 * few times while a payment settles (task 3.5, plan section 3). In memory, like the other limits.
 */
@Injectable()
export class CheckoutRateLimitGuard implements CanActivate {
  private readonly perUser = new WindowLimiter(240, 3_600_000);
  private readonly perIp = new WindowLimiter(1_200, 3_600_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`checkout:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    if (!this.perUser.allow(`checkout:user:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(3600);
    return true;
  }
}

/**
 * Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 3): the embedded page's read, which may create the
 * gateway object and reads the gateway each time. Per customer and booking (10 minutes) and per IP, apart from the
 * return page's polling so neither starves the other. In memory, like the other limits.
 */
@Injectable()
export class EmbeddedPaymentRateLimitGuard implements CanActivate {
  private readonly perBooking = new WindowLimiter(30, 600_000);
  private readonly perIp = new WindowLimiter(600, 3_600_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`embedded:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    const reference = typeof req.params?.reference === 'string' ? req.params.reference.slice(0, 40) : 'none';
    if (!this.perBooking.allow(`embedded:user:${req.auth?.userId ?? 'none'}:${reference}`)) throw tooManyRequests(600);
    return true;
  }
}

/**
 * Payment link calls (task 5.1): per IP, and per token so one leaked link cannot be hammered from many addresses. The
 * token is only hashed here, never kept or logged. In memory, like the other limits.
 */
@Injectable()
export class PaymentLinkRateLimitGuard implements CanActivate {
  private readonly perIp = new WindowLimiter(300, 3_600_000);
  private readonly perToken = new WindowLimiter(60, 3_600_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`payment-link:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    const token = (req.body as { token?: unknown } | undefined)?.token;
    const key = looksLikeToken(token) ? tokenHash(token) : 'malformed';
    if (!this.perToken.allow(`payment-link:token:${key}`)) throw tooManyRequests(3600);
    return true;
  }
}

/**
 * Payment starts through a link (task 5.1, review round 2): the same hourly limits as a signed-in customer's starts
 * (plan 3.1, section 7), per IP and per link token in place of the user, so one link holder cannot drive the gateway.
 */
@Injectable()
export class PaymentLinkStartRateLimitGuard implements CanActivate {
  private readonly perToken: WindowLimiter;
  private readonly perIp: WindowLimiter;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.perToken = new WindowLimiter(config.PAYMENT_ATTEMPTS_PER_HOUR_PER_USER, 3_600_000);
    this.perIp = new WindowLimiter(config.PAYMENT_ATTEMPTS_PER_HOUR_PER_IP, 3_600_000);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`payment-link-start:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    const token = (req.body as { token?: unknown } | undefined)?.token;
    if (!this.perToken.allow(`payment-link-start:token:${looksLikeToken(token) ? tokenHash(token) : 'malformed'}`)) throw tooManyRequests(3600);
    return true;
  }
}

/**
 * Gateway account changes and connection tests per staff user (task 4.1, plan 15.9): each one may call a gateway, so a
 * stuck button or a script cannot hammer it. In memory, like the other limits.
 */
@Injectable()
export class ProviderAccountRateLimitGuard implements CanActivate {
  private readonly perUser = new WindowLimiter(60, 3_600_000);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perUser.allow(`provider-account:user:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(3600);
    return true;
  }
}

/** Task 6.6: accountant files per hour, per staff user and per IP. In memory, like the other limits. */
@Injectable()
export class AccountantExportRateLimitGuard implements CanActivate {
  private perUser = new WindowLimiter(10, 3_600_000);
  private perIp = new WindowLimiter(100, 3_600_000);

  /** For tests: forget every count. */
  reset(): void {
    this.perUser = new WindowLimiter(10, 3_600_000);
    this.perIp = new WindowLimiter(100, 3_600_000);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    if (!this.perIp.allow(`accountant-export:ip:${req.ip ?? 'unknown'}`)) throw tooManyRequests(3600);
    if (!this.perUser.allow(`accountant-export:user:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(3600);
    return true;
  }
}
