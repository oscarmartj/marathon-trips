export const dynamic = 'force-dynamic';

// "The web process is up", for the Docker health check of this container. It asks nothing of the API or the database:
// an outside watcher uses /api/uptime (task 24.6).
export function GET() {
  return Response.json({ status: 'ok' });
}
