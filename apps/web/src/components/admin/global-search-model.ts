// Task 19.3: the pure parts of the search at the top of the panel (what each hit says, where it opens, the keyboard and
// what is announced), kept apart from the component so they can be tested without a browser.
import type { PanelSearchGroup, PanelSearchType } from '@mt/shared';
import { statusLabel } from './kit/status-badge';
import { t } from '@/lib/i18n-admin';

/**
 * The fewest characters worth a search: PANEL_SEARCH_MIN of @mt/shared, copied here because a value import of @mt/shared
 * would bring zod into every panel page (zod probes `new Function`, which the CSP refuses). A test keeps the two equal.
 */
export const SEARCH_MIN = 2;

export interface SearchOption {
  /** DOM id, for aria-activedescendant. */
  id: string;
  type: PanelSearchType;
  href: string;
  primary: string;
  secondary: string;
}

export interface SearchSection {
  type: PanelSearchType;
  label: string;
  more: boolean;
  options: SearchOption[];
}

/** Where each kind of hit opens. A kind not listed here is not shown. */
const PATHS: Record<PanelSearchType, (id: string) => string> = {
  customers: (id) => `/admin/customers/${id}`,
  bookings: (id) => `/admin/bookings/${id}`,
  races: (id) => `/admin/races/${id}`,
  packages: (id) => `/admin/packages/${id}`,
  tasks: (id) => `/admin/tasks?open=${id}`,
};

function texts(g: PanelSearchGroup, i: number): { id: string; primary: string; secondary: string } {
  switch (g.type) {
    case 'customers': { const h = g.items[i]!; return { id: h.id, primary: h.name, secondary: h.email }; }
    case 'bookings': { const h = g.items[i]!; return { id: h.id, primary: h.reference, secondary: `${t('admin.search.booking', { race: h.raceName, year: h.year })} · ${statusLabel('booking', h.status)}` }; }
    case 'races': { const h = g.items[i]!; return { id: h.id, primary: h.name, secondary: `${h.city} · ${statusLabel('race', h.status)}` }; }
    case 'packages': { const h = g.items[i]!; return { id: h.id, primary: h.name, secondary: `${t('admin.search.package', { race: h.raceName, year: h.year })} · ${statusLabel('sale', h.saleStatus)}` }; }
    case 'tasks': { const h = g.items[i]!; return { id: h.id, primary: h.title, secondary: '' }; }
  }
}

/** The groups the API sent, as labelled sections of options; empty groups are left out. */
export function sectionsOf(groups: readonly PanelSearchGroup[], idPrefix: string): SearchSection[] {
  const out: SearchSection[] = [];
  for (const g of groups) {
    if (!(g.type in PATHS) || g.items.length === 0) continue;
    const options = g.items.map((_, i) => {
      const x = texts(g, i);
      return { id: `${idPrefix}-${g.type}-${i}`, type: g.type, href: PATHS[g.type](x.id), primary: x.primary, secondary: x.secondary };
    });
    out.push({ type: g.type, label: t(`admin.search.groups.${g.type}`), more: g.more, options });
  }
  return out;
}

export const optionsOf = (sections: readonly SearchSection[]): SearchOption[] => sections.flatMap((s) => s.options);

/** The option that a key moves to (-1: none chosen). Unhandled keys return null. */
export function moveActive(key: string, active: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case 'ArrowDown': return active < 0 || active >= count - 1 ? 0 : active + 1;
    case 'ArrowUp': return active <= 0 ? count - 1 : active - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/** What the live region says once an answer is in. */
export function announcement(sections: readonly SearchSection[], q: string): string {
  const n = optionsOf(sections).length;
  if (n === 0) return t('admin.search.none', { q });
  return n === 1 ? t('admin.search.countOne') : t('admin.search.count', { count: n });
}

/** `/` (outside a text field) or Ctrl+K / Cmd+K focus the search. */
export function isSearchShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; target: unknown }): boolean {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') return true;
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return false;
  const el = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  const tag = el?.tagName?.toUpperCase();
  return !(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable);
}
