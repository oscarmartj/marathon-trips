import type { TemplateChannelValue } from '@mt/shared';

// The templates the system knows about (task 5.4). Staff edit the wording; the list of keys and of the variables each
// may use lives here, in code, because a variable has to be filled by code that knows where its value comes from.
// `starter` is the wording offered when staff begin a new template; the live defaults stay where they are built (the crm
// emails), and are used whenever no revision is active.

export interface TemplateVariable {
  name: string;
  description: string;
  /** Made-up value for the preview. Never a real customer's. */
  sample: string;
  /** Never in the subject, which is stored with the email and shown in the panel (task 5.1: a payment link's token). */
  bodyOnly?: boolean;
  /** Must be in the body (task 5.1: an email that minted a payment link has to carry it). */
  requiredInBody?: boolean;
}

export interface TemplateDefinition {
  channel: TemplateChannelValue;
  key: string;
  label: string;
  variables: readonly TemplateVariable[];
  starter: { subject: string; body: string };
}

const v = (name: string, description: string, sample: string): TemplateVariable => ({ name, description, sample });

const BRAND = v('brandName', 'The business name', 'Tabiso Run');
const GIVEN = v('givenName', 'The customer’s given name', 'Alex');
const REFERENCE = v('reference', 'The booking or quote reference', 'BK-7QX4MD');
const TRIP = v('trip', 'Race, year and package', 'Sample City Marathon 2027: Marathon weekend');
const TOTAL = v('total', 'The total price as quoted', 'A$2,450.00');
const LINK = v('link', 'Link to the booking or quote page', 'https://example.test/trips/requests/BK-7QX4MD');

const bookingMail = (key: string, label: string, subject: string, lines: string[]): TemplateDefinition => ({
  channel: 'email', key, label, variables: [GIVEN, REFERENCE, TRIP, TOTAL, LINK, BRAND],
  starter: { subject, body: ['Hi {{givenName}},', '', ...lines.flatMap((l) => [l, '']), 'Details: {{link}}', '', '{{brandName}}'].join('\n') },
});

const documentVars = [
  v('customerName', 'The customer’s full name', 'Alex Sample'),
  REFERENCE, TRIP,
  v('departureDate', 'First night of the trip', '10 June 2027'),
  v('returnDate', 'Last day of the trip', '14 June 2027'),
  TOTAL,
  v('itinerary', 'Day-by-day plan, one line per item', 'Thu 10 June: arrive and check in\nFri 11 June: expo and race briefing\nSat 12 June: race day'),
  BRAND,
] as const;

const documentStarter = (title: string, intro: string): { subject: string; body: string } => ({
  subject: title,
  body: [intro, '', 'Booking reference: {{reference}}', 'Traveller: {{customerName}}', 'Trip: {{trip}}', 'Dates: {{departureDate}} to {{returnDate}}', '', '{{brandName}}'].join('\n'),
});

/** Task 12.2: the variables of a customer notice (built-in or custom). No amount: a notice points to the live page. */
export const CUSTOMER_NOTICE_VARIABLES: readonly TemplateVariable[] = [
  GIVEN, REFERENCE, TRIP, v('link', 'Link to the customer’s booking or quote page', 'https://example.test/trips/requests/BK-7QX4MD'), BRAND,
];
/** Task 12.2: the variables of a notice to staff (built-in or custom). Never the customer's name, address or an amount. */
export const STAFF_NOTICE_VARIABLES: readonly TemplateVariable[] = [
  v('ruleName', 'The automation’s name', 'New request follow-up'), v('reference', 'The booking or quote reference, if the rule is about one', 'BK-7QX4MD'),
  v('adminLink', 'Link to the record in the panel', 'https://example.test/admin/bookings/0190a1b2-0000-7000-8000-000000000000'), BRAND,
];

// Starter wording of the three customer notices (task 11.5). A notice is a service message about the customer's own
// booking or quote: it states nothing the booking does not have (no price, no promise, no accreditation) and points to
// the page that shows the live details. Staff adapt the wording to what the rule is for before switching it on.
const NOTICE_WORDING = [
  { n: 1, subject: 'An update about your booking {{reference}}', lines: ['We are writing about your booking {{reference}} for {{trip}}.', 'There is an update on your booking page. If anything there looks wrong to you, please get in touch and we will look into it.'] },
  { n: 2, subject: 'A reminder about your booking {{reference}}', lines: ['This is a reminder about your booking {{reference}} for {{trip}}.', 'Please check the details on your booking page, and let us know if anything needs to change.'] },
  { n: 3, subject: 'Following up on your booking {{reference}}', lines: ['We are following up on your booking {{reference}} for {{trip}}.', 'If your plans have changed, please tell us. If you have already cancelled this booking, you can ignore this email.'] },
] as const;

