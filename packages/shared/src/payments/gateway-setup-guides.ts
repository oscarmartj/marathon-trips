// Task 13.1a (plan docs/plans/13.1-gateway-connect-wizard.md, sections 2, 3 and 6): what a person does at each payment
// provider to connect one of our adapters, as data only. No words for people here (the admin panel's copy lives in
// apps/web/messages/en-AU.admin.json, keyed by adapter, step and note code), no secret, no live key, and no URL that is
// not already written in docs/research/payment-providers.md or docs/adding-a-payment-adapter.md (checked by a test).
// The guide never signs up, accepts terms or passes any consent screen: the person does that at the provider.

/** Notes shown with a guide, a step or a payment method. Closed list; each code cites its source (SETUP_NOTE_SOURCES). */
export const SETUP_NOTE_CODES = [
  'travel_restricted',
  'travel_prohibited_preorders',
  'travel_unconfirmed',
  'prepayment_policy_unclear',
  'sole_trader_unconfirmed',
  'facts_unverified',
  'needs_separate_stripe_account',
  'written_confirmation_required',
  'no_gateway_events',
  'cannot_be_verified_yet',
  'no_surcharge',
  'link_not_yet_documented',
  'wallets_offered_by_checkout_card',
  'link_not_offered_needs_code_task',
  'wallets_not_available_through_adapter',
  'bnpl_limits_unverified',
  'bnpl_off_by_default',
  'enabled_at_provider_unknown',
  'test_only',
  'dispute_events_required',
  'embedded_needs_publishable_key',
] as const;
export type SetupNoteCode = (typeof SETUP_NOTE_CODES)[number];

/**
 * Where each note comes from: a file of the repository and a literal fragment that must be in it (test
 * every_note_code_cites_its_source). A note says only what its source says.
 */
export const SETUP_NOTE_SOURCES: Readonly<Record<SetupNoteCode, readonly { file: string; fragment: string }[]>> = {
  travel_restricted: [
    { file: 'docs/research/payment-providers.md', fragment: 'Travel reservation services and clubs' },
    { file: 'docs/research/payment-providers.md', fragment: 'Travel-Related Arrangement Services' },
  ],
  travel_prohibited_preorders: [{ file: 'docs/research/payment-providers.md', fragment: 'Pre-orders' }],
  travel_unconfirmed: [{ file: 'docs/research/payment-providers.md', fragment: 'Política de viajes de Pin Payments, eWAY' }],
  prepayment_policy_unclear: [{ file: 'docs/research/payment-providers.md', fragment: 'prepayment for future delivery' }],
  sole_trader_unconfirmed: [{ file: 'docs/research/payment-providers.md', fragment: 'Aceptación de sole trader con ABN en casi todos' }],
  facts_unverified: [
    { file: 'docs/adding-a-payment-adapter.md', fragment: '**Todo lo de eWAY está sin verificar**' },
    { file: 'docs/adding-a-payment-adapter.md', fragment: '**Todo lo de Airwallex está sin verificar**' },
    { file: 'docs/adding-a-payment-adapter.md', fragment: '**Todo lo de Stripe, Afterpay, Klarna y Zip está sin verificar**' },
  ],
  needs_separate_stripe_account: [{ file: 'docs/decisions.md', fragment: 'con su propia cuenta de Stripe (A9)' }],
  written_confirmation_required: [
    { file: 'docs/research/payment-providers.md', fragment: 'Ningún proveedor ha confirmado por escrito que acepta el negocio' },
    { file: 'docs/decisions.md', fragment: 'una segunda cuenta de Stripe y confirmación por escrito' },
  ],
  no_gateway_events: [{ file: 'docs/adding-a-payment-adapter.md', fragment: '**Sin eventos.** eWAY no avisa nunca al servidor.' }],
  cannot_be_verified_yet: [{ file: 'docs/adding-a-payment-adapter.md', fragment: '**No puede pasar a `verified`.**' }],
  no_surcharge: [{ file: 'docs/research/payment-providers.md', fragment: 'no se pueden cobrar recargos (surcharges)' }],
  link_not_yet_documented: [{ file: 'docs/plans/13.1-gateway-connect-wizard.md', fragment: 'el paso va **en texto** con la nota `link_not_yet_documented`' }],
  wallets_offered_by_checkout_card: [{ file: 'apps/api/src/modules/payments/adapters/stripe/stripe.ts', fragment: "Apple Pay and Google Pay are offered by Checkout's card method." }],
  link_not_offered_needs_code_task: [
    { file: 'apps/api/src/modules/payments/adapters/stripe/stripe.ts', fragment: "['payment_method_types[0]', 'card']" },
    { file: 'docs/decisions.md', fragment: 'Link es una función de Stripe' },
  ],
  wallets_not_available_through_adapter: [
    { file: 'apps/api/src/modules/payments/adapters/pin_payments/pin.ts', fragment: "methods: ['card'] satisfies PaymentMethod[]" },
    { file: 'apps/api/src/modules/payments/adapters/eway/eway.ts', fragment: "methods: ['card'] satisfies PaymentMethod[]" },
    { file: 'apps/api/src/modules/payments/adapters/airwallex/airwallex.ts', fragment: "methods: ['card'] satisfies PaymentMethod[]" },
  ],
  bnpl_limits_unverified: [{ file: 'apps/api/src/modules/payments/adapters/stripe/bnpl.ts', fragment: 'UNVERIFIED until the sandbox run.' }],
  bnpl_off_by_default: [{ file: 'docs/adding-a-payment-adapter.md', fragment: '**Nace apagado.**' }],
  enabled_at_provider_unknown: [
    { file: 'docs/BLOCKED.md', fragment: '**F8** capacidades de pago aplazado en `testConnection`' },
    { file: 'docs/plans/13.1-gateway-connect-wizard.md', fragment: "**siempre** `enabledAtProvider: 'unknown'`" },
  ],
  test_only: [{ file: 'docs/adding-a-payment-adapter.md', fragment: 'Es el adaptador `simulator`: `testOnly`' }],
  dispute_events_required: [
    { file: 'docs/adding-a-payment-adapter.md', fragment: '**todos** los eventos de disputas (todo lo que lleve `dispute`, `chargeback` o `reversal`)' },
    { file: 'docs/plans/4.5-refunds-disputes.md', fragment: '**No second payout through a retry.**' },
  ],
  embedded_needs_publishable_key: [{ file: 'apps/api/src/modules/payments/adapters/stripe/stripe.ts', fragment: "Optional: without it the account keeps Stripe's own page and its switch cannot be turned on." }],
};

