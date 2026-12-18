// The public API of the catalogue module (plan 3.1). Other modules import from here and nowhere else in this folder.
export { CatalogueModule } from './catalogue.module';
export { catalogueManifest, CATALOGUE_PERMISSIONS } from './manifest';
export { InventoryService, stockOf } from './inventory.service';
export type { DemandConfiguration, HoldContext, StockState } from './inventory.service';
export { CatalogueChangeGuards, PackageCopyHooks, PackageOpenGates, PublicPackagePrices, NO_PUBLIC_PRICE } from './open-gates';
export type { PublicFromPrice, PublicPackagePrice, PublicPackagePricesProvider, PackageCopy, PackageCopyHook, OpenGate, OpenGateResult, GatedPackage, ChangeGuard, ChangeTarget } from './open-gates';
export { PackagePricingReader, stockDemand } from './pricing-view';
export type { PackagePricingView, PackageStockView } from './pricing-view';
export { lockPackage } from './support';
export { LIVE_SALE_STATUSES } from './transitions';
export { PublicCatalogueService, guaranteedEntryOf } from './public.service';
export { SALE_TRANSITIONS } from './transitions';
export { readPackageForAutomations, existingCatalogueIds, readEditionLabels, listEditionLabels } from './automation-read';
export type { PackageForAutomations, EditionLabel } from './automation-read';
export { readStockForDashboard } from './dashboard-read';
export type { StockForDashboard } from './dashboard-read';
// Task 19.5: the go-live checklist of an edition.
export { EditionGoLiveReader } from './go-live-read';
export type { EditionGoLiveFacts, PackageGoLiveFacts } from './go-live-read';
export { PUBLIC_SALE_STATUSES } from './transitions';
