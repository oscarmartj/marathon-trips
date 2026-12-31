import { MONEY_OVERVIEW_PERMISSIONS } from './money-overview';

// Task 19.1: the one source of the admin menu. The sidebar, the "which group is open" rule and the route-map test all
// read this file. Routes do not change: this only says how they are grouped and who is shown the link.
//
// The menu only shapes what is shown. Every API call checks the session, the permission and the module flag itself, so
// a URL typed by hand is protected exactly as before.

export interface NavItem {
  path: string;
  labelKey: string;
  /** The session must hold at least one of these (the read permission of the page's main list). Empty: any staff session. */
  anyOf: readonly string[];
  /** A module that can be switched off (`module.<key>` flag). While it is off its routes answer 404, so the link is hidden. */
  module?: string;
}

export interface NavGroup {
  key: 'today' | 'trips' | 'bookings' | 'money' | 'website' | 'settings' | 'advanced';
  labelKey: string;
  /** Closed unless the current page is inside it. */
  collapsed?: boolean;
  items: readonly NavItem[];
}

const item = (path: string, labelKey: string, anyOf: readonly string[] = [], module?: string): NavItem => ({ path, labelKey, anyOf, ...(module ? { module } : {}) });

export const adminNavGroups: readonly NavGroup[] = [
  {
    key: 'today', labelKey: 'admin.nav.groups.today', items: [
      item('/admin', 'admin.nav.dashboard', ['dashboard.home.read']),
      item('/admin/tasks', 'admin.nav.tasks', ['common.task.read']),
      item('/admin/key-dates', 'admin.nav.keydates', ['keydates.date.read'], 'keydates'),
    ],
  },
  {
    key: 'trips', labelKey: 'admin.nav.groups.trips', items: [
      item('/admin/new-trip', 'admin.nav.newTrip', ['catalogue.race.manage']),
      item('/admin/races', 'admin.nav.races', ['catalogue.race.read']),
      item('/admin/packages', 'admin.nav.packages', ['catalogue.package.read']),
      item('/admin/hotels', 'admin.nav.hotels', ['catalogue.package.read']),
      item('/admin/suppliers', 'admin.nav.suppliers', ['suppliers.supplier.read'], 'suppliers'),
      item('/admin/pricing', 'admin.nav.pricing', ['pricing.rule.read', 'pricing.promoCode.read']),
      item('/admin/cancellation-policies', 'admin.nav.cancellationPolicies', ['pricing.cancellationPolicy.read']),
      item('/admin/trip-lists', 'admin.nav.triplists', ['tripops.lists.read']),
    ],
  },
  {
    key: 'bookings', labelKey: 'admin.nav.groups.bookings', items: [
      item('/admin/bookings', 'admin.nav.bookings', ['bookings.booking.read']),
      item('/admin/quotes', 'admin.nav.quotes', ['crm.quote.read']),
      item('/admin/customers', 'admin.nav.customers', ['bookings.customer.read']),
      item('/admin/waitlist', 'admin.nav.waitlist', ['waitlist.entry.read']),
      item('/admin/complaints', 'admin.nav.complaints', ['complaints.complaint.read']),
    ],
  },
  {
    key: 'money', labelKey: 'admin.nav.groups.money', items: [
      item('/admin/money', 'admin.nav.money', MONEY_OVERVIEW_PERMISSIONS),
      item('/admin/suppliers/payments', 'admin.nav.supplierPayments', ['suppliers.cost.read'], 'suppliers'),
      item('/admin/gateways', 'admin.nav.gateways', ['payments.providerAccount.read', 'payments.method.read']),
      item('/admin/reconciliation', 'admin.nav.reconciliation', ['payments.reconciliation.read']),
    ],
  },
  {
    key: 'website', labelKey: 'admin.nav.groups.website', items: [
      item('/admin/content', 'admin.nav.content', ['content.content.read']),
      item('/admin/templates', 'admin.nav.templates', ['templates.template.read']),
      item('/admin/failed-emails', 'admin.nav.failedEmails', ['platform.mail.resend']),
      item('/admin/reports', 'admin.nav.reports', ['reports.report.read', 'reports.funnel.read'], 'reports'),
    ],
  },
  {
    key: 'settings', labelKey: 'admin.nav.groups.settings', items: [
      item('/admin/settings', 'admin.nav.settings'),
      item('/admin/staff', 'admin.nav.staff', ['access.user.read']),
      item('/admin/roles', 'admin.nav.roles', ['access.role.read']),
      item('/admin/account', 'admin.nav.account'),
    ],
  },
  {
    key: 'advanced', labelKey: 'admin.nav.groups.advanced', collapsed: true, items: [
      item('/admin/automations', 'admin.nav.automations', ['automations.rule.read'], 'automations'),
      item('/admin/integrations', 'admin.nav.integrations', ['integrations.apiKey.read', 'integrations.webhook.read'], 'integrations'),
      item('/admin/api-docs', 'admin.nav.apiDocs', ['platform.system.read']),
      item('/admin/flags', 'admin.nav.flags', ['platform.flag.read']),
    ],
  },
];

