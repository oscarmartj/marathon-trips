import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adminNavGroups, adminNavPaths, canSee, currentNavPath, linkedOnlyRoutes, visibleGroups, type MenuSession } from './admin-nav';
import { adminRoutes } from './routes';
import { t } from './i18n-admin';

// Task 19.1. The route map of docs/research/admin-audit/A-navigation.md, section 1: 31 pages in the old menu and 18 pages
// reached only by links. It is written out here, not read from the code, so a page that drops out of the menu or loses its
// way in fails this test instead of silently disappearing.
const MENU_ROUTES_OF_THE_AUDIT = [
  '/admin', '/admin/races', '/admin/packages', '/admin/pricing', '/admin/cancellation-policies', '/admin/hotels', '/admin/suppliers',
  '/admin/suppliers/payments', '/admin/content', '/admin/bookings', '/admin/quotes', '/admin/templates', '/admin/complaints', '/admin/key-dates',
  '/admin/trip-lists', '/admin/reports', '/admin/waitlist', '/admin/automations', '/admin/tasks', '/admin/customers', '/admin/settings',
  '/admin/flags', '/admin/integrations', '/admin/api-docs', '/admin/gateways', '/admin/reconciliation', '/admin/customer-money',
  '/admin/trip-results', '/admin/staff', '/admin/account', '/admin/roles',
];
// Pages added to the menu after the audit, each with its task. Every audit page must still be there as well.
const MENU_ROUTES_ADDED = ['/admin/new-trip' /* 19.9 */, '/admin/failed-emails' /* 24.2 */];
const LINK_ONLY_ROUTES_OF_THE_AUDIT = [
  '/admin/races/[id]', '/admin/editions/[id]', '/admin/packages/[id]', '/admin/packages/[id]/preview', '/admin/packages/[id]/prices',
  '/admin/packages/[id]/prices/[versionId]', '/admin/cancellation-policies/[id]', '/admin/suppliers/[id]', '/admin/content/[kind]',
  '/admin/bookings/[id]', '/admin/quotes/[id]', '/admin/customers/[id]', '/admin/complaints/[id]', '/admin/automations/[id]',
  '/admin/settings/custom-fields', '/admin/settings/languages', '/admin/gateways/connect', '/admin/gateways/connect/[adapterKey]',
];

const panelDir = join(__dirname, '..', 'app', 'admin', '(panel)');
function panelPages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return panelPages(p);
    return name === 'page.tsx' ? ['/admin' + ('/' + relative(panelDir, p).split('\\').join('/')).replace(/\/?page\.tsx$/, '')] : [];
  });
}

const allEnabled = ['automations', 'integrations', 'keydates', 'reports', 'suppliers'];
const everything = (s: Partial<MenuSession>): MenuSession => ({ isOwner: false, permissions: [], enabledModules: allEnabled, ...s });
const pathsOf = (s: MenuSession | null) => visibleGroups(s).flatMap((g) => g.items.map((i) => i.path));

// Task 19.8: Money › Overview is one menu entry in place of Customer money and Trip results, which keep their pages and hang
// from it. Every route of the audit is still reachable: from a menu entry or from the entry it hangs from.
const MOVED_UNDER_MONEY_OVERVIEW = ['/admin/customer-money', '/admin/trip-results'];
const MENU_ROUTES_NOW = [...MENU_ROUTES_OF_THE_AUDIT.filter((r) => !MOVED_UNDER_MONEY_OVERVIEW.includes(r)), '/admin/money', ...MENU_ROUTES_ADDED];

