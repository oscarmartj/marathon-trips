import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminQuoteRequest, QuoteRequest } from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../platform/database/prisma.service';
import { ApiError, conflict, notFound, unprocessable } from '../../platform/http/api-error';
import { PackagePricingReader, editionClosed } from '../catalogue';
import { UNKNOWN_CODE, findPromo, promoInputOf, rulesForPackage } from './adjustments';
import { withBalanceDue } from './payment-deadlines';
import { INTERNAL_CODES, NOT_READY_CODES, PricingError, price } from './engine';
import type { CatalogueView, DepositTerms, PriceBreakdown, PromoInput, PromoStatus, RuleInput } from './engine';
import { engineView, loadRates, toJson, versionInForce } from './rates';

/**
 * The one promo status an anonymous caller sees (plan 2.2, section 9): a code that is not applied, for whatever reason
 * (unknown, disabled, expired, exhausted, another package, conditions not met, not combinable), reads `invalid`, so the
 * public route never reveals that a code exists. The panel sees the real status. Task 2.4 uses it on its public route.
 */
export function publicPromoStatus(status: PromoStatus): PromoStatus {
  return status === 'none' || status === 'applied' ? status : 'invalid';
}

/**
 * The HTTP answer for an engine failure (plan 2.2, section 15, points 1 and 10). A broken invariant of the engine and a
 * stored rule that the engine refuses are not the caller's fault: null, so the error stays unexpected (500, logged).
 * A rule or code line above the limit is a 409. A code's own configuration error is a 409 in the panel (the public
 * route never gets here: it reads `invalid`). Prices not ready → 409; a wrong configuration → 422.
 */
export const pricingErrorToHttp = (e: PricingError): ApiError | null => {
  if (INTERNAL_CODES.has(e.code)) return null;
  if (e.code === 'adjustment_above_limit') return conflict('adjustment_above_limit', 'A price rule gives an amount above the allowed limit for this booking');
  if (e.details.origin === 'rule' || e.code === 'rule_cap_exceeded') return null;
  if (e.details.origin === 'promo') return conflict('promo_code_misconfigured', 'This promo code is not set up correctly');
  return NOT_READY_CODES.has(e.code) ? conflict(e.code, e.message) : unprocessable(e.code, e.message);
};

/**
 * The price basis of a change of a booking (task 6.3; plan docs/plans/6.3-booking-amendments.md, decisions 3 and 5): the
 * price version and the instant the booking was first priced at, and the promo code it redeemed, if any.
 */
export interface AmendmentBasis {
  priceVersionId: string;
  at: Date;
  redeemedPromoCodeId: string | null;
  /** Task 22.1: what the booking was sold with. The package may have changed since, and none of that is the booking's. */
  terms: SoldTerms;
}

/** The dates (rules count the days before check-in) and the deposit terms of a sale. */
export type SoldTerms = Pick<CatalogueView, 'checkInDate' | 'checkOutDate' | 'balanceDueDate'> & { deposit: DepositTerms };

/** What the API answers of a price: without the deposit terms, which only a snapshot needs. */
export const withoutTerms = <T extends PriceBreakdown>({ depositTerms: _terms, ...b }: T): Omit<T, 'depositTerms'> => b;

/** A configuration to price for a change: the quote fields without a promo code (a change never adds one). */
export type AmendmentPriceRequest = Pick<QuoteRequest, 'packageId' | 'rooms' | 'extraNightsBefore' | 'extraNightsAfter' | 'extras'>;

export interface PromoRef {
  id: string;
  version: number;
}

/**
 * Quotes (plan 2.1, section 4; plan 2.2, section 7). Reads the package, its rates, the rules of its scopes and the code
 * in one transaction, takes `now` from the server clock (never from the request) and asks the pure engine. The answer
 * is the only total anyone shows.
 */
