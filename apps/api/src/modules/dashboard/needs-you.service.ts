import { Inject, Injectable } from '@nestjs/common';
import { DASHBOARD_NEEDS_DAYS, DASHBOARD_NEEDS_PERMISSIONS } from '@mt/shared';
import type { DashboardNeedsPart, DashboardNeedsYou } from '@mt/shared';
import type { AuthContext } from '../../platform/access/auth-context';
import { AccessService } from '../../platform/access/access.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { FeatureFlagService } from '../../platform/flags/flags.service';
import { todayInBrisbane } from '../bookings';
import { CollectionCoverageGuard, TermsService } from '../payments';
import { pricesDraftDiffers } from '../pricing';

/** The currency the "nobody can pay" warning watches, as the payment warnings and the go-live checklist do. */
const COVERAGE_CURRENCY = 'AUD';
/** Packages whose unpublished price changes are checked at most (each check reads a few rows). */
const PRICE_CHECK_LIMIT = 25;
const STUCK_EMAIL_MINUTES = 15;
const FAILED_EMAIL_DAYS = 14;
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
    @Inject(CollectionCoverageGuard) private readonly coverage: CollectionCoverageGuard,
  ) {}

  async view(auth: AuthContext, now: Date = new Date()): Promise<DashboardNeedsYou> {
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
      const range = { gte: day(today), lte: plusDays(today, DASHBOARD_NEEDS_DAYS) };
      const [own, releases] = await Promise.all([
        db.keyDate.count({ where: { dueDate: range } }),
        db.allotment.count({ where: { status: 'held', releaseDate: range, contract: { deletedAt: null, supplier: { deletedAt: null } } } }),
      ]);
      parts.keyDates = { dueSoon: own + releases, horizonDays: DASHBOARD_NEEDS_DAYS };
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
      const [stuckQueued, failed] = await Promise.all([
        db.outboundEmail.count({ where: { status: 'queued', createdAt: { lt: new Date(now.getTime() - STUCK_EMAIL_MINUTES * 60_000), gt: new Date(now.getTime() - FAILED_EMAIL_DAYS * 86_400_000) } } }),
        db.outboundEmail.count({ where: { status: 'failed', createdAt: { gt: new Date(now.getTime() - FAILED_EMAIL_DAYS * 86_400_000) } } }),
      ]);
      parts.emails = { stuckQueued, failed };
    }
    if (await allowed('goLive')) {
      const onSale = { deletedAt: null, saleStatus: { in: ['open', 'waitlist'] as Array<'open' | 'waitlist'> } };
      const hidden = { ...onSale, edition: { is: { OR: [{ status: 'draft' as const }, { race: { is: { status: { not: 'published' as const } } } }], race: { is: { isDemo: false, deletedAt: null } } } } };
      const [openPackages, openButHidden, first, terms] = await Promise.all([
        db.package.count({ where: onSale }),
        db.package.count({ where: hidden }),
        db.package.findFirst({ where: hidden, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { editionId: true } }),
        this.terms.current(db),
      ]);
      parts.goLive = { openPackages, openButHidden, firstHiddenEditionId: first?.editionId ?? null, termsPublished: terms !== null };
    }
    if (await allowed('priceChanges')) {
      const candidates = await db.priceVersion.findMany({
        where: { status: 'draft', package: { is: { deletedAt: null } } },
        distinct: ['packageId'], orderBy: [{ packageId: 'asc' }], take: PRICE_CHECK_LIMIT + 1, select: { packageId: true },
      });
      const checked = candidates.slice(0, PRICE_CHECK_LIMIT);
      const differing: string[] = [];
      for (const c of checked) if (await pricesDraftDiffers(db, c.packageId, now)) differing.push(c.packageId);
      parts.priceChanges = { packages: differing.length, firstPackageId: differing[0] ?? null, truncated: candidates.length > PRICE_CHECK_LIMIT };
    }
    if (await allowed('payment')) {
      parts.payment = { uncoveredCountries: (await this.coverage.countriesWithoutMethod(db, COVERAGE_CURRENCY)).length };
    }
    return { today, generatedAt: now.toISOString(), parts };
  }
}
