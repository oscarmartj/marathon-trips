import type { PayReadinessView } from './pay-readiness';

// The staff start page (task 5.6). Types only: the page is read-only, and each section is present only when the caller holds
// the permission that reads what it shows. Money is a string of digits in minor units with its currency, as the API
// states it; dates are YYYY-MM-DD or ISO instants.

export const DASHBOARD_PERMISSIONS = {
  newRequests: 'bookings.booking.read',
  pendingPayments: 'payments.payment.read',
  stock: 'catalogue.package.read',
  subscribers: 'alerts.subscription.read',
  tasks: 'common.task.read',
} as const;

export type DashboardSectionKey = keyof typeof DASHBOARD_PERMISSIONS;

export interface DashboardNewRequest {
  id: string;
  reference: string;
  requestedAt: string;
  requestExpiresAt: string;
  raceName: string;
  year: number;
  packageName: string;
}

export interface DashboardPendingPayment {
  bookingId: string;
  reference: string;
  kind: 'deposit' | 'balance' | 'instalment' | 'adjustment' | 'penalty';
  sequence: number;
  dueDate: string;
  amountDueMinor: string;
  currency: string;
  overdue: boolean;
}

export interface DashboardStockPool {
  id: string;
  kind: 'entry' | 'room' | 'extra';
  label: string;
  capacity: number;
  remaining: number;
  lowStock: boolean;
  editionId: string;
  year: number;
  raceName: string;
}

export interface DashboardRaceSubscribers {
  raceId: string;
  slug: string;
  raceName: string;
  confirmed: number;
  pending: number;
}

export interface DashboardTask {
  id: string;
  title: string;
  dueAt: string;
  overdue: boolean;
}

export interface DashboardView {
  /** Today in Brisbane. */
  today: string;
  generatedAt: string;
  sections: {
    newRequests?: { total: number; items: DashboardNewRequest[] };
    pendingPayments?: { overdue: number; dueSoon: number; horizonDays: number; truncated: boolean; items: DashboardPendingPayment[] };
    stock?: { lowCount: number; items: DashboardStockPool[] };
    subscribers?: { confirmed: number; pending: number; races: DashboardRaceSubscribers[] };
    tasks?: { overdue: number; dueSoon: number; items: DashboardTask[] };
  };
}

/** How many rows each list on the page shows. */
export const DASHBOARD_LIST_SIZE = 8;
/** Open tasks due within this many days count as "due soon". */
export const DASHBOARD_TASK_DAYS = 7;

/**
 * Task 19.8: what the start page's "Needs you" list adds to the five sections above. Every part is optional: it is present
 * only when the caller holds the permission that reads the data behind it (and, for key dates and supplier payments,
 * while that module is on), so a part that is missing says nothing, not even a count of zero. Counts only: no names, no
 * amounts and no addresses.
 */
export const DASHBOARD_NEEDS_PERMISSIONS = {
  complaints: ['complaints.complaint.read'],
  keyDates: ['keydates.date.read'],
  supplierPayments: ['suppliers.cost.read'],
  waitlist: ['waitlist.entry.read'],
  emails: ['bookings.customer.read'],
  goLive: ['catalogue.package.read', 'catalogue.race.read'],
  priceChanges: ['catalogue.package.read', 'pricing.priceVersion.read'],
  payment: ['payments.providerAccount.read'],
} as const;

export type DashboardNeedsPart = keyof typeof DASHBOARD_NEEDS_PERMISSIONS;

/** Days ahead that count as "coming up" for key dates and supplier payments. */
export const DASHBOARD_NEEDS_DAYS = 7;

export interface DashboardNeedsYou {
  /** Today in Brisbane. */
  today: string;
  generatedAt: string;
  parts: {
    /** Complaints still to acknowledge, and open ones past their resolve date. */
    complaints?: { toAcknowledge: number; overdueToResolve: number };
    /** Key dates and held-place release dates from today to `horizonDays` ahead. */
    keyDates?: { dueSoon: number; horizonDays: number };
    /** Costs owed to suppliers: past due, and falling due within `horizonDays`. */
    supplierPayments?: { overdue: number; dueSoon: number; horizonDays: number };
    /** Waiting-list offers waiting for an answer, and the ones that lapse within two days. */
    waitlist?: { openOffers: number; expiringSoon: number };
    /** Emails about a customer that are failed or stuck in the queue (older than 15 minutes), from the last 14 days; who they are is `DashboardEmailTrouble`. */
    emails?: { stuckQueued: number; failed: number };
    /** Packages open for booking, how many of them visitors cannot see, and whether booking terms are published. */
    goLive?: { openPackages: number; openButHidden: number; firstHiddenEditionId: string | null; termsPublished: boolean };
    /** Packages with price changes saved but not published (at most the 20 most recent drafts are checked; `truncated` says there were more). */
    priceChanges?: { packages: number; firstPackageId: string | null; truncated: boolean };
    /** Task 20.2: "Can customers pay?" for the main currency (one source with the go-live checklist and the gateways page). */
    payment?: { readiness: PayReadinessView };
  };
}

/** Task 19.fix-7: the customers behind the "emails" line, newest trouble first, at most 10. Names are staff-visible to `bookings.customer.read`. */
export interface DashboardEmailTrouble {
  generatedAt: string;
  items: Array<{ customerId: string; name: string; failed: number; stuckQueued: number }>;
  /** True when more customers than `items` have emails in trouble. */
  more: boolean;
}
