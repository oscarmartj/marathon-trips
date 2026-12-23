import { Inject, Injectable } from '@nestjs/common';
import { gatewaySetupGuide } from '@mt/shared';
import type { GatewaySetupGuide } from '@mt/shared';
import { APP_CONFIG, PrismaService } from '../../../platform/database/prisma.service';
import type { AppConfig } from '../../../platform/config/config';
import { notFound } from '../../../platform/http/api-error';
import { BNPL_METHODS, STRIPE_BNPL_KEY } from '../adapters/stripe/bnpl';
import { connectionTestCurrent, creationBlockReason } from './account-rules';
import { liveBlockers, methodStatuses, setupSteps, signedEventView, signedEventsApply } from './account-setup';
import type { SignedEventView } from './account-setup';
import { ACCOUNT_VIEW_SELECT } from './accounts.service';
import { CollectionCoverageGuard } from './coverage-guard';
import { ProviderGateway } from './gateway';
import { testPaymentState } from './pay-readiness.service';
import { PaymentRouting } from './routing';
import { CHARGE_CURRENCIES } from './routing-rules';
import type { AdapterManifest } from './provider';

const bnplOf = (m: AdapterManifest) => (m.key === STRIPE_BNPL_KEY ? BNPL_METHODS : undefined);

/** The guide as the panel reads it: data only (the words live in the web's messages), never a secret or a pattern. */
function guideView(g: GatewaySetupGuide) {
  return {
    providerSteps: g.providerSteps, links: g.links, notes: g.notes, webhook: g.webhook,
    keyPermissions: g.keyPermissions ?? [], sandboxEnv: g.sandboxEnv,
  };
}

/**
 * The gateway setup wizard's reads (task 13.1a, plan docs/plans/13.1-gateway-connect-wizard.md, sections 2, 3, 5.2
 * and 6). Read-only: nothing here writes, calls a gateway, decrypts or selects a secret column (ACCOUNT_VIEW_SELECT is
 * the only account select), and no answer can move an account towards live mode.
 */
@Injectable()
export class AccountSetupService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PaymentRouting) private readonly routing: PaymentRouting,
    @Inject(CollectionCoverageGuard) private readonly coverage: CollectionCoverageGuard,
  ) {}

  /** Task 20.2: whether routing offers this account to a customer of a sales country, in one of its adapter's currencies. */
  private async offered(id: string, m: AdapterManifest | undefined): Promise<boolean> {
    if (!m) return false;
    const countries = await this.coverage.salesCountries();
    for (const currency of m.currencies.filter((c) => CHARGE_CURRENCIES.includes(c))) {
      const pairs = await this.routing.coverageAccounts(this.prisma, { countries, currency });
      if (pairs.some((p) => p.accountIds.includes(id))) return true;
    }
    return false;
  }

  /** One entry per registered adapter, with its guide (null if it has none), its methods and why it cannot go live here. */
  guides() {
    return this.gateway.registry.all().map(({ manifest: m }) => {
      const guide = gatewaySetupGuide(m.key);
      const blocked = creationBlockReason(m, 'test', this.config.APP_ENV);
      return {
        adapterKey: m.key, displayName: m.displayName, status: m.status, testOnly: m.testOnly,
        creatable: blocked === null, creatableReason: blocked, mode: 'test' as const,
        credentialFields: m.account.fields.map((f) => ({ key: f.key, label: f.label, ...(f.optional ? { optional: true as const } : {}) })),
        webhookSecret: m.account.webhookSecret.source,
        guide: guide ? guideView(guide) : null,
        methods: methodStatuses({ manifest: m, guide, bnpl: bnplOf(m) }),
        liveBlockers: liveBlockers(m, this.config.APP_ENV),
      };
    });
  }

  /** Where one account stands (plan 13.1, section 6). Derived on every read; nothing is stored. */
  async setup(id: string) {
    const row = await this.prisma.providerAccount.findUnique({ where: { id }, select: ACCOUNT_VIEW_SELECT });
    if (!row) throw notFound('provider_account_not_found', 'Payment account not found');
    const m = this.gateway.registry.get(row.adapterKey)?.manifest;
    const guide = gatewaySetupGuide(row.adapterKey);
    const env = this.config.APP_ENV;
    const current = connectionTestCurrent(row);
    let signedEvents: SignedEventView | null = null;
    if (signedEventsApply(m, guide)) {
      // Step (a) of plan 13.1, 5.2: everything counts from the last credential change, the API key alone included.
      const since = row.credentialsChangedAt;
      const [seen, bad] = await Promise.all([
        this.prisma.webhookEvent.groupBy({ by: ['type'], where: { providerAccountId: id, receivedAt: { gte: since } }, _max: { receivedAt: true } }),
        this.prisma.webhookRejection.findFirst({ where: { providerAccountId: id, reason: 'bad_signature', receivedAt: { gte: since } }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
      ]);
      const events = guide?.webhook.kind === 'entered' ? guide.webhook.events : [];
      signedEvents = signedEventView(events, { seen: seen.map((s) => ({ type: s.type, at: s._max.receivedAt! })), lastBadSignatureAt: bad?.receivedAt ?? null });
    }
    const [rules, manualConfigs] = await Promise.all([
      this.prisma.routingRule.findMany({ where: { providerAccountId: id }, select: { method: true, enabled: true } }),
      this.prisma.paymentMethodConfig.findMany({ select: { method: true, enabled: true } }),
    ]);
    const offered = await this.offered(id, m);
    const offer = { offered, hasRules: rules.length > 0, hasEnabledRule: rules.some((r) => r.enabled) };
    const testPayment = m && m.key !== 'manual' ? await testPaymentState(this.prisma, id, row.credentialsChangedAt) : undefined;
    const steps = setupSteps({
      manifest: m, guide, env, signedEvents, offer, testPayment,
      account: { status: row.status, pauseReasonCode: row.pauseReasonCode, lastConnectionTestResult: row.lastConnectionTestResult, connectionTestCurrent: current, webhookSecretSet: row.webhookKeyVersion !== null },
    });
    return {
      accountId: row.id, adapterKey: row.adapterKey, displayName: row.displayName, mode: row.mode, status: row.status, version: row.version,
      adapterStatus: m?.status ?? 'unknown', guideAvailable: !!guide,
      connectionTest: { result: row.lastConnectionTestResult, at: row.lastConnectionTestAt, current },
      steps,
      signedEvents,
      methods: m ? methodStatuses({ manifest: m, guide, rules, manualConfigs, bnpl: bnplOf(m) }) : [],
      live: { eligible: false as const, blockers: liveBlockers(m, env) },
      sandboxEnv: guide?.sandboxEnv ?? [],
    };
  }
}
