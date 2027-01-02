// The public API of the catalogue module (plan 3.1). Other modules import from here and nowhere else in this folder.
export { CatalogueModule } from './catalogue.module';
export { catalogueManifest, CATALOGUE_PERMISSIONS } from './manifest';
export { InventoryService, stockOf } from './inventory.service';
export type { DemandConfiguration, HoldContext, StockState } from './inventory.service';
export { CatalogueChangeGuards, PackageCopyHooks, PackageOpenGates, PublicPackagePrices, NO_PUBLIC_PRICE } from './open-gates';
// Task 22.1: bookings moves the dates of a package together with its live bookings.
export { PackageService } from './package.service';
export type { PackageDatesInput } from './package.service';
export type { PackageDateField } from './open-gates';
export type { PublicFromPrice, PublicPackagePrice, PublicPackagePricesProvider, PackageCopy, PackageCopyHook, OpenGate, OpenGateResult, GatedPackage, ChangeGuard, ChangeTarget } from './open-gates';
export { PackagePricingReader, stockDemand } from './pricing-view';
export type { PackagePricingView, PackageStockView } from './pricing-view';
export { lockPackage } from './support';
export { LIVE_SALE_STATUSES, packageVisibility } from './transitions';
// Task 21.4: whether something can be sold, decided in one place from the edition and the package.
export {
  EDITION_CLOSED, EDITION_SALE_SELECT, SELLING_EDITION, assertEditionNotCancelled, assertEditionTakesSales, editionCalledOff, editionClosed, editionTakesPayment, editionTakesSales,
  effectiveSaleStatus, packageIsOpen, lockEditionCalledOff, lockEditionTakesPayment, lockEditionTakesSales, lockForSale,
} from './sellability';
export type { EditionSaleFacts } from './sellability';
export { EditionDatesHooks, EditionStatusHooks } from './open-gates';
export type { EditionBookings, EditionDatesChange, EditionDatesHook, EditionStatusHook, EditionStatusChange } from './open-gates';
export { PublicCatalogueService, guaranteedEntryOf } from './public.service';
export { SALE_TRANSITIONS } from './transitions';
// Task 22.5: claim words in text follow the same flags as the badges.
export { packageAllowed, publicRaceName, publicTripNames, raceAllowed, raceClaimsAllowed } from './claims';
export type { PublicTripNames } from './claims';
export { claimsReport } from './claims-report';
export type { ClaimRow } from './claims-report';
export { readPackageForAutomations, existingCatalogueIds, readEditionLabels, listEditionLabels } from './automation-read';
export type { PackageForAutomations, EditionLabel } from './automation-read';
export { readStockForDashboard } from './dashboard-read';
export type { StockForDashboard } from './dashboard-read';
// Task 19.5: the go-live checklist of an edition.
export { EditionGoLiveReader, GO_LIVE_PACKAGE_LIMIT } from './go-live-read';
export type { EditionGoLiveFacts, PackageGoLiveFacts } from './go-live-read';
export { ClaimsSweepService } from './claims-sweep.service';
