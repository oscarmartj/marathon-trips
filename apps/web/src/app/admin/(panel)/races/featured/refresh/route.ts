import { revalidatePath, revalidateTag } from 'next/cache';
import { FEATURED_RACES_TAG } from '@/lib/catalogue';
import { refreshFeaturedRaces } from '@/lib/featured-refresh';

// Task 15.1: purge after the featured races change. Never cached; POST only.
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return refreshFeaturedRaces(req, {
    revalidate: () => {
      revalidateTag(FEATURED_RACES_TAG, { expire: 0 }); // the cached list from the API, expired now (not served stale)
      revalidatePath('/[locale]', 'page'); // the generated home page in every language
    },
  });
}
