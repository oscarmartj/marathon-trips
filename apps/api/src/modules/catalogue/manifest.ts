import type { PermissionDef } from '../../platform/access/permissions';

// Permissions follow <module>.<resource>.<action> (plan 1.5). Reading the catalogue in the panel is split by resource;
// claims that appear as badges on the website need a recent TOTP check.
export const CATALOGUE_PERMISSIONS = {
  raceRead: 'catalogue.race.read',
  raceManage: 'catalogue.race.manage',
  claimManage: 'catalogue.claim.manage',
  packageRead: 'catalogue.package.read',
  packageManage: 'catalogue.package.manage',
  packageSetSaleStatus: 'catalogue.package.setSaleStatus',
  packageSetInstantBooking: 'catalogue.package.setInstantBooking',
  hotelManage: 'catalogue.hotel.manage',
  inventoryManage: 'catalogue.inventory.manage',
  mediaManage: 'catalogue.media.manage',
} as const;

/** Task 15.2a: off by default; the public site shows no video until Oscar approves the privacy wording (plan 15.2, section 5). */
export const VIDEO_EMBEDS_FLAG = 'catalogue.video_embeds';

const def = (key: string, description: string, requiresStepUp = false): PermissionDef => ({ key, module: 'catalogue', description, requiresStepUp });

export const catalogueManifest = {
  key: 'catalogue',
  /** catalogue has no feature flag: it cannot be switched off (plan 3.1). */
  flagKey: null,
  permissions: [
    { ...def(CATALOGUE_PERMISSIONS.raceRead, 'See races, editions and distances, including drafts'), apiKeyScopable: true },
    { ...def(CATALOGUE_PERMISSIONS.raceManage, 'Create and edit races, distances and editions, and publish or archive a race'), apiKeyScopable: true },
    def(CATALOGUE_PERMISSIONS.claimManage, 'Turn race claims (official partner, accredited agent, guaranteed entry) on and off', true),
    { ...def(CATALOGUE_PERMISSIONS.packageRead, 'See packages, hotels, rooms, extras and stock levels, including drafts'), apiKeyScopable: true },
    { ...def(CATALOGUE_PERMISSIONS.packageManage, 'Create and edit packages, their hotels, rooms and extras'), apiKeyScopable: true },
    { ...def(CATALOGUE_PERMISSIONS.packageSetSaleStatus, 'Change the sale status of a package'), apiKeyScopable: true },
    // Task 10.4: confirms bookings without review on payments the gateway confirms. Step-up, never an API key, owners only.
    def(CATALOGUE_PERMISSIONS.packageSetInstantBooking, 'Switch instant booking on or off for a package (owners only): requests are confirmed when a payment the gateway confirms covers the deposit', true),
    { ...def(CATALOGUE_PERMISSIONS.hotelManage, 'Create and edit hotels'), apiKeyScopable: true },
    { ...def(CATALOGUE_PERMISSIONS.inventoryManage, 'Create stock pools and change their capacity and supplier confirmation'), apiKeyScopable: true },
    // Task 15.2a: uploads are files from a browser and may show people; owners only by default, never an API key.
    def(CATALOGUE_PERMISSIONS.mediaManage, 'Upload, edit and remove race images and videos'),
  ] satisfies PermissionDef[],
  publishes: ['catalogue.race.published', 'catalogue.package.sale_status_changed', 'catalogue.package.instant_booking_changed', 'catalogue.inventory.released'],
  subscribes: [] as string[],
} as const;
