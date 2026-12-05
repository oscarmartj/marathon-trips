import { apiBase } from './api-proxy';
import { siteUrl } from './site';

export { FEATURED_REFRESH_PATH } from './featured-refresh-path';
export const FEATURED_MANAGE_PERMISSION = 'catalogue.race.manage';

export interface FeaturedRefreshDeps {
  fetchFn?: typeof fetch;
  revalidate: () => void;
}

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Task 15.1: after the panel changes the featured races, it asks this web server to show the change at once: forget the
 * cached featured list and mark the home page for a fresh render on its next visit. Same rules as the languages purge
 * (12.1): Origin and X-MT-CSRF, then the staff session is checked against the API and must hold the race permission.
 * The route changes caches only, never the list.
 */
export async function refreshFeaturedRaces(req: Request, deps: FeaturedRefreshDeps): Promise<Response> {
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
  if (!session.isOwner && !(session.permissions ?? []).includes(FEATURED_MANAGE_PERMISSION)) return json(403, { ok: false, code: 'forbidden' });
  deps.revalidate();
  return json(200, { ok: true });
}
