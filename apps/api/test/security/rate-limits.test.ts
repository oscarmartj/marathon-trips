import { randomUUID } from 'node:crypto';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RacePageRateLimitGuard } from '../../src/modules/catalogue/race-page-rate-limit.guard';
import { AmendmentRateLimitGuard, DocumentRateLimitGuard } from '../../src/modules/customer-portal/rate-limit.guard';
import { ExportCheckRateLimitGuard, ExportFileRateLimitGuard } from '../../src/modules/organiser-exports/rate-limit.guard';
import { PanelSearchRateLimitGuard } from '../../src/modules/panel-search/rate-limit.guard';
import {
  AccountantExportRateLimitGuard, CheckoutRateLimitGuard, EmbeddedPaymentRateLimitGuard, PaymentAttemptRateLimitGuard, PaymentLinkRateLimitGuard,
  PaymentLinkStartRateLimitGuard, ProviderAccountRateLimitGuard,
} from '../../src/modules/payments/rate-limit.guard';
import { QuoteRateLimitGuard } from '../../src/modules/pricing/quote-rate-limit.guard';
import { CustomerExportRateLimitGuard, StaffExportRateLimitGuard } from '../../src/modules/privacy/rate-limit.guard';
import { ReportRunRateLimitGuard, VisitRateLimitGuard } from '../../src/modules/reports/rate-limit.guard';
import { UnknownAccountDelay } from '../../src/platform/auth/attempt-limiter';
import type { CustomerStepUpPolicy } from '../../src/platform/auth/customer-step-up.policy';
import { type AppConfig, loadConfig } from '../../src/platform/config/config';
import { ownsBookingReference, setOwnershipDb } from '../../src/modules/bookings/ownership';
import { ownsQuoteReference, setQuoteOwnershipDb } from '../../src/modules/crm/ownership';
import { ownsWaitlistEntry, setWaitlistOwnershipDb } from '../../src/modules/waitlist/ownership';
import type { PrismaService } from '../../src/platform/database/prisma.service';

/**
 * Task 23.6 (B): how many requests each limit lets through, and for how long it then refuses. The numbers are literals:
 * a test that loops "as many times as the constant says" still passes when the constant is raised. The guards are the
 * ones the routes use (`api-docs.test.ts` and the module tests hold which route has which).
 */
