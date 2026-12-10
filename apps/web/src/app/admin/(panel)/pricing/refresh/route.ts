import { revalidatePath, revalidateTag } from 'next/cache';
import { FEATURED_RACES_TAG } from '@/lib/catalogue';
import { refreshPublicPrices } from '@/lib/prices-refresh';

// Task 17.4: purge after prices, rules, a sale status or a deposit change, so "from" prices show at once. POST only.
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return refreshPublicPrices(req, {
    revalidate: () => {
      revalidatePath('/[locale]/races/[slug]', 'page'); // race pages (package cards)
      revalidatePath('/[locale]/races', 'page'); // the race list
      revalidateTag(FEATURED_RACES_TAG, { expire: 0 }); // the featured list behind the home page cards
      revalidatePath('/[locale]', 'page'); // the home page
    },
  });
}
