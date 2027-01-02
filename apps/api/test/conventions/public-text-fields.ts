/**
 * Task 22.5: the other half of platform/claims/fields.ts. Every text column of the schema is either checked for claim words
 * there, or listed here with the reason it cannot put a claim in front of the public or a customer.
 *
 * Adding a column: if a public page, a customer email or a customer document can show it, add it to CLAIM_TEXT_FIELDS,
 * check it where it is written and filter it where it is read. Otherwise list it here under the reason that applies.
 */
const CODE = 'a key, code, state, locale or choice from a closed list, never free text';
const ADDRESS = 'an address, path or link target, not wording';
const SECRET = 'a secret, hash, token, ciphertext or checksum';
const PROVIDER = 'a reference, message or payload exchanged with a payment provider or another system';
const PLATFORM = 'platform internals: jobs, audit, events, search, sessions and imports';
const STAFF = 'only staff see it, in the panel or in staff reports';
const CUSTOMER = 'entered by the customer or about them; it is not the agency claiming anything';
const PEOPLE = 'a name or contact detail of a person';
const COPY = 'a copy taken from text that is checked where it is written, or numbers and codes';
const BANK = 'payee and bank identifiers shown so that a payment reaches the right account';

type Listed = Readonly<Record<string, Readonly<Record<string, string>>>>;
const because = (reason: string, fields: string): Record<string, string> => Object.fromEntries(fields.split(' ').map((f) => [f, reason]));

