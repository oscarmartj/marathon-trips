import { Inject, Injectable } from '@nestjs/common';
import { DASHBOARD_NEEDS_DAYS, DASHBOARD_NEEDS_PERMISSIONS, payReadinessWithoutNames } from '@mt/shared';
import type { DashboardEmailTrouble, DashboardNeedsPart, DashboardNeedsYou } from '@mt/shared';
import type { AuthContext } from '../../platform/access/auth-context';
import { AccessService } from '../../platform/access/access.service';
import { forbidden } from '../../platform/http/api-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { FeatureFlagService } from '../../platform/flags/flags.service';
import { todayInBrisbane } from '../bookings';
import { SELLING_EDITION, packageVisibility } from '../catalogue';
import { KeyDatesService } from '../keydates';
import { PayReadinessService, TermsService } from '../payments';
import { pricesDraftDiffers } from '../pricing';

/** The currency the "nobody can pay" warning watches, as the payment warnings and the go-live checklist do. */
const COVERAGE_CURRENCY = 'AUD';
/** Drafts whose unpublished price changes are compared at most, the most recent first (each comparison reads a few rows). */
const PRICE_CHECK_LIMIT = 20;
const PRICE_CHECK_PARALLEL = 5;
const STUCK_EMAIL_MINUTES = 15;
const RECENT_EMAIL_DAYS = 14;
const EMAIL_TROUBLE_LIST = 10;
/** Packages read to find the first hidden one and confirm the rule; beyond it the count is exact from a count query. */
const HIDDEN_PACKAGE_READ = 200;
const OFFER_SOON_HOURS = 48;
/** Modules that can be switched off: their parts are left out while off, as the menu hides their links. */
const MODULE_OF: Partial<Record<DashboardNeedsPart, string>> = { keyDates: 'keydates', supplierPayments: 'suppliers' };

const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const plusDays = (iso: string, n: number): Date => new Date(day(iso).getTime() + n * 86_400_000);

/**
 * Task 19.8 (plan docs/plans/19.8.md): what the start page's "Needs you" list adds to `GET /admin/dashboard`. One bounded,
 * read-only count per source, built only when the caller holds the permission that reads that source (and its module is
 * on): a part the caller may not read is never queried, so the answer says nothing about it, not even a zero. Counts only,
 * no names, amounts or addresses, and nothing is written or audited.
 */
