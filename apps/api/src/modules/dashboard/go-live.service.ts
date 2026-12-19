import { Inject, Injectable } from '@nestjs/common';
import type { GoLiveView } from '@mt/shared';
import type { AuthContext } from '../../platform/access/auth-context';
import { AccessService } from '../../platform/access/access.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound } from '../../platform/http/api-error';
import { CATALOGUE_PERMISSIONS, EditionGoLiveReader, GO_LIVE_PACKAGE_LIMIT } from '../catalogue';
import { PAYMENTS_PERMISSIONS, PayReadinessService, TermsService } from '../payments';
import { PRICING_PERMISSIONS, pricesDraftDiffers } from '../pricing';

/** The currency customers are charged in when an edition has no package yet (plan 0.1, 1.1). */
const DEFAULT_CURRENCY = 'AUD';

/**
 * Task 19.5 (plan docs/plans/19.5.md): "What's left before this trip is on sale". One read that gathers what the edition
 * needs from the modules that own it, through their public APIs. A part is built only when the caller may read it: the
 * packages with catalogue.package.read, unpublished price changes with pricing.priceVersion.read and the ways to pay with
 * payments.providerAccount.read; otherwise it is null. Nothing is written and no amount is read or worked out.
 */
@Injectable()
export class GoLiveService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(EditionGoLiveReader) private readonly catalogue: EditionGoLiveReader,
    @Inject(TermsService) private readonly terms: TermsService,
    @Inject(PayReadinessService) private readonly readiness: PayReadinessService,
  ) {}

  async view(auth: AuthContext, editionId: string, packageId?: string): Promise<GoLiveView> {
    const eff = await this.access.effectiveFor(this.prisma, auth);
    const can = (key: string) => eff.keys.has(key);
    const visibility = {
      packages: can(CATALOGUE_PERMISSIONS.packageRead),
      pricing: can(CATALOGUE_PERMISSIONS.packageRead) && can(PRICING_PERMISSIONS.versionRead),
      payments: can(PAYMENTS_PERMISSIONS.accountRead),
    };
    // Plain reads, outside any transaction and without row locks (review 19.5, round 1): the checklist only shows what it
    // reads, so stock holds and openings never wait for it, and it cannot take part in a deadlock.
    const db = this.prisma;
    const facts = await this.catalogue.edition(db, editionId);
    if (!facts) throw notFound('edition_not_found', 'Edition not found');

    let packages: GoLiveView['packages'] = null;
    let packagesTotal: number | null = null;
    if (visibility.packages) {
      const read = await this.catalogue.packages(db, editionId, facts, packageId);
      packagesTotal = read.total;
      packages = [];
      for (const p of read.items) packages.push({ ...p, pricesDraftDiffers: visibility.pricing ? await pricesDraftDiffers(db, p.id) : null });
    }

    let payReadiness: GoLiveView['payReadiness'] = null;
    if (visibility.payments) {
      // The packages' currencies only for someone who may see the packages; otherwise the currency customers are charged in.
      // Task 20.2: "Can customers pay?", the same read as Today's line and the gateways page.
      const currencies = packages && packages.length > 0 ? [...new Set(packages.map((p) => p.currency))].sort() : [DEFAULT_CURRENCY];
      payReadiness = [];
      for (const currency of currencies) payReadiness.push(await this.readiness.view(db, currency));
    }
    return {
      race: facts.race,
      edition: facts.edition,
      termsPublished: (await this.terms.current(db)) !== null,
      payReadiness,
      packages,
      packagesTotal,
      packageLimit: GO_LIVE_PACKAGE_LIMIT,
      visibility,
      can: {
        publishRace: can(CATALOGUE_PERMISSIONS.raceManage),
        announceEdition: can(CATALOGUE_PERMISSIONS.raceManage),
        openPackage: visibility.packages && can(CATALOGUE_PERMISSIONS.packageSetSaleStatus),
      },
    };
  }
}
