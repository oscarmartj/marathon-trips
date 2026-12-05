import { revalidatePath, revalidateTag } from 'next/cache';
import { FEATURED_RACES_TAG } from '@/lib/catalogue';
import { refreshRaceMedia } from '@/lib/media-refresh';

// Task 15.2a: purge after a race's images or videos change. Never cached; POST only.
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return refreshRaceMedia(req, {
    revalidate: () => {
      revalidatePath('/[locale]/races/[slug]', 'page'); // race pages (header image, gallery)
      revalidatePath('/[locale]/races', 'page'); // the race list (cards)
      revalidateTag(FEATURED_RACES_TAG, { expire: 0 }); // the featured list behind the home page cards
      revalidatePath('/[locale]', 'page'); // the home page
    },
  });
}
