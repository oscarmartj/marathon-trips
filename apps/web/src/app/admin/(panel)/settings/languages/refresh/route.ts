import { revalidatePath } from 'next/cache';
import { refreshSiteLocales } from '@/lib/site-locales-refresh';

// Task 12.1: purge after the language switch changes. Never cached; POST only.
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  // Every page under the language layout is rendered afresh on its next visit (no stale copy).
  return refreshSiteLocales(req, { revalidate: () => revalidatePath('/[locale]', 'layout') });
}