export const NOT_PUBLIC_TEXT: Listed = {
  AlertSubscription: { ...because(PEOPLE, 'email'), ...because(CODE, 'scope'), ...because(SECRET, 'confirmTokenHash') },
  AutomationRule: because(STAFF, 'name eventType schedule conditions actions'),
  AutomationRun: because(PLATFORM, 'triggerEventType entityType facts reasonCode steps'),
  Customer: { ...because(PEOPLE, 'email givenName familyName phone'), ...because(CODE, 'preferredLocale'), ...because(STAFF, 'customFields') },
  Booking: { ...because(CODE, 'reference'), ...because(STAFF, 'statusReason customFields') },
  BookingSnapshot: { ...because(COPY, 'configuration priceBreakdown shownNames'), ...because(CODE, 'engineVersion') },
  Cancellation: because(COPY, 'policySnapshot'),
  CancellationRequest: because(CODE, 'blockedReason'),
  Race: { ...because(CODE, 'timeZone externalSource externalId accent'), ...because(ADDRESS, 'websiteUrl') },
  RaceClaim: because(STAFF, 'evidenceNote'),
  InventoryPool: because(STAFF, 'label confirmationNote'),
  RaceMediaItem: { ...because(CODE, 'videoId videoUnlistedCode'), ...because(ADDRESS, 'transcriptUrl') },
  Complaint: { ...because(CODE, 'reference'), ...because(CUSTOMER, 'complainantName complainantEmail summary description'), ...because(STAFF, 'resolutionSummary') },
  MediaAsset: { ...because(ADDRESS, 'src'), ...because(STAFF, 'label') },
  ContentPage: because(CODE, 'locale'),
  ContentGuide: because(CODE, 'locale'),
  ContentFaq: because(CODE, 'locale'),
  ContentBanner: { ...because(CODE, 'locale'), ...because(ADDRESS, 'linkHref') },
  ContentMenuItem: { ...because(CODE, 'locale'), ...because(ADDRESS, 'href') },
  ContentRedirect: because(ADDRESS, 'fromPath toPath'),
  // Never served: ContentService checks these by the rules of the row they would change, when stored and when published.
  ContentPendingChange: { ...because(STAFF, 'changes'), ...because(COPY, 'base') },
  Quote: { ...because(CODE, 'reference engineVersion'), ...because(COPY, 'configuration priceBreakdown') },
  CustomFieldDefinition: because(CODE, 'entityType key validation'),
  Traveller: because(PEOPLE, 'givenName familyName emergencyContactName emergencyContactPhone'),
  KeyDate: because(STAFF, 'label'),
  OrganiserExportPlace: because(CODE, 'reference'),
  ProviderAccount: { ...because(CODE, 'adapterKey pauseReasonCode'), ...because(STAFF, 'displayName lastConnectionTestResult'), ...because(SECRET, 'credentialsCiphertext webhookSecretCiphertext') },
  Payment: because(PROVIDER, 'adapterKey idempotencyKey providerPaymentRef payerReference failureCode'),
  PaymentMismatch: because(PROVIDER, 'returnedRef'),
  PaymentMismatchMovement: because(PROVIDER, 'providerRef'),
  WebhookEvent: because(PROVIDER, 'providerEventId type headers errorCode'),
  WebhookRejection: because(PROVIDER, 'claimedEventId headers'),
  TermsAcceptance: { ...because(CODE, 'documentSlug locale'), ...because(COPY, 'title intro body') },
  Refund: { ...because(STAFF, 'reason'), ...because(PROVIDER, 'idempotencyKey providerRefundRef failureCode'), ...because(SECRET, 'destinationCiphertext'), ...because(BANK, 'destinationHint') },
  Dispute: because(PROVIDER, 'providerDisputeRef reasonCode'),
  LedgerAccount: because(CODE, 'code'),
  LedgerTransaction: { ...because(PROVIDER, 'idempotencyKey'), ...because(STAFF, 'description') },
  LedgerEntry: because(CODE, 'accountCode'),
  PaymentMethodConfig: { ...because(CODE, 'countries'), ...because(BANK, 'payeeName payId accountNumber') },
  RoutingRule: because(CODE, 'countries'),
  ProviderAccountHealth: because(CODE, 'lastFailureCode'),
  Settlement: { ...because(PROVIDER, 'providerSettlementRef'), ...because(SECRET, 'contentSha256') },
  SettlementLine: because(PROVIDER, 'providerLineRef paymentRef refundRef disputeRef'),
  ReconciliationRun: because(PLATFORM, 'errorCode differences unreadItems'),
  ReceiptNumber: because(CODE, 'number kind'),
  Receipt: { ...because(CODE, 'number causeKey'), ...because(COPY, 'content'), ...because(SECRET, 'contentSha256') },
  ReceiptNote: { ...because(CODE, 'number causeKey'), ...because(COPY, 'content'), ...because(SECRET, 'contentSha256') },
  CardSession: { ...because(PROVIDER, 'ref flow idempotencyKey status chargeRef authRef failureCode'), ...because(ADDRESS, 'returnUrl'), ...because(SECRET, 'authCardHash') },
  CardSessionCharge: because(PROVIDER, 'chargeRef'),
  CardRefundIntent: because(PROVIDER, 'idempotencyKey chargeRef status refundRef lastAnswer'),
  User: { ...because(PEOPLE, 'email'), ...because(SECRET, 'passwordHash totpSecretCiphertext') },
  RecoveryCode: because(SECRET, 'codeHash'),
  StaffSignInSource: because(SECRET, 'accountKey sourceKey'),
  StaffSignInAccount: because(SECRET, 'accountKey'),
  StaffSignInUnwritten: because(SECRET, 'accountKey sourceKey'),
  Session: { ...because(SECRET, 'tokenHash'), ...because(PLATFORM, 'userAgent ipPrefix revokeReason') },
  LoginToken: { ...because(PEOPLE, 'email'), ...because(SECRET, 'tokenHash') },
  Role: because(STAFF, 'key name description'),
  Permission: because(STAFF, 'key module description'),
  RolePermission: because(CODE, 'permissionKey'),
  UserRole: because(CODE, 'scope'),
  AuditLog: because(PLATFORM, 'action entityType changes requestId'),
  AuditPiiValue: because(PLATFORM, 'field before after'),
  SeedRun: because(PLATFORM, 'name'),
  FeatureFlag: because(STAFF, 'key description'),
  Setting: because(STAFF, 'key value'),
  OutboxEvent: because(PLATFORM, 'type aggregateType payload actorType'),
  EventDelivery: because(PLATFORM, 'consumer lastError'),
  IdempotencyRecord: because(PLATFORM, 'scope actorType actorId key requestHash errorCode resourceType'),
  StoredFile: because(PLATFORM, 'storageKey contentType checksumSha256 originalName purpose'),
  // The wording of an email comes from checked templates or built-in text; the subject is kept as it was sent.
  OutboundEmail: { ...because(PEOPLE, 'to'), ...because(CODE, 'templateKey locale relatedEntityType failureReason'), ...because(COPY, 'subject'), ...because(SECRET, 'bodySha256'), ...because(PLATFORM, 'dedupeKey providerMessageId error') },
  EmailSuppression: because(SECRET, 'emailHash'),
  NumberSequence: because(CODE, 'key prefix'),
  ApiKey: { ...because(STAFF, 'name scopes revokeReason'), ...because(SECRET, 'prefix secretHash') },
  WebhookSubscription: { ...because(STAFF, 'description eventTypes disabledReason'), ...because(ADDRESS, 'url'), ...because(SECRET, 'secretCiphertext previousSecretCiphertext') },
  WebhookDelivery: because(PLATFORM, 'eventType body lastErrorCode'),
  ImageAsset: { ...because(PLATFORM, 'masterKey checksumSha256 derivatives ownerModule'), ...because(ADDRESS, 'licenceUrl') },
  MediaPurgeEntry: because(PLATFORM, 'key'),
  Tag: because(STAFF, 'name colour entityTypes'),
  Tagging: because(CODE, 'entityType'),
  Note: because(STAFF, 'entityType body'),
  Task: because(STAFF, 'title description entityType sourceRef'),
  SavedView: because(STAFF, 'entityType name filters columns sort'),
  SearchDocument: because(STAFF, 'entityType title subtitle permissionKey'),
  CsvJob: because(PLATFORM, 'entityType stats errors'),
  BulkOperation: because(PLATFORM, 'entityType action results'),
  // The price lines a customer sees are built from codes; these labels name versions, rules and codes for staff.
  PriceVersion: because(STAFF, 'label pricedTerms'),
  PriceRule: because(STAFF, 'label conditions'),
  PromoCode: { ...because(CODE, 'code'), ...because(STAFF, 'label conditions') },
  CancellationPolicy: because(STAFF, 'name'),
  ConsentRecord: { ...because(SECRET, 'emailHash'), ...because(CODE, 'wordingKey') },
  SavedReport: because(STAFF, 'name definition schedule'),
  ReportRun: because(CODE, 'reasonCode'),
  Supplier: because(STAFF, 'name paymentTerms notes customFields'),
  SupplierContact: because(STAFF, 'name email phone role'),
  SupplierContract: because(STAFF, 'reference terms'),
  CostItem: because(STAFF, 'description'),
  SupplierPayment: because(STAFF, 'reference idempotencyKey voidReason'),
  MessageTemplate: because(CODE, 'key locale'),
  CustomTemplateDefinition: { ...because(CODE, 'key'), ...because(STAFF, 'label') },
  WaitlistEntry: { ...because(PEOPLE, 'email'), ...because(COPY, 'configuration') },
};
