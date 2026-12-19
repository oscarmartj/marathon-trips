import { DASHBOARD_NEEDS_PERMISSIONS } from '@mt/shared';
import type { DashboardNeedsYou, DashboardSectionKey, DashboardView } from '@mt/shared';
import { GATEWAYS_PAGE_HREF, TERMS_FACT_KEY, TERMS_PAGE_HREF, payReadinessLine, type PayLineItem } from './pay-readiness-panel';

// Helpers for the staff start page (task 5.6). Display only: every count, amount and date comes from the API, and nothing
// here adds anything up.

export type { DashboardView };

/** The order the sections appear in, which is also the order a person usually works through them. */
export const SECTION_ORDER: readonly DashboardSectionKey[] = ['newRequests', 'pendingPayments', 'tasks', 'stock', 'subscribers'];

/** The sections the API sent, in display order. */
export const presentSections = (view: DashboardView): DashboardSectionKey[] => SECTION_ORDER.filter((k) => view.sections[k] !== undefined);

const brisbane = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Australia/Brisbane' });

/** An instant as Brisbane time, such as "13 Nov 2026, 2:30 pm". */
export const formatInstant = (iso: string): string => brisbane.format(new Date(iso));

/** The race and year on one line, such as "Polar Circle Marathon 2026". */
export const tripLine = (raceName: string, year: number): string => `${raceName} ${year}`;

/** Where a booking is in the panel. */
export const bookingPath = (id: string): string => `/admin/bookings/${id}`;
export const editionPath = (id: string): string => `/admin/editions/${id}`;
export const racePath = (id: string): string => `/admin/races/${id}`;

// ---- Task 19.8: the "Needs you" list ----

export type { DashboardNeedsYou };

export interface NeedsLine {
  key: string;
  /** How many there are; null for a plain warning with no number ("Booking terms are not published"). */
  count: number | null;
  /** Copy key under `admin.dashboard.needs.`; it never depends on the number, so there is no plural to get wrong. */
  textKey: string;
  params?: Record<string, string | number>;
  href: string;
  /** `bad` for what is overdue or stops customers booking, `attention` for the rest. */
  tone: 'attention' | 'bad';
  /** Task 20.2: a full message key in place of `textKey` (the one-source facts: booking terms, "Can customers pay?"). */
  fullKey?: string;
  /** Task 20.2: the things to fix under the line, each with its link ("Can customers pay?" only). */
  sub?: PayLineItem[];
}

const line = (key: string, count: number | null, href: string, tone: NeedsLine['tone'] = 'attention', params?: NeedsLine['params'], textKey = key): NeedsLine => ({ key, count, textKey, href, tone, ...(params ? { params } : {}) });

/**
 * The one-line actions, in the order a person should work through them: what stops customers booking or paying, then what
 * is overdue, then what is coming up. Nothing is worked out here beyond choosing a link: every number is the API's, a source
 * that has nothing to say gives no line, and a source the session may not read is not in the answer, so it gives no line.
 */
/** Where the email lines point: the section that lists the customers behind them. */
export const EMAIL_TROUBLE_ANCHOR = '#dash-emails';