@Injectable()
export class NeedsYouService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
    @Inject(TermsService) private readonly terms: TermsService,
    @Inject(PayReadinessService) private readonly readiness: PayReadinessService,
    @Inject(KeyDatesService) private readonly keyDates: KeyDatesService,
  ) {}

  /** The window of "in trouble": failed within the last 14 days, or queued for over 15 minutes (and under 14 days). Statuses, not age, decide. */
  private emailWindow(now: Date): { since: Date; stuckBefore: Date } {
    return { since: new Date(now.getTime() - RECENT_EMAIL_DAYS * 86_400_000), stuckBefore: new Date(now.getTime() - STUCK_EMAIL_MINUTES * 60_000) };
  }

  /**
   * The customers whose emails are failed or stuck (the same rule as the count), newest trouble first, at most
   * EMAIL_TROUBLE_LIST, by name. Needs the permission that reads customers; it is the list behind the "emails" line.
   */
  async emailTrouble(auth: AuthContext, now: Date = new Date()): Promise<DashboardEmailTrouble> {
    const eff = await this.access.effectiveFor(this.prisma, auth);
    if (!DASHBOARD_NEEDS_PERMISSIONS.emails.every((key) => eff.keys.has(key))) throw forbidden('permission_denied', 'You do not have permission to see customers');
    const { since, stuckBefore } = this.emailWindow(now);
    const rows = await this.prisma.$queryRaw<Array<{ id: string; givenName: string; familyName: string; failed: number; stuck: number }>>`
      SELECT c.id, c."givenName", c."familyName",
             (count(*) FILTER (WHERE e.status = 'failed'))::int AS failed, (count(*) FILTER (WHERE e.status = 'queued'))::int AS stuck
      FROM outbound_emails e JOIN customers c ON c.id = e."customerId" AND c."deletedAt" IS NULL AND c."anonymisedAt" IS NULL
      WHERE e."createdAt" > ${since} AND (e.status = 'failed' OR (e.status = 'queued' AND e."createdAt" < ${stuckBefore}))
      GROUP BY c.id, c."givenName", c."familyName"
      ORDER BY max(e."createdAt") DESC, c.id LIMIT ${EMAIL_TROUBLE_LIST + 1}`;
    return {
      generatedAt: now.toISOString(),
      items: rows.slice(0, EMAIL_TROUBLE_LIST).map((r) => ({ customerId: r.id, name: `${r.givenName} ${r.familyName}`.trim(), failed: r.failed, stuckQueued: r.stuck })),
      more: rows.length > EMAIL_TROUBLE_LIST,
    };
  }

  async view(auth: AuthContext, now: Date = new Date(), options: { priceCheckLimit?: number; hiddenReadLimit?: number } = {}): Promise<DashboardNeedsYou> {
    const priceLimit = options.priceCheckLimit ?? PRICE_CHECK_LIMIT;
    const hiddenRead = options.hiddenReadLimit ?? HIDDEN_PACKAGE_READ;
    const eff = await this.access.effectiveFor(this.prisma, auth);
    const allowed = async (part: DashboardNeedsPart): Promise<boolean> => {
      if (!DASHBOARD_NEEDS_PERMISSIONS[part].every((key) => eff.keys.has(key))) return false;
      const module = MODULE_OF[part];
      return module ? this.flags.isModuleEnabled(module) : true;
    };
    const today = todayInBrisbane(now);
    const parts: DashboardNeedsYou['parts'] = {};
    const db = this.prisma;

    if (await allowed('complaints')) {
      const [toAcknowledge, overdueToResolve] = await Promise.all([
        db.complaint.count({ where: { status: 'received' } }),
        db.complaint.count({ where: { status: { in: ['received', 'acknowledged', 'investigating'] }, resolveDueDate: { lt: day(today) } } }),
      ]);
      parts.complaints = { toAcknowledge, overdueToResolve };
    }
    if (await allowed('keyDates')) {
      // The calendar's own collection (own dates, held allotment releases, balances falling due): the number is what the calendar lists.
      parts.keyDates = { dueSoon: await this.keyDates.dueWithin(DASHBOARD_NEEDS_DAYS, now), horizonDays: DASHBOARD_NEEDS_DAYS };
    }
    if (await allowed('supplierPayments')) {
      const open = { status: { in: ['planned', 'due'] as Array<'planned' | 'due'> }, amountMinor: { gt: 0n }, supplier: { deletedAt: null } };
      const [overdue, dueSoon] = await Promise.all([
        db.costItem.count({ where: { ...open, dueDate: { lt: day(today) } } }),
        db.costItem.count({ where: { ...open, dueDate: { gte: day(today), lte: plusDays(today, DASHBOARD_NEEDS_DAYS) } } }),
      ]);
      parts.supplierPayments = { overdue, dueSoon, horizonDays: DASHBOARD_NEEDS_DAYS };
    }
    if (await allowed('waitlist')) {
      const soon = new Date(now.getTime() + OFFER_SOON_HOURS * 3_600_000);
      const [openOffers, expiringSoon] = await Promise.all([
        db.waitlistEntry.count({ where: { status: 'offered' } }),
        db.waitlistEntry.count({ where: { status: 'offered', offerExpiresAt: { lte: soon } } }),
      ]);
      parts.waitlist = { openOffers, expiringSoon };
    }
    if (await allowed('emails')) {
      // Only emails about a customer (their page lists them), by status: a line clears when its emails are no longer failed or stuck.
      const { since, stuckBefore } = this.emailWindow(now);
      const [row] = await db.$queryRaw<Array<{ failed: number; stuck: number }>>`
        SELECT (count(*) FILTER (WHERE e.status = 'failed'))::int AS failed, (count(*) FILTER (WHERE e.status = 'queued'))::int AS stuck
        FROM outbound_emails e JOIN customers c ON c.id = e."customerId" AND c."deletedAt" IS NULL AND c."anonymisedAt" IS NULL
        WHERE e."createdAt" > ${since} AND (e.status = 'failed' OR (e.status = 'queued' AND e."createdAt" < ${stuckBefore}))`;
      const failed = row?.failed ?? 0;
      const stuckQueued = row?.stuck ?? 0;
      parts.emails = { stuckQueued, failed };
    }
    if (await allowed('goLive')) {
      // Demo data is not a real offer: left out (the database already keeps a demo package in draft; this is the second guard). Whether visitors see a package is the catalogue's own rule (`packageVisibility`).
      // Task 21.4: a package of an edition that closed sells nothing, whatever its own status says.
      const onSale = { deletedAt: null, saleStatus: { in: ['open', 'waitlist'] as Array<'open' | 'waitlist'> }, edition: { is: { ...SELLING_EDITION, race: { is: { isDemo: false, deletedAt: null } } } } };
      // Packages that visitors cannot see are those on a race that is not published or an edition still in draft: read a bounded
      // number of them and confirm each with the catalogue's own rule; past the bound the exact count is a count query.
      const notShown = { OR: [{ edition: { is: { status: 'draft' as const } } }, { edition: { is: { race: { is: { status: { not: 'published' as const } } } } } }] };
      const [openPackages, candidates] = await Promise.all([
        db.package.count({ where: onSale }),
        db.package.findMany({
          where: { AND: [onSale, notShown] }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: hiddenRead,
          select: { saleStatus: true, editionId: true, edition: { select: { status: true, race: { select: { status: true, isDemo: true } } } } },
        }),
      ]);
      const hidden = candidates.filter((p) => !packageVisibility({ raceStatus: p.edition.race.status, isDemo: p.edition.race.isDemo, editionStatus: p.edition.status, saleStatus: p.saleStatus }).visible);
      const openButHidden = candidates.length < hiddenRead ? hidden.length : await db.package.count({ where: { AND: [onSale, notShown] } });
      const terms = await this.terms.current(db);
      parts.goLive = { openPackages, openButHidden, firstHiddenEditionId: hidden[0]?.editionId ?? null, termsPublished: terms !== null };
    }
    if (await allowed('priceChanges')) {
      // Only drafts made after the package's last publication can differ (an older draft is never used), and the newest are looked at first.
      const rows = await db.$queryRaw<Array<{ packageId: string }>>`
        SELECT d."packageId" FROM price_versions d JOIN packages p ON p.id = d."packageId"
        WHERE d.status = 'draft' AND p."deletedAt" IS NULL
          AND NOT EXISTS (SELECT 1 FROM price_versions v WHERE v."packageId" = d."packageId" AND v."publishedAt" IS NOT NULL AND v."publishedAt" >= d."createdAt")
        GROUP BY d."packageId" ORDER BY max(d."createdAt") DESC, d."packageId" LIMIT ${priceLimit + 1}`;
      const checked = rows.slice(0, priceLimit).map((r) => r.packageId);
      const differing: string[] = [];
      for (let i = 0; i < checked.length; i += PRICE_CHECK_PARALLEL) {
        const chunk = checked.slice(i, i + PRICE_CHECK_PARALLEL);
        const flags = await Promise.all(chunk.map((id) => pricesDraftDiffers(db, id, now)));
        chunk.forEach((id, k) => { if (flags[k]) differing.push(id); });
      }
      parts.priceChanges = { packages: differing.length, firstPackageId: differing[0] ?? null, truncated: rows.length > priceLimit };
    }
    if (await allowed('payment')) {
      // Task 20.2: "Can customers pay?", the same read as the go-live checklist and the gateways page.
      parts.payment = { readiness: payReadinessWithoutNames(await this.readiness.view(db, COVERAGE_CURRENCY)) };
    }
    return { today, generatedAt: now.toISOString(), parts };
  }
}