/**
 * Pages with no menu entry of their own and the menu entry they are reached from (docs/research/admin-audit/A-navigation.md,
 * section 1b). The key is the route path as in `adminRoutes`. The menu highlights the parent while one of these is open.
 */
export const linkedOnlyRoutes: Readonly<Record<string, string>> = {
  '/admin/races/[id]': '/admin/races',
  '/admin/editions/[id]': '/admin/races',
  '/admin/packages/[id]': '/admin/packages',
  '/admin/packages/[id]/preview': '/admin/packages',
  '/admin/packages/[id]/prices': '/admin/packages',
  '/admin/packages/[id]/prices/[versionId]': '/admin/packages',
  '/admin/cancellation-policies/[id]': '/admin/cancellation-policies',
  '/admin/suppliers/[id]': '/admin/suppliers',
  '/admin/content/[kind]': '/admin/content',
  '/admin/bookings/[id]': '/admin/bookings',
  '/admin/quotes/[id]': '/admin/quotes',
  '/admin/customers/[id]': '/admin/customers',
  '/admin/complaints/[id]': '/admin/complaints',
  '/admin/automations/[id]': '/admin/automations',
  '/admin/settings/custom-fields': '/admin/settings',
  '/admin/settings/languages': '/admin/settings',
  '/admin/gateways/connect': '/admin/gateways',
  // Task 19.8: the two reports are sections of Money › Overview and keep their own pages.
  '/admin/customer-money': '/admin/money',
  '/admin/trip-results': '/admin/money',
  '/admin/gateways/connect/[adapterKey]': '/admin/gateways',
};

/** The part of the staff session the menu needs. */
export interface MenuSession {
  isOwner: boolean;
  permissions: readonly string[];
  /** Names of the modules that are switched on. */
  enabledModules: readonly string[];
}

/** Whether the session is shown this link. */
export function canSee(it: NavItem, s: MenuSession | null): boolean {
  if (!s) return it.anyOf.length === 0 && !it.module;
  if (it.module && !s.enabledModules.includes(it.module)) return false;
  if (it.anyOf.length === 0) return true;
  return s.isOwner || it.anyOf.some((p) => s.permissions.includes(p));
}

/** The groups the session can open, without empty groups. Without a session only the pages that need no permission remain. */
export function visibleGroups(s: MenuSession | null): NavGroup[] {
  return adminNavGroups
    .map((g) => ({ ...g, items: g.items.filter((i) => canSee(i, s)) }))
    .filter((g) => g.items.length > 0);
}

/** Every menu path, in menu order. */
export const adminNavPaths: readonly string[] = adminNavGroups.flatMap((g) => g.items.map((i) => i.path));

/**
 * The menu entry that stands for the page being shown: the page itself, else the entry it hangs from, else the longest
 * menu path that is a prefix of it. Returns null when nothing matches.
 */
export function currentNavPath(path: string): string | null {
  if (adminNavPaths.includes(path)) return path;
  // A page without an entry of its own whose path has no placeholder (the two money reports, languages).
  const hung = linkedOnlyRoutes[path];
  if (hung) return hung;
  const prefixes = adminNavPaths.filter((p) => p !== '/admin' && path.startsWith(`${p}/`)).sort((a, b) => b.length - a.length);
  return prefixes[0] ?? null;
}