export function needsYouLines(view: DashboardView | null, extra: DashboardNeedsYou | null): NeedsLine[] {
  const s = view?.sections ?? {};
  const p = extra?.parts ?? {};
  const out: NeedsLine[] = [];
  const add = (l: NeedsLine | null) => { if (l) out.push(l); };
  const when = (count: number | undefined, make: (n: number) => NeedsLine) => (count && count > 0 ? make(count) : null);

  // Task 20.2 (criterion 7): the booking terms fact, in the one sentence every place uses.
  if (p.goLive && p.goLive.openPackages > 0 && !p.goLive.termsPublished) add({ ...line('terms', null, TERMS_PAGE_HREF, 'bad'), fullKey: TERMS_FACT_KEY });
  // Task 20.2 (criteria 1 and 3): "Can customers pay?", the line the go-live checklist and the gateways page show, when
  // there is something to fix. The terms are their own line just above, so they are not repeated under it.
  if (p.payment && p.goLive && p.goLive.openPackages > 0) {
    const pay = payReadinessLine([p.payment.readiness], true);
    const sub = pay.items.filter((i) => i.code !== 'terms_unpublished');
    if (pay.state === 'todo' && (sub.length > 0 || pay.nobody)) add({ ...line('payment', null, GATEWAYS_PAGE_HREF, pay.nobody ? 'bad' : 'attention', pay.values), fullKey: pay.key, sub });
  }
  if (p.goLive) add(when(p.goLive.openButHidden, (n) => line('hidden', n, p.goLive!.firstHiddenEditionId && n === 1 ? editionPath(p.goLive!.firstHiddenEditionId) : '/admin/races', 'attention')));
  add(when(s.newRequests?.total, (n) => line('requests', n, '/admin/bookings')));
  add(when(s.pendingPayments?.overdue, (n) => line('paymentsOverdue', n, '/admin/bookings', 'bad')));
  add(when(s.pendingPayments?.dueSoon, (n) => line('paymentsSoon', n, '/admin/bookings', 'attention', { days: s.pendingPayments!.horizonDays })));
  add(when(p.complaints?.toAcknowledge, (n) => line('complaintsAcknowledge', n, '/admin/complaints')));
  add(when(p.complaints?.overdueToResolve, (n) => line('complaintsLate', n, '/admin/complaints', 'bad')));
  add(when(p.supplierPayments?.overdue, (n) => line('suppliersOverdue', n, '/admin/suppliers/payments', 'bad')));
  add(when(p.supplierPayments?.dueSoon, (n) => line('suppliersSoon', n, '/admin/suppliers/payments', 'attention', { days: p.supplierPayments!.horizonDays })));
  add(when(p.waitlist?.expiringSoon, (n) => line('waitlistExpiring', n, '/admin/waitlist', 'bad')));
  add(when(p.waitlist ? p.waitlist.openOffers - p.waitlist.expiringSoon : undefined, (n) => line('waitlistOpen', n, '/admin/waitlist')));
  add(when(p.keyDates?.dueSoon, (n) => line('keyDates', n, '/admin/key-dates', 'attention', { days: p.keyDates!.horizonDays })));
  add(when(s.tasks?.overdue, (n) => line('tasksOverdue', n, '/admin/tasks', 'bad')));
  add(when(s.tasks?.dueSoon, (n) => line('tasksSoon', n, '/admin/tasks')));
  // `truncated`: only the newest drafts were compared, so say there may be more rather than imply this is all.
  add(when(p.priceChanges?.packages, (n) => line('priceChanges', n, p.priceChanges!.firstPackageId && n === 1 && !p.priceChanges!.truncated ? `/admin/packages/${p.priceChanges!.firstPackageId}` : '/admin/packages', 'attention', undefined, p.priceChanges!.truncated ? 'priceChangesMore' : 'priceChanges')));
  add(when(s.stock?.lowCount, (n) => line('stock', n, n === 1 && s.stock!.items[0] ? editionPath(s.stock!.items[0].editionId) : '/admin/races')));
  // Both lines jump to the list of affected customers further down the page (an anchor on this page).
  add(when(p.emails?.failed, (n) => line('emailsFailed', n, EMAIL_TROUBLE_ANCHOR, 'bad')));
  add(when(p.emails?.stuckQueued, (n) => line('emailsStuck', n, EMAIL_TROUBLE_ANCHOR)));
  return out;
}

/** The detail tables under the list: a section with nothing to show is not shown. */
export function detailSections(view: DashboardView): DashboardSectionKey[] {
  const s = view.sections;
  return presentSections(view).filter((k) => {
    switch (k) {
      case 'newRequests': return (s.newRequests?.items.length ?? 0) > 0;
      case 'pendingPayments': return (s.pendingPayments?.items.length ?? 0) > 0;
      case 'tasks': return (s.tasks?.items.length ?? 0) > 0;
      case 'stock': return (s.stock?.items.length ?? 0) > 0;
      case 'subscribers': return (s.subscribers?.confirmed ?? 0) + (s.subscribers?.pending ?? 0) > 0;
    }
  });
}

/** Whether the session may read anything the start page shows (a role with none gets a short note instead of an empty page). */
export const hasAnySource = (view: DashboardView | null, extra: DashboardNeedsYou | null): boolean =>
  (view ? presentSections(view).length > 0 : false) || (extra ? Object.keys(extra.parts).length > 0 : false);

/** Whether the session reads every source of the list (nothing is hidden from it by permission). */
export const seesEverySource = (view: DashboardView | null, extra: DashboardNeedsYou | null): boolean =>
  (view ? presentSections(view).length >= SECTION_ORDER.length : false) && (extra ? Object.keys(extra.parts).length >= Object.keys(DASHBOARD_NEEDS_PERMISSIONS).length : false);
