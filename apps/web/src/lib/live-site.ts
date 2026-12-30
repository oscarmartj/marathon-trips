import type { LiveSiteSwitch } from '@mt/shared';
import type { ApiResult } from './api-client';

// Task 23.7. Which switches a live site needs is the API's list; the panel only shows what it sent.

/** Whether to ask at all: the API refuses anyone else, this only avoids a request that is bound to be refused. */
export function canReadSwitches(session: { isOwner: boolean; permissions: readonly string[] } | null): boolean {
  return !!session && (session.isOwner || session.permissions.includes('platform.flag.read'));
}

/** `null` means it could not be checked. A refusal shows nothing. */
export function liveSiteSwitches(r: ApiResult<unknown>): LiveSiteSwitch[] | null {
  if (r.status === 403) return [];
  return r.status === 200 && Array.isArray(r.body) ? (r.body as LiveSiteSwitch[]) : null;
}