describe('admin menu: the route map of the audit', () => {
  it('has the menu routes of the audit (Money › Overview in place of the two reports) and the pages added since, each once, in 7 groups', () => {
    expect(adminNavPaths).toHaveLength(30 + MENU_ROUTES_ADDED.length);
    expect(new Set(adminNavPaths).size).toBe(30 + MENU_ROUTES_ADDED.length);
    expect([...adminNavPaths].sort()).toEqual([...MENU_ROUTES_NOW].sort());
    expect(adminNavGroups.map((g) => g.key)).toEqual(['today', 'trips', 'bookings', 'money', 'website', 'settings', 'advanced']);
    expect(adminNavGroups.find((g) => g.key === 'money')!.items.map((i) => i.path)).toEqual(['/admin/money', '/admin/suppliers/payments', '/admin/gateways', '/admin/reconciliation']);
  });

  it('still reaches every one of the 31 menu pages and 18 link-only pages of the audit', () => {
    const reachable = new Set([...adminNavPaths, ...Object.keys(linkedOnlyRoutes)]);
    for (const r of [...MENU_ROUTES_OF_THE_AUDIT, ...LINK_ONLY_ROUTES_OF_THE_AUDIT]) expect(reachable.has(r), r).toBe(true);
  });

  it('keeps Advanced folded by default and nothing else', () => {
    expect(adminNavGroups.filter((g) => g.collapsed).map((g) => g.key)).toEqual(['advanced']);
  });

  it('agrees with the route table: the entries marked nav there are exactly the menu entries', () => {
    expect(adminRoutes.filter((r) => r.nav).map((r) => r.path).sort()).toEqual([...adminNavPaths].sort());
  });

  it('reaches the link-only pages from a menu entry that exists', () => {
    expect(Object.keys(linkedOnlyRoutes).sort()).toEqual([...LINK_ONLY_ROUTES_OF_THE_AUDIT, ...MOVED_UNDER_MONEY_OVERVIEW].sort());
    for (const [route, parent] of Object.entries(linkedOnlyRoutes)) expect(adminNavPaths, `${route} hangs from ${parent}`).toContain(parent);
  });

  it('fails when a panel page is neither in the menu nor reachable from it (every page.tsx under admin/(panel))', () => {
    const known = new Set([...adminNavPaths, ...Object.keys(linkedOnlyRoutes)]);
    const missing = panelPages(panelDir).filter((p) => !known.has(p));
    expect(missing).toEqual([]);
    expect(known.size).toBe(31 + MENU_ROUTES_ADDED.length + 18 + 1);
  });

  it('labels every entry and group through the translation layer', () => {
    for (const g of adminNavGroups) {
      expect(t(g.labelKey).length).toBeGreaterThan(0);
      for (const i of g.items) expect(t(i.labelKey).length).toBeGreaterThan(0);
    }
  });

  it('marks the menu entry a detail page belongs to', () => {
    expect(currentNavPath('/admin/bookings')).toBe('/admin/bookings');
    expect(currentNavPath('/admin/bookings/abc')).toBe('/admin/bookings');
    expect(currentNavPath('/admin/suppliers/payments')).toBe('/admin/suppliers/payments');
    expect(currentNavPath('/admin/suppliers/123')).toBe('/admin/suppliers');
    expect(currentNavPath('/admin/customer-money')).toBe('/admin/money');
    expect(currentNavPath('/admin/trip-results')).toBe('/admin/money');
    expect(currentNavPath('/admin/nowhere')).toBeNull();
  });
});

describe('admin menu: what a session is shown', () => {
  it('shows an owner every link while every module is on', () => {
    expect(pathsOf(everything({ isOwner: true })).sort()).toEqual([...MENU_ROUTES_NOW].sort());
  });

  it('shows "New trip" (task 19.9) only to a session that may create races', () => {
    expect(pathsOf(everything({ permissions: ['catalogue.race.read'] }))).not.toContain('/admin/new-trip');
    expect(pathsOf(everything({ permissions: ['catalogue.race.read', 'catalogue.race.manage'] }))).toContain('/admin/new-trip');
  });

  it('shows a role with no permissions only the pages that need none, and no empty group', () => {
    const shown = pathsOf(everything({}));
    expect(shown.sort()).toEqual(['/admin/account', '/admin/settings']);
    expect(visibleGroups(everything({})).map((g) => g.key)).toEqual(['settings']);
  });

  it('shows without a session only the pages that need no permission and no module', () => {
    expect(pathsOf(null).sort()).toEqual(['/admin/account', '/admin/settings']);
  });

  it('shows the links a permission opens, and only those', () => {
    const shown = pathsOf(everything({ permissions: ['bookings.booking.read', 'platform.flag.read'] }));
    expect(shown).toContain('/admin/bookings');
    expect(shown).toContain('/admin/flags');
    expect(shown).not.toContain('/admin/customers');
    expect(shown).not.toContain('/admin/staff');
  });

  it('hides the links of a module that is switched off, for the owner too, and shows them again when it is on', () => {
    const owner = (enabledModules: string[]) => pathsOf(everything({ isOwner: true, enabledModules }));
    const off = owner(['automations', 'integrations', 'reports']);
    for (const p of ['/admin/suppliers', '/admin/suppliers/payments', '/admin/key-dates']) expect(off).not.toContain(p);
    for (const p of ['/admin/automations', '/admin/integrations', '/admin/reports']) expect(off).toContain(p);
    expect(owner(allEnabled)).toContain('/admin/suppliers');
  });

  it('needs the permission and the module together', () => {
    const suppliers = adminNavGroups.flatMap((g) => g.items).find((i) => i.path === '/admin/suppliers')!;
    expect(canSee(suppliers, everything({ permissions: ['suppliers.supplier.read'], enabledModules: [] }))).toBe(false);
    expect(canSee(suppliers, everything({ permissions: [], enabledModules: ['suppliers'] }))).toBe(false);
    expect(canSee(suppliers, everything({ permissions: ['suppliers.supplier.read'], enabledModules: ['suppliers'] }))).toBe(true);
  });
});