export const TEMPLATE_DEFINITIONS: readonly TemplateDefinition[] = [
  bookingMail('crm.booking_requested', 'Booking request received', 'We have your booking request {{reference}}', [
    'Thanks for your request for {{trip}}.',
    'This is a booking request, not a confirmed booking, and we have not charged you anything. We will check availability and email you.',
    'Total as quoted: {{total}}.',
  ]),
  bookingMail('crm.booking_approved', 'Booking request approved', 'Your booking request {{reference}} is approved', [
    'Good news: we have approved your request for {{trip}}, and we are holding your places.',
    'Total: {{total}}. We have not charged you anything yet, and the booking is not complete until we write to you about the next steps.',
  ]),
  bookingMail('crm.booking_declined', 'Booking request declined', 'About your booking request {{reference}}', [
    'We are sorry, but we cannot take your request for {{trip}}. We have released the places we were holding and have not charged you anything.',
  ]),
  bookingMail('crm.booking_cancelled', 'Booking request cancelled', 'Your booking request {{reference}} was cancelled', [
    'Your request for {{trip}} has been cancelled and the places we were holding are released.',
  ]),
  bookingMail('crm.booking_expired', 'Booking request expired', 'Your booking request {{reference}} has expired', [
    'We could not review your request for {{trip}} in time, so it has expired and the places we were holding are released. You are welcome to send a new request.',
  ]),
  {
    channel: 'email', key: 'crm.quote_sent', label: 'Quote sent', variables: [GIVEN, REFERENCE, TRIP, TOTAL, v('expiresAt', 'When the quoted price stops being held', '1 December 2026, 5:00 pm'), LINK, BRAND],
    starter: {
      subject: 'Your quote {{reference}}',
      body: ['Hi {{givenName}},', '', 'We have prepared a quote for you: {{trip}}.', '', 'Total: {{total}}. We hold this price until {{expiresAt}} (Brisbane time).', '', 'Accepting it reserves your places and does not take any payment. We will write to you about the next steps.', '', 'Review and accept it here: {{link}}', '', '{{brandName}}'].join('\n'),
    },
  },
  // Task 7.4: emails an automation may send. Customer notices are service messages about the customer's own booking or
  // quote, never promotions, and are not sent to an address on the suppression list. The staff notice goes to the
  // rule's owner and carries no customer name, address or amount.
  ...NOTICE_WORDING.map(({ n, subject, lines }): TemplateDefinition => ({
    channel: 'email', key: `automations.customer_notice_${n}`,
    label: `Automation customer notice ${n} (service message about their booking or quote, no promotions)`,
    variables: [...CUSTOMER_NOTICE_VARIABLES],
    starter: { subject, body: ['Hi {{givenName}},', '', ...lines.flatMap((l) => [l, '']), 'Your details and the latest status: {{link}}', '', 'Kind regards,', '{{brandName}}'].join('\n') },
  })),
  {
    channel: 'email', key: 'automations.staff_notice', label: 'Automation notice to staff (the rule’s owner)',
    variables: [...STAFF_NOTICE_VARIABLES],
    starter: {
      subject: 'Automation “{{ruleName}}” needs your attention ({{reference}})',
      body: ['The automation “{{ruleName}}” ran for the record below and asked for a person to look at it.', '', 'Reference: {{reference}}', 'Open it in the panel: {{adminLink}}', '', 'This is an internal message. It does not include the customer’s name, email address or any amounts: open the record to see them.', '', '{{brandName}}'].join('\n'),
    },
  },
  // Task 5.1: the payment link staff send. No amount (the page shows the live one); the link is the token, minted when
  // the email is sent, and must stay in the body.
  {
    channel: 'email', key: 'payments.payment_link', label: 'Payment link (single use, sent by staff)',
    variables: [GIVEN, REFERENCE, TRIP, v('expiresAt', 'When the link stops working (Brisbane time)', '1 December 2026, 5:00 pm'), { ...v('link', 'The single-use payment link (body only, required: it carries a secret token)', 'https://example.test/pay#token=sample'), bodyOnly: true, requiredInBody: true }, BRAND],
    starter: {
      subject: 'Your payment link for booking {{reference}}',
      body: ['Hi {{givenName}},', '', 'Here is a link to make the next payment for your booking {{reference}}: {{trip}}.', '', 'It works once, until {{expiresAt}} (Brisbane time). The page shows the amount due.', '', '{{link}}', '', 'Please do not forward this email: anyone with the link can make this payment.', '', '{{brandName}}'].join('\n'),
    },
  },
  // Task 5.6: the automatic balance reminder. The amount is the one the payment page will show (the plan's own figure, as
  // text); the link is the same single-use link as staff send, minted when the email is sent, body only.
  {
    channel: 'email', key: 'payments.balance_reminder', label: 'Balance reminder (automatic, before a payment falls due)',
    variables: [
      GIVEN, REFERENCE, TRIP,
      v('amountDue', 'The amount to pay now, as the payment plan states it', 'A$1,225.00'),
      v('dueDate', 'The date the payment falls due', '10 June 2027'),
      v('expiresAt', 'When the link stops working (Brisbane time)', '1 December 2026, 5:00 pm'),
      { ...v('link', 'The single-use payment link (body only, required: it carries a secret token)', 'https://example.test/pay#token=sample'), bodyOnly: true, requiredInBody: true },
      BRAND,
    ],
    starter: {
      subject: 'A payment for booking {{reference}} is due on {{dueDate}}',
      body: ['Hi {{givenName}},', '', 'This is a friendly reminder that the next payment for your booking {{reference}} ({{trip}}) is due on {{dueDate}}. The amount due is {{amountDue}}.', '', 'You can pay with the link below. It works once, until {{expiresAt}} (Brisbane time), and the payment page shows the amount due.', '', '{{link}}', '', 'If you have already paid, thank you, and you can ignore this email. If you would like to talk about your payment plan, please get in touch before the due date.', '', 'Please do not forward this email: anyone with the link can make this payment.', '', 'Kind regards,', '{{brandName}}'].join('\n'),
    },
  },
  { channel: 'document', key: 'confirmation', label: 'Booking confirmation', variables: documentVars, starter: documentStarter('Booking confirmation', 'This confirms the booking below.') },
  { channel: 'document', key: 'itinerary', label: 'Itinerary', variables: documentVars, starter: { subject: 'Your itinerary', body: ['Your itinerary for {{trip}}.', '', '{{itinerary}}', '', 'Booking reference: {{reference}}', '', '{{brandName}}'].join('\n') } },
  { channel: 'document', key: 'voucher', label: 'Voucher', variables: documentVars, starter: documentStarter('Voucher', 'Show this voucher at check-in.') },
  { channel: 'document', key: 'receipt', label: 'Receipt', variables: documentVars, starter: { subject: 'Receipt', body: ['Receipt for {{trip}}.', '', 'Booking reference: {{reference}}', 'Total: {{total}}', '', '{{brandName}}'].join('\n') } },
];

