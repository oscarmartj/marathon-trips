import { Inject, Injectable } from '@nestjs/common';
import type { GoLiveView } from '@mt/shared';
import type { AuthContext } from '../../platform/access/auth-context';
import { AccessService } from '../../platform/access/access.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound } from '../../platform/http/api-error';
import { CATALOGUE_PERMISSIONS, EditionGoLiveReader } from '../catalogue';
import { CollectionCoverageGuard, PAYMENTS_PERMISSIONS, TermsService } from '../payments';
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
    @Inject(CollectionCoverageGuard) private readonly coverage: CollectionCoverageGuard,
  ) {}

  async view(auth: AuthContext, editionId: string): Promise<GoLiveView> {
    const eff = await this.access.effectiveFor(this.prisma, auth);
    const can = (key: string) => eff.keys.has(key);
    const visibility = {
      packages: can(CATALOGUE_PERMISSIONS.packageRead),
      pricing: can(CATALOGUE_PERMISSIONS.packageRead) && can(PRICING_PERMISSIONS.versionRead),
      payments: can(PAYMENTS_PERMISSIONS.accountRead),
    };
    return this.prisma.$transaction(async (tx) => {
      const facts = await this.catalogue.edition(tx, editionId);
      if (!facts) throw notFound('edition_not_found', 'Edition not found');
      const pkgs = visibility.packages ? await this.catalogue.packages(tx, editionId) : null;
      let packages: GoLiveView['packages'] = null;
      if (pkgs) {
        packages = [];
        for (const p of pkgs) packages.push({ ...p, pricesDraftDiffers: visibility.pricing ? await pricesDraftDiffers(tx, p.id) : null });
      }

      let paymentCoverage: GoLiveView['paymentCoverage'] = null;
      if (visibility.payments) {
        // The currencies of the edition's packages, read here even when the caller may not see the packages themselves.
        const currencies = [...new Set((await tx.package.findMany({ where: { editionId, deletedAt: null }, select: { currency: true } })).map((p) => p.currency))].sort();
        paymentCoverage = [];
        for (const currency of currencies.length > 0 ? currencies : [DEFAULT_CURRENCY]) {
          paymentCoverage.push({ currency, uncoveredCountries: await this.coverage.countriesWithoutMethod(tx, currency) });
        }
      }
      return {
        race: facts.race,
        edition: facts.edition,
        termsPublished: (await this.terms.current(tx)) !== null,
        paymentCoverage,
        packages,
        visibility,
        can: {
          publishRace: can(CATALOGUE_PERMISSIONS.raceManage),
          announceEdition: can(CATALOGUE_PERMISSIONS.raceManage),
          openPackage: visibility.packages && can(CATALOGUE_PERMISSIONS.packageSetSaleStatus),
        },
      };
    });
  }
}
