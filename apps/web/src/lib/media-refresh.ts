import { apiBase } from './api-proxy';
import { siteUrl } from './site';

export { MEDIA_REFRESH_PATH } from './media-refresh-path';
export const MEDIA_MANAGE_PERMISSION = 'catalogue.media.manage';

export interface MediaRefreshDeps {
  fetchFn?: typeof fetch;
  revalidate: () => void;
}

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Task 15.2a (plan docs/plans/15.2-race-media.md, section 6): after the panel changes a race's images, it asks this web
 * server to show the change at once: race pages, the race list and the home page (featured cards) render afresh on their
 * next visit. Image files never need purging (new content means new keys). Same rules as the other purges (12.1, 15.1):
 * Origin and X-MT-CSRF, then the staff session is checked against the API and must hold catalogue.media.manage.
 */
export function refreshRaceMedia(req: Request, deps: MediaRefreshDeps): Promise<Response> {
  return purgeForStaff(req, deps, [MEDIA_MANAGE_PERMISSION]);
}

/** The checks every panel purge shares: Origin and X-MT-CSRF, then a staff session (owner, or any of `allowed`). */
export async function purgeForStaff(req: Request, deps: MediaRefreshDeps, allowed: readonly string[]): Promise<Response> {
  if (req.headers.get('origin') !== siteUrl() || req.headers.get('x-mt-csrf') !== '1') return json(403, { ok: false, code: 'csrf_rejected' });
  const cookie = req.headers.get('cookie');
  if (!cookie) return json(401, { ok: false, code: 'unauthorised' });
  const fetchFn = deps.fetchFn ?? fetch;
  let session: { isOwner?: boolean; permissions?: string[] };
  try {
    const res = await fetchFn(`${apiBase()}/auth/staff/session`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (res.status === 401 || res.status === 403) return json(401, { ok: false, code: 'unauthorised' });
    if (!res.ok) return json(503, { ok: false, code: 'api_unavailable' });
    session = (await res.json()) as typeof session;
  } catch {
    return json(503, { ok: false, code: 'api_unavailable' });
  }
  if (!session.isOwner && !(session.permissions ?? []).some((p) => allowed.includes(p))) return json(403, { ok: false, code: 'forbidden' });
  deps.revalidate();
  return json(200, { ok: true });
}
