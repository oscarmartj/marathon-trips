import { Inject, Injectable } from '@nestjs/common';
import type { PayReadinessView } from '@mt/shared';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../platform/database/prisma.service';
import { MANUAL_KEY } from '../adapters/manual/manual';
import { COVERAGE_CURRENCY, CollectionCoverageGuard } from './coverage-guard';
import { ProviderGateway } from './gateway';
import { ManualMethodsService } from './manual-methods.service';
import { payReadiness } from './pay-readiness';
import { credentialsRejected } from './routing-rules';
import { PaymentRouting } from './routing';
import { TermsService } from './terms.service';

type Db = Prisma.TransactionClient | PrismaService;

/** Columns read for "Can customers pay?": the public ones of ACCOUNT_PUBLIC_SELECT plus the name and the change time. Never a secret. */
const READINESS_ACCOUNT_SELECT = { id: true, adapterKey: true, mode: true, status: true, displayName: true, credentialsChangedAt: true } as const;

export type TestPaymentState = 'done' | 'none' | 'before_change';

/**
 * Task 20.2 (plan 20.2, section 3): whether a test payment really succeeded on this account with its current credentials:
 * created and succeeded at or after `credentialsChangedAt` (all three are database clocks). A signed event alone never
 * counts, nor one the gateway collected for another amount or currency than we asked (task 22.2): that is a failure of the
 * account, not proof that it works. `before_change`: one succeeded before the last change only (the account took payments, then its details changed).
 */
export async function testPaymentState(db: Db, accountId: string, since: Date): Promise<TestPaymentState> {
  const base = { providerAccountId: accountId, mode: 'test' as const, status: 'succeeded' as const, mismatch: { is: null } };
  const now = await db.payment.findFirst({ where: { ...base, createdAt: { gte: since }, succeededAt: { gte: since } }, select: { id: true } });
  if (now) return 'done';
  const before = await db.payment.findFirst({ where: base, select: { id: true } });
  return before ? 'before_change' : 'none';
}

/**
 * "Can customers pay?" (task 20.2): the one read behind the go-live checklist's payments line, the Today line and the
 * gateways page. Plain reads, outside any transaction and without locks, as the checklist of 19.5. No amount, no secret.
 */
@Injectable()
export class PayReadinessService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PaymentRouting) private readonly routing: PaymentRouting,
    @Inject(CollectionCoverageGuard) private readonly coverageGuard: CollectionCoverageGuard,
    @Inject(TermsService) private readonly terms: TermsService,
    @Inject(ManualMethodsService) private readonly manual: ManualMethodsService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
  ) {}

  async view(db: Db = this.prisma, currency: string = COVERAGE_CURRENCY): Promise<PayReadinessView> {
    const salesCountries = await this.coverageGuard.salesCountries();
    // Task 22.2: health is transient and does not count here (task 20.2), except credentials the gateway refuses: those
    // stay refused until someone changes them, so the account offers customers nothing.
    const health = await db.providerAccountHealth.findMany({ select: { providerAccountId: true, openUntil: true } });
    const rejected = new Set(health.filter(credentialsRejected).map((h) => h.providerAccountId));
    const coverage = await this.routing.coverageAccounts(db, { countries: salesCountries, currency }, [...rejected]);
    const rows = await db.providerAccount.findMany({ where: { status: { in: ['active', 'paused'] } }, select: READINESS_ACCOUNT_SELECT, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const enabled = new Set((await db.routingRule.findMany({ where: { enabled: true, providerAccountId: { in: rows.map((r) => r.id) } }, select: { providerAccountId: true }, distinct: ['providerAccountId'] })).map((r) => r.providerAccountId));
    const offered = new Set(coverage.flatMap((c) => c.accountIds));
    const accounts = [];
    for (const r of rows) {
      const asked = offered.has(r.id) && r.adapterKey !== MANUAL_KEY;
      accounts.push({
        id: r.id, adapterKey: r.adapterKey, displayName: r.displayName, mode: r.mode, status: r.status, hasEnabledRule: enabled.has(r.id), credentialsRejected: rejected.has(r.id),
        testPaymentSucceeded: asked ? (await testPaymentState(db, r.id, r.credentialsChangedAt)) === 'done' : false,
      });
    }
    // An account offered to customers but no longer active or paused cannot exist (route needs `active`); allAccountsTest
    // still looks at every account, retired ones included.
    const anyLive = (await db.providerAccount.count({ where: { mode: 'live' } })) > 0;
    const view = payReadiness({
      currency, environmentMode: this.gateway.mode, salesCountries, coverage, accounts, manualKey: MANUAL_KEY,
      termsPublished: (await this.terms.current(db)) !== null, manual: await this.manual.setupState(db),
    });
    return { ...view, allAccountsTest: !anyLive };
  }
}
