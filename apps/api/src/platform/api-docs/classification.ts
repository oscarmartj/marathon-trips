import { DECLARED_TYPES } from '../media/sniff';

/**
 * Task 18.1 (plan docs/plans/18.1-openapi-swagger.md): the short, reviewed lists the OpenAPI generator needs beyond what
 * the routes already declare. Every list is checked by test/platform/api-docs.test.ts in both directions: an entry that no
 * longer matches a route fails, and a route that needs an entry and has none fails (or makes the generator throw).
 */

/** Routes left out of both documents, each with its reason. Keys are `METHOD /path` with Nest `:params`. */
export const DOC_EXCLUSIONS: Readonly<Record<string, string>> = {
  'POST /payments/webhooks/:pathToken': 'incoming gateway webhooks: signed by the provider, read from the raw body, not for API clients',
  'GET /health': 'liveness probe for the container: internal, and it states APP_ENV',
  'GET /payments/simulator/checkout/:token': 'payment simulator, development, test and ci only',
  'POST /payments/simulator/checkout/:token': 'payment simulator, development, test and ci only',
  'GET /public/media/:assetId/:file': 'development-only image files; in production Caddy serves them',
};

/**
 * The @Public routes a third party can use, the only public routes in the public document (plan section 2). Not here, on
 * purpose: `POST /pricing/quotes` (CSRF applies to anonymous POSTs: a third party gets 403, coordinator decision),
 * booking requests (customer session), and everything in PUBLIC_NOT_FOR_THIRD_PARTIES.
 */
export const PUBLIC_DOC_ROUTES: readonly string[] = [
  'GET /catalogue/races',
  'GET /catalogue/collections',
  'GET /catalogue/featured-races',
  'GET /catalogue/races/:slug',
  'GET /catalogue/races/:slug/editions/:year/packages/:packageSlug',
  'GET /content/pages',
  'GET /content/pages/:slug',
  'GET /content/guides/:raceSlug',
  'GET /content/faqs',
  'GET /pricing/packages/:packageId/cancellation-policy',
];

/**
 * Every other @Public route, by why a third party has no use for it. A new @Public route must be put in one of the two
 * lists (test `every_public_route_is_classified`), so it never reaches the public document by itself.
 */
export const PUBLIC_NOT_FOR_THIRD_PARTIES: Readonly<Record<string, string>> = {
  'POST /pricing/quotes': 'browser only: an anonymous POST needs the web app origin (CSRF), so a third party is refused',
  'GET /content/banners': 'used by the web app to build its pages',
  'GET /content/menu': 'used by the web app to build its pages',
  'GET /content/site': 'used by the web app to build its pages',
  'GET /content/redirects': 'used by the web app to build its pages',
  'POST /payments/card-sessions/view': 'holder of a card session token only',
  'POST /payments/card-sessions/submit': 'holder of a card session token only',
  'POST /payments/card-sessions/secure-fields/submit': 'holder of a card session token only',
  'POST /payments/card-sessions/secure-fields/authorise': 'holder of a card session token only',
  'GET /payments/card-sessions/:ref/authenticated': 'gateway 3-D Secure return, browser redirect',
  'POST /payment-links/view': 'holder of a payment link token only',
  'POST /payment-links/payments': 'holder of a payment link token only',
  'POST /payment-links/refresh': 'holder of a payment link token only',
  'POST /alerts/subscriptions': 'a person subscribes from the race page (double opt-in by email)',
  'POST /alerts/confirm': 'link in an email',
  'POST /alerts/unsubscribe': 'link in an email',
  'POST /analytics/race-events': 'the web app counts anonymous visits',
  'POST /unsubscribe/:ref': 'link in a marketing email',
  'GET /unsubscribe/:ref': 'link in a marketing email',
  'POST /auth/staff/sign-in': 'staff sign-in, browser only',
  'POST /auth/staff/sign-in/second-factor': 'staff sign-in, browser only',
  'POST /auth/staff/enrolment/start': 'staff set-up link, browser only',
  'POST /auth/staff/enrolment/complete': 'staff set-up link, browser only',
  'POST /auth/customer/magic-link': 'customer sign-in, browser only',
  'POST /auth/customer/magic-link/inspect': 'customer sign-in, browser only',
  'POST /auth/customer/magic-link/verify': 'customer sign-in, browser only',
  'POST /auth/customer/sign-in/second-factor': 'customer sign-in, browser only',
  'GET /docs/status': 'the web app reads it to show or hide the documentation',
  'GET /docs/public/openapi.json': 'the document itself',
};