/** What a step asks the person to copy: a credential field (into our panel), the webhook URL (to the provider), the secret. */
export type SetupCopyTarget = `field:${string}` | 'webhookUrl' | 'webhookSecret';

export interface SetupProviderStep {
  /** Copy key: admin.gatewaySetup.<adapterKey>.steps.<id>. */
  id: string;
  linkIds?: readonly string[];
  copies?: readonly SetupCopyTarget[];
  notes?: readonly SetupNoteCode[];
}

export interface SetupMethodRow {
  /** A PaymentMethod our code knows, or `link` (Stripe Link: not one of ours). */
  method: string;
  /** Absent: the adapter declares the method. `not_offered` / `not_available`: it does not, and the note says why. */
  status?: 'not_offered' | 'not_available';
  notes: readonly SetupNoteCode[];
}

export interface GatewaySetupGuide {
  adapterKey: string;
  providerSteps: readonly SetupProviderStep[];
  links: readonly { id: string; url: string }[];
  notes: readonly SetupNoteCode[];
  /** Event names the provider's webhook must send; a trailing `*` is a prefix. Empty: any signed event counts. */
  webhook: { kind: 'entered'; events: readonly string[] } | { kind: 'generated' } | { kind: 'none' };
  /** Only what the repository documents. Copy key: admin.gatewaySetup.keyPermissions.<id>. */
  keyPermissions?: readonly string[];
  methods: readonly SetupMethodRow[];
  /** The environment variables of `test:sandbox` for this adapter (docs/adding-a-payment-adapter.md). */
  sandboxEnv: readonly string[];
}

/**
 * Stripe events read by both Stripe adapters (apps/api …/stripe/mapping.ts, STRIPE_WEBHOOK_EVENTS; checked by a test),
 * disputes included (task 4.5): without them a chargeback never arrives and a refund could pay out twice.
 */
const STRIPE_EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired',
  'refund.created', 'refund.updated', 'refund.failed', 'charge.dispute.*',
] as const;

const STRIPE_LINKS = [
  { id: 'testing', url: 'https://docs.stripe.com/testing' },
  { id: 'restrictedBusinesses', url: 'https://stripe.com/en-au/legal/restricted-businesses' },
  { id: 'pricing', url: 'https://stripe.com/en-au/pricing' },
  { id: 'payouts', url: 'https://docs.stripe.com/payouts' },
] as const;

const NO_LINK = ['link_not_yet_documented'] as const;

