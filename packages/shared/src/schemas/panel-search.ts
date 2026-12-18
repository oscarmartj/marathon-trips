import { z } from 'zod';

// The search at the top of the staff panel (task 19.3). One read-only request; the answer holds a group only for each kind
// of record the caller may read, with at most PANEL_SEARCH_GROUP_SIZE hits and no total count.

export const PANEL_SEARCH_MIN = 2;
export const PANEL_SEARCH_MAX = 100;
export const PANEL_SEARCH_GROUP_SIZE = 5;

/**
 * The permissions each group needs, all of them. A caller without one gets neither the group nor any sign of it. Tasks
 * also need `common.table.use`, as the task table and `GET /admin/search` do (task 19.fix-4).
 */
export const PANEL_SEARCH_PERMISSIONS = {
  customers: ['bookings.customer.read'],
  bookings: ['bookings.booking.read'],
  races: ['catalogue.race.read'],
  packages: ['catalogue.package.read'],
  tasks: ['common.task.read', 'common.table.use'],
} as const satisfies Record<string, readonly string[]>;

export type PanelSearchType = keyof typeof PANEL_SEARCH_PERMISSIONS;
export const PANEL_SEARCH_TYPES = Object.keys(PANEL_SEARCH_PERMISSIONS) as PanelSearchType[];

/** POST, so the words typed (names, email addresses) never sit in a URL, a proxy log or the browser history. */
export const panelSearchRequestSchema = z.object({ q: z.string().trim().min(PANEL_SEARCH_MIN).max(PANEL_SEARCH_MAX) }).strict();
export type PanelSearchRequest = z.infer<typeof panelSearchRequestSchema>;

export interface PanelSearchCustomerHit { id: string; name: string; email: string }
export interface PanelSearchBookingHit { id: string; reference: string; status: string; raceName: string; year: number }
export interface PanelSearchRaceHit { id: string; name: string; city: string; status: string }
export interface PanelSearchPackageHit { id: string; name: string; raceName: string; year: number; saleStatus: string }
export interface PanelSearchTaskHit { id: string; title: string }

export type PanelSearchGroup =
  | { type: 'customers'; items: PanelSearchCustomerHit[]; more: boolean }
  | { type: 'bookings'; items: PanelSearchBookingHit[]; more: boolean }
  | { type: 'races'; items: PanelSearchRaceHit[]; more: boolean }
  | { type: 'packages'; items: PanelSearchPackageHit[]; more: boolean }
  | { type: 'tasks'; items: PanelSearchTaskHit[]; more: boolean };

export interface PanelSearchResult { groups: PanelSearchGroup[] }