/**
 * Guards in @UseGuards that limit the rate of a route (429 with Retry-After), and those that do not. A guard in neither
 * list makes the generator throw: someone must say whether it adds a 429.
 */
export const RATE_LIMIT_GUARDS: ReadonlySet<string> = new Set([
  'AccountantExportRateLimitGuard', 'AmendmentRateLimitGuard', 'BookingRequestRateLimitGuard', 'CheckoutRateLimitGuard',
  'CustomerExportRateLimitGuard', 'DocumentRateLimitGuard', 'ExportCheckRateLimitGuard', 'ExportFileRateLimitGuard',
  'PaymentAttemptRateLimitGuard', 'PaymentLinkRateLimitGuard', 'PaymentLinkStartRateLimitGuard', 'ProviderAccountRateLimitGuard',
  'QuoteRateLimitGuard', 'RacePageRateLimitGuard', 'ReportRunRateLimitGuard', 'StaffExportRateLimitGuard', 'VisitRateLimitGuard',
  // Promo code attempts per person and address (pricing), and uploads per staff account (catalogue media).
  'PromoAttemptGuard', 'MediaUploadGuard',
]);
export const NON_RATE_LIMIT_GUARDS: ReadonlySet<string> = new Set([
  // Sets Cache-Control: no-store on gateway account responses.
  'NoStoreGuard',
]);

/** Request headers a route may read with @Headers(name) that are documented. Anything else makes the generator throw. */
export const DOCUMENTED_HEADERS: Readonly<Record<string, string>> = {
  'idempotency-key': 'A unique key of 16 to 64 letters, digits or hyphens; a retry with the same key does the work once.',
};

/** One request body with no ZodPipe on @Body, described by hand (plan section 10.3). */
export type BodyDoc =
  | { kind: 'oneOfShared'; schemas: readonly string[]; note: string }
  | { kind: 'binary'; mediaTypes: readonly string[]; note: string }
  | { kind: 'undocumented'; note: string };

/**
 * Routes whose body is not validated by a ZodPipe on @Body: the per-kind content routes validate with the kind's own
 * schema (content/kinds.ts, `KINDS[k].create/update`, the same shared schemas named here, pinned by a test), and the image
 * upload reads the raw stream. A body argument without a pipe, or a body-reading route, not in this map makes the generator throw.
 */
export const BODY_DOCS: Readonly<Record<string, BodyDoc>> = {
  'POST /admin/content/:kind': {
    kind: 'oneOfShared',
    schemas: ['createPageSchema', 'createGuideSchema', 'createFaqSchema', 'createBannerSchema', 'createMenuItemSchema', 'createMediaSchema'],
    note: 'The body is the create schema of the content kind in the path (pages, guides, faqs, banners, menu, media).',
  },
  'PATCH /admin/content/:kind/:id': {
    kind: 'oneOfShared',
    schemas: ['updatePageSchema', 'updateGuideSchema', 'updateFaqSchema', 'updateBannerSchema', 'updateMenuItemSchema', 'updateMediaSchema'],
    note: 'The body is the update schema of the content kind in the path.',
  },
  'POST /admin/catalogue/races/:raceId/media/images': {
    kind: 'binary',
    mediaTypes: Object.keys(DECLARED_TYPES),
    note: 'The raw image bytes, with Content-Type and Content-Length.',
  },
};

/** Tags for controllers outside the business modules (by Nest module class name, or controller name where needed). */
export const MODULE_TAGS: Readonly<Record<string, string>> = {
  AuthModule: 'auth',
  CommonModule: 'common',
  IntegrationsModule: 'integrations',
  PlatformModule: 'platform',
  ApiDocsModule: 'docs',
};
export const CONTROLLER_TAGS: Readonly<Record<string, string>> = {
  HealthController: 'platform',
  SystemController: 'platform',
  PublicMediaController: 'media',
  AdminController: 'access',
};
