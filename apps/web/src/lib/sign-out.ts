import { api } from './api-client';

/**
 * Ends the session on the server (task 22.6). True only when there is no session left: the server said so, or there was
 * none to end (401). Anything else, including no answer at all, means the visitor may still be signed in.
 */
export async function signOut(who: 'customer' | 'staff'): Promise<boolean> {
  try {
    const { status } = await api(`/auth/${who}/sign-out`, { method: 'POST', body: {} });
    return status === 200 || status === 401;
  } catch {
    return false;
  }
}