export const GATEWAY_SETUP_GUIDES: readonly GatewaySetupGuide[] = [
  {
    adapterKey: 'simulator',
    providerSteps: [],
    links: [],
    notes: ['test_only'],
    webhook: { kind: 'generated' },
    methods: [{ method: 'card', notes: [] }, { method: 'apple_pay', notes: [] }, { method: 'google_pay', notes: [] }],
    sandboxEnv: [],
  },
  {
    adapterKey: 'stripe',
    providerSteps: [
      { id: 'openAccount', linkIds: ['restrictedBusinesses', 'pricing', 'payouts'] },
      { id: 'askWrittenConfirmation', linkIds: ['restrictedBusinesses'], notes: ['travel_restricted', 'written_confirmation_required'] },
      { id: 'copyTestSecretKey', linkIds: ['testing'], copies: ['field:secretKey'] },
      // Task 20.3: optional, only to let customers pay inside the site.
      { id: 'copyTestPublishableKey', linkIds: ['testing'], copies: ['field:publishableKey'], notes: ['embedded_needs_publishable_key'] },
      { id: 'createWebhookEndpoint', copies: ['webhookUrl'], notes: ['link_not_yet_documented', 'dispute_events_required'] },
      { id: 'copyWebhookSecret', copies: ['webhookSecret'], notes: NO_LINK },
      { id: 'runSandboxSuite' },
    ],
    links: STRIPE_LINKS,
    notes: ['travel_restricted', 'sole_trader_unconfirmed', 'written_confirmation_required', 'no_surcharge', 'dispute_events_required'],
    webhook: { kind: 'entered', events: STRIPE_EVENTS },
    methods: [
      { method: 'card', notes: [] },
      { method: 'apple_pay', notes: ['wallets_offered_by_checkout_card'] },
      { method: 'google_pay', notes: ['wallets_offered_by_checkout_card'] },
      { method: 'link', status: 'not_offered', notes: ['link_not_offered_needs_code_task'] },
    ],
    sandboxEnv: ['STRIPE_SANDBOX_SECRET_KEY', 'STRIPE_SANDBOX_WEBHOOK_SECRET'],
  },
  {
    adapterKey: 'stripe_bnpl',
    providerSteps: [
      { id: 'openSecondAccount', notes: ['needs_separate_stripe_account'] },
      { id: 'askWrittenConfirmation', linkIds: ['afterpay', 'zip', 'klarnaCompliance'], notes: ['travel_prohibited_preorders', 'written_confirmation_required'] },
      { id: 'enablePayLaterMethods', notes: NO_LINK },
      { id: 'copyTestSecretKey', copies: ['field:secretKey'], notes: NO_LINK },
      { id: 'createWebhookEndpoint', copies: ['webhookUrl'], notes: ['link_not_yet_documented', 'dispute_events_required'] },
      { id: 'copyWebhookSecret', copies: ['webhookSecret'], notes: NO_LINK },
      { id: 'runSandboxSuite' },
    ],
    links: [
      { id: 'afterpay', url: 'https://docs.stripe.com/payments/afterpay-clearpay' },
      { id: 'zip', url: 'https://docs.stripe.com/payments/zip' },
      { id: 'klarnaCompliance', url: 'https://docs.stripe.com/payments/klarna/compliance' },
      { id: 'pricing', url: 'https://stripe.com/au/pricing/local-payment-methods' },
    ],
    notes: ['needs_separate_stripe_account', 'travel_prohibited_preorders', 'written_confirmation_required', 'facts_unverified', 'no_surcharge', 'bnpl_off_by_default', 'dispute_events_required'],
    webhook: { kind: 'entered', events: STRIPE_EVENTS },
    methods: [{
      method: 'bnpl',
      notes: ['bnpl_limits_unverified', 'bnpl_off_by_default', 'needs_separate_stripe_account', 'written_confirmation_required', 'travel_prohibited_preorders'],
    }],
    sandboxEnv: ['STRIPE_BNPL_SANDBOX_SECRET_KEY', 'STRIPE_BNPL_SANDBOX_WEBHOOK_SECRET'],
  },
  {
    adapterKey: 'paypal',
    providerSteps: [
      { id: 'openAccount', linkIds: ['acceptableUse', 'fees'] },
      { id: 'askWrittenConfirmation', linkIds: ['acceptableUse'], notes: ['prepayment_policy_unclear', 'written_confirmation_required'] },
      { id: 'createSandboxApp', copies: ['field:clientId', 'field:clientSecret'], notes: NO_LINK },
      { id: 'createSandboxBuyer', notes: NO_LINK },
      { id: 'createWebhook', copies: ['webhookUrl'], notes: ['link_not_yet_documented', 'dispute_events_required'] },
      { id: 'copyWebhookId', copies: ['webhookSecret'], notes: NO_LINK },
      { id: 'runSandboxSuite' },
    ],
    links: [
      { id: 'acceptableUse', url: 'https://www.paypal.com/au/webapps/mpp/ua/acceptableuse-full' },
      { id: 'fees', url: 'https://www.paypal.com/au/business/paypal-business-fees' },
    ],
    notes: ['prepayment_policy_unclear', 'sole_trader_unconfirmed', 'written_confirmation_required', 'no_surcharge', 'dispute_events_required'],
    webhook: {
      kind: 'entered',
      // REQUIRED_EVENT_TYPES (checked by the connection test) and REVIEW_EVENT_TYPES (reversals and disputes: review tasks).
      events: ['CHECKOUT.ORDER.APPROVED', 'PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.PENDING', 'PAYMENT.CAPTURE.DECLINED', 'PAYMENT.CAPTURE.REFUNDED', 'PAYMENT.REFUND.PENDING', 'PAYMENT.REFUND.FAILED', 'PAYMENT.CAPTURE.REVERSED', 'CUSTOMER.DISPUTE.CREATED'],
    },
    methods: [{ method: 'card', notes: [] }],
    sandboxEnv: ['PAYPAL_SANDBOX_CLIENT_ID', 'PAYPAL_SANDBOX_CLIENT_SECRET', 'PAYPAL_SANDBOX_WEBHOOK_ID', 'PAYPAL_SANDBOX_BUYER_EMAIL', 'PAYPAL_SANDBOX_BUYER_PASSWORD', 'PAYPAL_SANDBOX_RECORDED_DELIVERY'],
  },
  {
    adapterKey: 'pin_payments',
    providerSteps: [
      { id: 'openAccount', linkIds: ['pricing'] },
      { id: 'askWrittenConfirmation', notes: ['travel_unconfirmed', 'written_confirmation_required'] },
      { id: 'copyKeys', copies: ['field:secretKey', 'field:publishableKey'], notes: NO_LINK },
      { id: 'createWebhookEndpoint', copies: ['webhookUrl'], notes: NO_LINK },
      { id: 'copyWebhookKey', copies: ['webhookSecret'], notes: NO_LINK },
      { id: 'turnOffReceiptsAndSurcharges', notes: ['no_surcharge'] },
      { id: 'runSandboxSuite' },
    ],
    links: [{ id: 'pricing', url: 'https://pinpayments.com/pricing' }],
    notes: ['travel_unconfirmed', 'sole_trader_unconfirmed', 'written_confirmation_required', 'no_surcharge'],
    webhook: { kind: 'entered', events: [] },
    methods: [
      { method: 'card', notes: [] },
      { method: 'apple_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
      { method: 'google_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
    ],
    sandboxEnv: ['PIN_TEST_SECRET_KEY', 'PIN_TEST_PUBLISHABLE_KEY', 'PIN_TEST_WEBHOOK_KEY', 'PIN_TEST_CARD_PAY', 'PIN_TEST_CARD_DECLINE', 'PIN_TEST_RECORDED_DELIVERY'],
  },
  {
    adapterKey: 'eway',
    providerSteps: [
      { id: 'openPartnerAccount', linkIds: ['apiReference', 'whoCanApply'] },
      { id: 'askWrittenConfirmation', linkIds: ['whoCanApply'], notes: ['travel_unconfirmed', 'written_confirmation_required'] },
      { id: 'copyKeys', copies: ['field:apiKey', 'field:apiPassword', 'field:publicApiKey'], notes: NO_LINK },
      { id: 'setSandboxResponses', notes: NO_LINK },
      { id: 'turnOffSurcharges', notes: ['no_surcharge'] },
      { id: 'runSandboxSuite', notes: ['cannot_be_verified_yet'] },
    ],
    links: [
      { id: 'apiReference', url: 'https://eway.io/api-v3' },
      { id: 'whoCanApply', url: 'https://www.eway.com.au/?p=3255' },
      { id: 'pricing', url: 'https://www.eway.com.au/pricing/' },
    ],
    notes: ['facts_unverified', 'travel_unconfirmed', 'written_confirmation_required', 'no_gateway_events', 'cannot_be_verified_yet', 'no_surcharge'],
    webhook: { kind: 'none' },
    methods: [
      { method: 'card', notes: [] },
      { method: 'apple_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
      { method: 'google_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
    ],
    sandboxEnv: ['EWAY_SANDBOX_API_KEY', 'EWAY_SANDBOX_API_PASSWORD', 'EWAY_SANDBOX_PUBLIC_KEY', 'EWAY_SANDBOX_BROWSER_SCRIPT'],
  },
  {
    adapterKey: 'airwallex',
    providerSteps: [
      { id: 'openSandbox', linkIds: ['sandbox', 'acceptableUse'] },
      { id: 'askWrittenConfirmation', linkIds: ['acceptableUse'], notes: ['travel_restricted', 'written_confirmation_required'] },
      { id: 'createApiKey', copies: ['field:clientId', 'field:apiKey'], notes: NO_LINK },
      // Dispute, chargeback and reversal events have no fixed names to list: the note asks for all of them.
      { id: 'createWebhookSubscription', linkIds: ['webhooks'], copies: ['webhookUrl'], notes: ['dispute_events_required'] },
      { id: 'copyWebhookSecret', copies: ['webhookSecret'], notes: NO_LINK },
      { id: 'turnOffSurcharges', notes: ['no_surcharge'] },
      { id: 'runSandboxSuite' },
    ],
    links: [
      { id: 'sandbox', url: 'https://www.airwallex.com/docs/developer-tools/sandbox-environment.md' },
      { id: 'webhooks', url: 'https://www.airwallex.com/docs/developer-tools/webhooks/listen-for-webhook-events.md' },
      { id: 'acceptableUse', url: 'https://www.airwallex.com/en-au/terms/acceptable-use-policy' },
    ],
    notes: ['facts_unverified', 'travel_restricted', 'sole_trader_unconfirmed', 'written_confirmation_required', 'no_surcharge', 'dispute_events_required'],
    webhook: { kind: 'entered', events: ['checkout_session.created', 'checkout_session.cancelled', 'payment_intent.*', 'refund.*'] },
    keyPermissions: ['checkoutSession', 'payments'],
    methods: [
      { method: 'card', notes: [] },
      { method: 'apple_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
      { method: 'google_pay', status: 'not_available', notes: ['wallets_not_available_through_adapter'] },
    ],
    sandboxEnv: ['AIRWALLEX_SANDBOX_CLIENT_ID', 'AIRWALLEX_SANDBOX_API_KEY', 'AIRWALLEX_SANDBOX_WEBHOOK_SECRET', 'AIRWALLEX_SANDBOX_CARD_PAY', 'AIRWALLEX_SANDBOX_CARD_DECLINE', 'AIRWALLEX_SANDBOX_RECORDED_DELIVERY'],
  },
  {
    adapterKey: 'manual',
    providerSteps: [{ id: 'setUpPaymentMethods' }],
    links: [],
    notes: [],
    webhook: { kind: 'generated' },
    methods: [{ method: 'payid_transfer', notes: [] }, { method: 'manual_other', notes: [] }],
    sandboxEnv: [],
  },
];

export const gatewaySetupGuide = (adapterKey: string): GatewaySetupGuide | undefined => GATEWAY_SETUP_GUIDES.find((g) => g.adapterKey === adapterKey);

/** Whether an event name matches a guide entry: exact, or a trailing `*` as a prefix. */
export const setupEventMatches = (pattern: string, type: string): boolean => (pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : type === pattern);

/**
 * The steps of an account's setup, in order (plan 13.1, section 6). Copy key: admin.gatewaySetup.stepNames.<id>. Task 20.2
 * adds `offered_to_customers` and `test_payment_succeeded` after activation: activate, offer, then a test payment.
 */
export const SETUP_STEP_IDS = ['credentials_saved', 'connection_tested', 'signed_event_received', 'active_test_mode', 'offered_to_customers', 'test_payment_succeeded', 'sandbox_evidence', 'adapter_verified', 'live_eligible', 'live'] as const;
export type SetupStepId = (typeof SETUP_STEP_IDS)[number];
export type SetupStepState = 'done' | 'todo' | 'waiting' | 'blocked' | 'not_applicable';

/** Why an account cannot take real payments (plan 13.1, section 6). Closed list. */
export const LIVE_BLOCKER_CODES = [
  'live_mode_not_built',
  'environment_not_production',
  'adapter_not_verified',
  'adapter_test_only',
  'adapter_cannot_be_verified',
  'gateway_identity_not_bound',
  'provider_approval_not_recorded',
] as const;
export type LiveBlockerCode = (typeof LIVE_BLOCKER_CODES)[number];
