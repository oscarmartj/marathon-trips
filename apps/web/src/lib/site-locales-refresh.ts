import { apiBase } from './api-proxy';
import { reloadSiteLocales } from './site-locales';
import { siteUrl } from './site';


export { REFRESH_PATH } from './site-locales-refresh-path';
export const LOCALE_MANAGE_PERMISSION = 'content.locale.manage';

export interface RefreshDeps {
  fetchFn?: typeof fetch;
  revalidate: () => void;
}

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Task 12.1 (criterion f): after the panel changes the served languages, it asks this web server to show the change at
 * once: forget the loader's list (shared with the proxy) and mark every generated page for a fresh render on its next
 * visit. Same CSRF rule as the API (Origin and X-MT-CSRF); the staff session is checked against the API and must hold the
 * switch permission. Nothing changes unless every check passes; the route changes caches only, never the setting.
 */
export async function refreshSiteLocales(req: Request, deps: RefreshDeps): Promise<Response> {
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
  if (!session.isOwner && !(session.permissions ?? []).includes(LOCALE_MANAGE_PERMISSION)) return json(403, { ok: false, code: 'forbidden' });
  // Read the new list now, so the proxy uses it from the next request, then mark the pages. If the API cannot answer,
  // the old list stays for at most 30 seconds more and the panel says so.
  const { locales, ok } = await reloadSiteLocales({ fetchFn });
  deps.revalidate();
  return ok ? json(200, { ok: true, locales }) : json(503, { ok: false, code: 'api_unavailable', locales });
}