export function definitionOf(channel: TemplateChannelValue, key: string): TemplateDefinition | undefined {
  return TEMPLATE_DEFINITIONS.find((d) => d.channel === channel && d.key === key);
}

/** The variable rules of a definition, for checkWording. */
export const rulesOf = (d: TemplateDefinition) => ({
  bodyOnly: d.variables.filter((x) => x.bodyOnly).map((x) => x.name),
  requiredInBody: d.variables.filter((x) => x.requiredInBody).map((x) => x.name),
});

export const sampleValues = (d: TemplateDefinition): Record<string, string> => Object.fromEntries(d.variables.map((x) => [x.name, x.sample]));

// ---- Task 12.2: templates staff create ----

export type CustomAudience = 'customer' | 'staff';

/** A custom template as the rest of the module sees it: an email definition whose variables are its audience's list. */
export interface CustomDefinitionRow {
  id: string;
  key: string;
  label: string;
  audience: CustomAudience;
  status: 'active' | 'archived';
  version: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const CUSTOM_STARTERS: Record<CustomAudience, { subject: string; body: string }> = {
  customer: {
    subject: 'About your booking {{reference}}',
    body: ['Hi {{givenName}},', '', 'We are writing about your booking {{reference}} for {{trip}}.', '', 'Your details and the latest status: {{link}}', '', 'Kind regards,', '{{brandName}}'].join('\n'),
  },
  staff: {
    subject: 'Automation “{{ruleName}}” ({{reference}})',
    body: ['The automation “{{ruleName}}” ran for the record below.', '', 'Reference: {{reference}}', 'Open it in the panel: {{adminLink}}', '', '{{brandName}}'].join('\n'),
  },
};

export const variablesOf = (audience: CustomAudience): readonly TemplateVariable[] => (audience === 'customer' ? CUSTOMER_NOTICE_VARIABLES : STAFF_NOTICE_VARIABLES);

/** The definition of a custom template: always an email, with exactly one of the two existing variable lists. */
export function customDefinition(row: Pick<CustomDefinitionRow, 'key' | 'label' | 'audience'>): TemplateDefinition {
  return { channel: 'email', key: row.key, label: row.label, variables: [...variablesOf(row.audience)], starter: { ...CUSTOM_STARTERS[row.audience] } };
}
