import { cache } from 'react';
import { cookies } from 'next/headers';
import { apiBase } from './api-proxy';

export interface StaffSession {
  userId: string;
  email: string;
  isOwner: boolean;
  permissions: string[];
  /** End of the fresh-code window (a TOTP check in the last 5 minutes). */
  stepUpValidUntil: string | null;
  /** An owner whose session passed a TOTP check at sign-in: that check stands in for step-up, except on critical permissions. */
  stepUpBySession: boolean;
  /** The permissions held that would ask for an authenticator code right now (the API decides; the panel only shows). */
  freshCodeRequired: string[];
  /** Task 19.1: the modules that are switched on. A module that is off answers 404, so the menu hides its links. */
  enabledModules: string[];
  /** Task 24.4: the API runs with its background jobs off. */
  backgroundWorkPaused?: boolean;
}

/**
 * The staff session for the panel layout. Only for showing or redirecting: every API route checks the session and
 * permissions itself, whatever the page shows.
 */
export const getStaffSession = cache(async (): Promise<StaffSession | null> => {
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return null;
    const res = await fetch(`${apiBase()}/auth/staff/session`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store' });
    return res.ok ? ((await res.json()) as StaffSession) : null;
  } catch {
    return null;
  }
});
