// The public API of the pricing module (plan 0.1, 3.1). Other modules import from here and nowhere else in this folder.
export { PricingModule } from './pricing.module';
export { pricingManifest, PRICING_PERMISSIONS } from './manifest';
export { QuoteService, publicPromoStatus, withoutTerms } from './quote.service';
export { FromPriceLimits, FromPriceService } from './from-price';
export type { AmendmentBasis, AmendmentPriceRequest, PromoRef, SoldTerms } from './quote.service';
export { PromoRedemptionService, REDEEM_TX_OPTIONS, publicRedemptionError } from './promo-redemption.service';
export type { RedeemInput } from './promo-redemption.service';
export { PromoAttemptGuard } from './promo-attempt.guard';
export { ENGINE_VERSION, PricingError, priceDifference } from './engine';
export type { DepositTerms, PriceBreakdown, PricedConfiguration } from './engine';
export { CancellationPolicyService, cancellationPolicyDigest, publicPolicyView, tierView } from './cancellation-policy.service';
export type { FrozenCancellationPolicy } from './cancellation-policy.service';
export { quoteCancellation, CANCELLABLE_STATES, CONTRACTED_STATES, daysBetween, addDays } from './engine';
export type { CancellationBasis, CancellationQuote, CancellationTierInput } from './engine';
export { approvalEndsAt, balanceDueOn, latestDeadlines, withBalanceDue } from './payment-deadlines';
// Task 19.5: the go-live checklist says when a package has price changes saved but not published.
export { pricesDraftDiffers, ratesDiffer } from './draft-differs';