afterEach(() => { vi.useRealTimers(); });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Request {
  auth: { via: 'session'; userId: string; sessionId: string };
  ip: string;
  path: string;
  params: Record<string, string>;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
/** A different user and a different address every time, unless the row pins one of them. */
let n = 0;
function request(over: Partial<Request> & { user?: string } = {}): Request {
  n += 1;
  const { user, ...rest } = over;
  return {
    auth: { via: 'session', userId: user ?? `user-${n}`, sessionId: 's' }, ip: `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`, path: '/x',
    params: {}, headers: { 'x-mt-proxied': '1' }, body: {}, ...rest,
  };
}
const context = (req: Request) => ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;

async function allowed(guard: CanActivate, req: Request): Promise<boolean> {
  try {
    await guard.canActivate(context(req));
    return true;
  } catch (e) {
    expect((e as { status?: number }).status).toBe(429);
    return false;
  }
}

const noStepUp = { requireIfTwoFactor: async () => {} } as unknown as CustomerStepUpPolicy;
/** These two read their numbers from the configuration (their production defaults are asserted below). */
const configured = { PAYMENT_ATTEMPTS_PER_HOUR_PER_USER: 2, PAYMENT_ATTEMPTS_PER_HOUR_PER_IP: 3 } as AppConfig;
const sameUser = () => request({ user: 'one' });
const sameIp = () => request({ ip: '192.0.2.1' });

/** [what is limited, a new guard, a request that counts against that limit, how many pass, the window]. */
const LIMITS: Array<[string, () => CanActivate, () => Request, number, number]> = [
  ['public quotes, per address', () => new QuoteRateLimitGuard(), sameIp, 120, MINUTE],
  ['public race pages, per address', () => new RacePageRateLimitGuard(), sameIp, 60, MINUTE],
  ['race visit events, per address', () => new VisitRateLimitGuard(), sameIp, 60, MINUTE],
  ['report previews and runs, per staff member', () => new ReportRunRateLimitGuard(), sameUser, 120, MINUTE],
  ['panel search, per staff member', () => new PanelSearchRateLimitGuard(), sameUser, 60, MINUTE],
  ['panel search, per address', () => new PanelSearchRateLimitGuard(), sameIp, 120, MINUTE],
  ['customer data export, per customer', () => new CustomerExportRateLimitGuard(noStepUp), sameUser, 5, HOUR],
  ['customer data export, per address', () => new CustomerExportRateLimitGuard(noStepUp), sameIp, 30, HOUR],
  ['staff data export, per staff member', () => new StaffExportRateLimitGuard(), sameUser, 10, HOUR],
  ['document downloads, per customer', () => new DocumentRateLimitGuard(), sameUser, 60, HOUR],
  ['document downloads, per address', () => new DocumentRateLimitGuard(), sameIp, 600, HOUR],
  ['booking change previews, per customer', () => new AmendmentRateLimitGuard(), () => request({ user: 'one', path: '/x/preview' }), 30, 10 * MINUTE],
  ['booking changes, per customer', () => new AmendmentRateLimitGuard(), sameUser, 10, 10 * MINUTE],
  ['booking changes, per address', () => new AmendmentRateLimitGuard(), sameIp, 300, 10 * MINUTE],
  ['organiser files, per staff member', () => new ExportFileRateLimitGuard(), sameUser, 10, HOUR],
  ['organiser files, per address', () => new ExportFileRateLimitGuard(), sameIp, 100, HOUR],
  ['organiser checks, per staff member', () => new ExportCheckRateLimitGuard(), sameUser, 60, HOUR],
  ['terms and payment status, per customer', () => new CheckoutRateLimitGuard(), sameUser, 240, HOUR],
  ['terms and payment status, per address', () => new CheckoutRateLimitGuard(), sameIp, 1_200, HOUR],
  ['embedded payment page, per customer and booking', () => new EmbeddedPaymentRateLimitGuard(), () => request({ user: 'one', params: { reference: 'TR-1' } }), 30, 10 * MINUTE],
  ['embedded payment page, per address', () => new EmbeddedPaymentRateLimitGuard(), sameIp, 600, HOUR],
  ['payment link calls, per link', () => new PaymentLinkRateLimitGuard(), () => request({ body: { token: 'A'.repeat(43) } }), 60, HOUR],
  ['payment link calls, per address', () => new PaymentLinkRateLimitGuard(), () => request({ ip: '192.0.2.1', body: { token: `${n}`.padStart(43, 'B') } }), 300, HOUR],
  ['payment starts, per customer', () => new PaymentAttemptRateLimitGuard(configured), sameUser, 2, HOUR],
  ['payment starts, per address', () => new PaymentAttemptRateLimitGuard(configured), sameIp, 3, HOUR],
  ['payment starts through a link, per link', () => new PaymentLinkStartRateLimitGuard(configured), () => request({ body: { token: 'C'.repeat(43) } }), 2, HOUR],
  ['payment starts through a link, per address', () => new PaymentLinkStartRateLimitGuard(configured), () => request({ ip: '192.0.2.1', body: { token: `${n}`.padStart(43, 'D') } }), 3, HOUR],
  ['gateway account changes, per staff member', () => new ProviderAccountRateLimitGuard(), sameUser, 60, HOUR],
  ['accountant files, per staff member', () => new AccountantExportRateLimitGuard(), sameUser, 10, HOUR],
  ['accountant files, per address', () => new AccountantExportRateLimitGuard(), sameIp, 100, HOUR],
];

describe('in-memory request limits', () => {
  it.each(LIMITS)('%s', async (_name, make, req, max, windowMs) => {
    const t0 = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const guard = make();
    let passed = 0;
    for (let i = 0; i < max; i++) if (await allowed(guard, req())) passed += 1;
    expect(passed).toBe(max);
    expect(await allowed(guard, req())).toBe(false);
    vi.setSystemTime(t0 + windowMs - 1_000);
    expect(await allowed(guard, req())).toBe(false);
    vi.setSystemTime(t0 + windowMs + 1_000);
    expect(await allowed(guard, req())).toBe(true);
  });
});

describe('new addresses on the staff sign-in', () => {
  const HOW_MANY = (d: UnknownAccountDelay, client: (i: number) => string): number => {
    let i = 0;
    try {
      for (; i < 1_000; i++) d.reserve(`address-${i}`, client(i), 0);
    } catch {
      return i;
    }
    return i;
  };
  // docs/plans/0.3-auth-roles-audit.md and task 8.5 (S-06): 30 an hour per client, 300 per IPv6 /48.
  it('one client brings 30 an hour, and all the /64s of one site 300', () => {
    expect(HOW_MANY(new UnknownAccountDelay(), () => '203.0.113.7')).toBe(30);
    expect(HOW_MANY(new UnknownAccountDelay(), (i) => `2001:db8:1:${i.toString(16)}::/64`)).toBe(300);
  });
});

describe('the limits a deployment gets when it sets none', () => {
  // These are read from the environment, so the other tests choose their own. docs/plans/phase-0-architecture.md 4.1 and
  // the plan of the task that added each one.
  it('are these', () => {
    expect(loadConfig({ APP_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL })).toMatchObject({
      AUTH_RATE_LIMIT_PER_MINUTE: 10,
      AUTH_SIGN_IN_ATTEMPTS_PER_HOUR_PER_CLIENT: 30,
      API_KEY_RATE_LIMIT_PER_MINUTE: 120,
      API_KEY_FAILED_PER_MINUTE: 30,
      BOOKING_REQUESTS_PER_HOUR_PER_USER: 10,
      BOOKING_REQUESTS_PER_HOUR_PER_IP: 30,
      PAYMENT_ATTEMPTS_PER_HOUR_PER_USER: 10,
      PAYMENT_ATTEMPTS_PER_HOUR_PER_IP: 30,
      PAYMENT_WEBHOOKS_PER_MINUTE_PER_IP: 600,
      CARD_SUBMITS_PER_10_MIN_PER_IP: 10,
      CARD_AUTHENTICATED_PER_10_MIN_PER_IP: 20,
      CARD_DECLINES_PER_HOUR_PER_ACCOUNT: 20,
      MEDIA_UPLOADS_PER_10_MIN: 30,
    });
  });
});

// The caps on guessing someone else's record: after 30 misses in an hour, even the user's own record reads as not found.
const OWN = { booking: 'MT-000000', quote: 'QT-000000', waitlist: '00000000-0000-4000-8000-000000000001' };
/** Stands for the database: the only rows that exist are the three above. */
const db = { $queryRaw: async (_sql: unknown, ...values: unknown[]) => (Object.values(OWN).some((own) => values.includes(own)) ? [{ ok: 1 }] : []) } as unknown as PrismaService;

describe.each([
  ['booking references', setOwnershipDb, ownsBookingReference, 'reference', OWN.booking, 'MT-ZZZZZZ'],
  ['quote references', setQuoteOwnershipDb, ownsQuoteReference, 'reference', OWN.quote, 'QT-ZZZZZZ'],
  ['waiting list entries', setWaitlistOwnershipDb, ownsWaitlistEntry, 'id', OWN.waitlist, '00000000-0000-4000-8000-000000000002'],
] as const)('guessing %s', (_name, setDb, owns, param, own, other) => {
  it('stops at 30 misses in an hour, and starts again after the hour', async () => {
    setDb(db);
    const userId = randomUUID();
    const t0 = Date.now();
    const ask = (value: string, now = t0) => owns({ userId, params: { [param]: value } }, now);
    for (let i = 0; i < 29; i += 1) expect(await ask(other)).toBe(false);
    expect(await ask(own)).toBe(true);
    expect(await ask(other)).toBe(false);
    expect(await ask(own)).toBe(false);
    expect(await ask(own, t0 + 3_599_000)).toBe(false);
    expect(await ask(own, t0 + 3_601_000)).toBe(true);
  });
});