@Injectable()
export class QuoteService {
  private readonly logger = new Logger('Pricing');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PackagePricingReader) private readonly catalogue: PackagePricingReader,
  ) {}

  /** For use inside another module's transaction (2.4): the same engine, the same reads. */
  async priceIn(tx: Prisma.TransactionClient, req: QuoteRequest | AdminQuoteRequest, opts: { audience: 'public' | 'staff'; now: Date }): Promise<PriceBreakdown> {
    return (await this.priceWithPromoRef(tx, req, opts)).breakdown;
  }

  /**
   * The breakdown and, when a code was applied, the code's id and version as read here: task 2.4 hands them to
   * PromoRedemptionService.redeemIn, which refuses a code that changed since (plan 2.2, section 15, point 3).
   */
  async priceWithPromoRef(tx: Prisma.TransactionClient, req: QuoteRequest | AdminQuoteRequest, opts: { audience: 'public' | 'staff'; now: Date; anonymousPromo?: boolean; includeWaitlist?: boolean }): Promise<{ breakdown: PriceBreakdown; promoRef: PromoRef | null }> {
    const view = await this.catalogue.load(tx, req.packageId);
    if (!view) throw notFound('package_not_found', 'Package not found');
    if (opts.audience === 'public') {
      // Task 21.4: a trip that was shown and whose edition closed says so; anything else not on sale does not exist.
      if (view.publiclyVisible && view.editionClosed) throw editionClosed();
      if (!view.publiclyVisible || !(view.saleStatus === 'open' || (opts.includeWaitlist && (view.saleStatus === 'waitlist' || view.saleStatus === 'sold_out')))) throw notFound('package_not_found', 'Package not found');
      if (!view.deposit) throw conflict('deposit_not_configured', 'This package is not ready for sale');
    }
    const versionId = opts.audience === 'staff' && 'priceVersionId' in req ? req.priceVersionId : undefined;
    let version;
    if (versionId) {
      version = await tx.priceVersion.findFirst({ where: { id: versionId, packageId: req.packageId, status: { not: 'archived' } } });
      if (!version) throw notFound('price_version_not_found', 'Price version not found');
    } else {
      version = await versionInForce(tx, req.packageId, opts.now);
      if (!version) throw conflict('no_current_price_version', 'This package has no prices yet');
    }
    const rates = await loadRates(tx, version.id, version.currency);
    const request = { rooms: req.rooms, extraNightsBefore: req.extraNightsBefore, extraNightsAfter: req.extraNightsAfter, extras: req.extras };
    const engine = engineView(view);
    try {
      const rules: RuleInput[] = await rulesForPackage(tx, view.packageId, view.editionId);
      let promo: PromoInput | null = null;
      let ref: PromoRef | null = null;
      if (req.promoCode !== undefined) {
        const row = await findPromo(tx, req.promoCode);
        if (row) ref = { id: row.id, version: row.version };
        try {
          promo = row ? promoInputOf(row, opts.now) : UNKNOWN_CODE;
          const breakdown = price(request, engine, rates, rules, promo, opts.now);
          return { breakdown, promoRef: breakdown.promo.status === 'applied' ? ref : null };
        } catch (e) {
          if (!(e instanceof PricingError) || e.details.origin !== 'promo') throw e;
          // A code set up wrong is the code's problem, not the customer's: logged, and to the public it reads `invalid`.
          this.logger.warn(`promo code configuration error: ${e.code} ${String(e.details.id ?? '')}`);
          if (opts.audience !== 'public' && !opts.anonymousPromo) throw e;
          return { breakdown: price(request, engine, rates, rules, UNKNOWN_CODE, opts.now), promoRef: null };
        }
      }
      return { breakdown: price(request, engine, rates, rules, promo, opts.now), promoRef: null };
    } catch (e) {
      if (e instanceof PricingError) {
        const http = pricingErrorToHttp(e);
        if (http === null || http.code === 'adjustment_above_limit') this.logger.error(`pricing configuration error: ${e.code} ${String(e.details.origin ?? '')} ${String(e.details.id ?? '')}`);
        throw http ?? e;
      }
      throw e;
    }
  }

  /**
   * Prices a configuration of an existing booking on its price basis (task 6.3): the given version (not the one in force),
   * `now` = the basis instant, the dates and deposit terms
   * it was sold with (task 22.1: never the package's of today), the package's rules as stored and the booking's redeemed code with its availability taken as
   * given (the booking already holds the use: enabled, validity and count are not checked again; its conditions and
   * stacking are, by the engine). No sale status check: the trip is already sold. The engine is the only thing that
   * computes the total; errors map as for the panel's quote.
   */
  async priceAmendmentIn(tx: Prisma.TransactionClient, req: AmendmentPriceRequest, basis: AmendmentBasis): Promise<PriceBreakdown> {
    const view = await this.catalogue.load(tx, req.packageId);
    if (!view) throw notFound('package_not_found', 'Package not found');
    const version = await tx.priceVersion.findFirst({ where: { id: basis.priceVersionId, packageId: req.packageId } });
    if (!version || version.status === 'draft') throw conflict('amendment_price_basis_unavailable', 'The prices this booking was sold at are no longer available');
    const rates = await loadRates(tx, version.id, version.currency);
    const request = { rooms: req.rooms, extraNightsBefore: req.extraNightsBefore, extraNightsAfter: req.extraNightsAfter, extras: req.extras };
    try {
      const rules: RuleInput[] = await rulesForPackage(tx, view.packageId, view.editionId);
      let promo: PromoInput | null = null;
      if (basis.redeemedPromoCodeId) {
        const row = await tx.promoCode.findUnique({ where: { id: basis.redeemedPromoCodeId } });
        if (!row) throw conflict('amendment_price_basis_unavailable', 'The prices this booking was sold at are no longer available');
        promo = promoInputOf({ ...row, enabled: true, archivedAt: null, validFrom: null, validTo: null, maxRedemptions: null }, basis.at);
      }
      return price(request, { ...engineView(view), ...basis.terms }, rates, rules, promo, basis.at);
    } catch (e) {
      if (e instanceof PricingError) {
        const http = pricingErrorToHttp(e);
        if (http === null || http.code === 'adjustment_above_limit') this.logger.error(`pricing configuration error: ${e.code} ${String(e.details.origin ?? '')} ${String(e.details.id ?? '')}`);
        throw http ?? e;
      }
      throw e;
    }
  }

  private run(req: QuoteRequest | AdminQuoteRequest, audience: 'public' | 'staff', anonymousPromo = false, includeWaitlist = false): Promise<PriceBreakdown> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => (await this.priceWithPromoRef(tx, req, { audience, now, anonymousPromo, includeWaitlist })).breakdown, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /** The public answer: the breakdown without the rule trace, and one status for any code that was not applied. */
  async quotePublic(req: QuoteRequest) {
    const { trace: _trace, ...b } = withBalanceDue(withoutTerms(await this.run(req, 'public', false, true)));
    return toJson({ ...b, promo: { status: publicPromoStatus(b.promo.status) } });
  }

  /** The panel's answer: any package that is not deleted, a draft version if asked, and why each rule did or did not apply. */
  async quoteStaff(req: AdminQuoteRequest, opts: { viaApiKey?: boolean } = {}) {
    if (!opts.viaApiKey) return toJson(withBalanceDue(withoutTerms(await this.run(req, 'staff'))));
    // An integration's API key (8.4) sees a code as the public does, so a key cannot tell which codes exist (code review
    // 2.2, round 2); a code set up wrong reads `invalid` too.
    const b = withBalanceDue(withoutTerms(await this.run(req, 'staff', true)));
    return toJson({ ...b, promo: { status: publicPromoStatus(b.promo.status) } });
  }
}
