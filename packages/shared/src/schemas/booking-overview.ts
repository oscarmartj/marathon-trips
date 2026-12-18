// The panel's booking summary (task 19.7, plan docs/plans/19.7.md). Read-only shapes: every amount is a string of digits
// in minor units of `currency`, taken from the booking's snapshot or the payment plan on the server; the web only formats.

export const NEXT_ACTION_KINDS = ['review_request', 'await_deposit', 'confirm', 'collect_balance', 'ready', 'check_refund', 'closed'] as const;
export type NextActionKind = (typeof NEXT_ACTION_KINDS)[number];

export interface BookingOverviewTraveller {
  slot: number;
  /** runner_with_entry, runner_own_entry or supporter. */
  kind: string;
  distance: string | null;
  isLead: boolean;
  /** Only with bookings.customer.read; null when hidden, not given yet or erased. */
  name: string | null;
  erased: boolean;
}

export interface BookingOverview {
  id: string;
  reference: string;
  status: string;
  currency: string;
  departureDate: string;
  returnDate: string;
  trip: { raceName: Record<string, string>; editionYear: number; packageName: Record<string, string>; extraNightsBefore: number; extraNightsAfter: number };
  rooms: Array<{ hotelName: string | null; roomName: Record<string, string> | null; roomType: string | null; occupancy: number; travellerSlots: number[] }>;
  travellers: BookingOverviewTraveller[];
  extras: Array<{ name: Record<string, string> | null; quantity: number; travellers: number }>;
  price: {
    snapshotVersion: number;
    subtotals: { accommodation: string; participation: string; extras: string };
    surchargesMinor: string;
    discountsMinor: string;
    totalMinor: string;
    depositMinor: string;
    balanceMinor: string;
    balanceDueDate: string;
  };
  nextAction: { kind: NextActionKind; by: string | null };
  /** Whether this session may see personal data (bookings.customer.read): traveller names and emails. */
  personalData: boolean;
  /** Emails about this booking (never the address); null without bookings.customer.read. */
  emails: Array<{ id: string; subject: string; templateKey: string; status: string; sentAt: string | null; createdAt: string }> | null;
}

/** What is paid and still owed on a booking, from its payment plan (payments.payment.read). */
export interface BookingMoneySummary {
  /** false while there is no active plan item (a request not approved yet). */
  planned: boolean;
  paidMinor: string;
  outstandingMinor: string;
  overpaidMinor: string;
  nextDue: { kind: string; dueDate: string; amountMinor: string } | null;
  /** The due date of the last item not fully paid: "Balance due {date}". */
  lastDueDate: string | null;
}
