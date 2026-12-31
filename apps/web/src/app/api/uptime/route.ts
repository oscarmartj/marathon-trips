import { apiBase } from '@/lib/api-proxy';
import { NOT_FOUND_POLICY } from '@/lib/csp';

// Task 24.6: the address an outside uptime watcher asks: is the site able to work (the web app, the API and its
// database)? /api/health next to it only says that the web process is up, and is what Docker asks about this container.
// It says nothing about why, and no cache keeps the answer. The page security headers come from next.config.mjs.
export const dynamic = 'force-dynamic';

/** A little more than the API gives its database (2 s), so it is the API that answers "no". */
const API_TIMEOUT_MS = 4_000;

async function serviceUp(): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase().replace(/\/$/, '')}/health`, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    const body = (await res.json()) as { status?: unknown };
    return res.status === 200 && body.status === 'ok';
  } catch {
    return false;
  }
}

export async function GET() {
  const up = await serviceUp();
  return Response.json(
    { status: up ? 'ok' : 'unavailable' },
    { status: up ? 200 : 503, headers: { 'Cache-Control': 'no-store', 'Content-Security-Policy': NOT_FOUND_POLICY } },
  );
}
