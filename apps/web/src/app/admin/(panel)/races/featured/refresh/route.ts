import { revalidatePath, revalidateTag } from 'next/cache';
import { FEATURED_RACES_TAG, RACE_COLLECTIONS_TAG } from '@/lib/catalogue';
import { refreshFeaturedRaces } from '@/lib/featured-refresh';

// Task 15.1: purge after the featured races change; task 17.5: and after the race collections change (same permission). Never cached; POST only.
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return refreshFeaturedRaces(req, {
    revalidate: () => {
      revalidateTag(FEATURED_RACES_TAG, { expire: 0 }); // the cached list from the API, expired now (not served stale)
      revalidateTag(RACE_COLLECTIONS_TAG, { expire: 0 }); // the collection links on the home page
      revalidatePath('/[locale]', 'page'); // the generated home page in every language
    },
  });
}
