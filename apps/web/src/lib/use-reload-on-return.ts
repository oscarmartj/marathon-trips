'use client';

import { useEffect } from 'react';

type Page = Pick<Window, 'addEventListener' | 'removeEventListener'> & { location: Pick<Location, 'reload'> };

/** Loads `page` again when the browser brings it back frozen. Returns what stops it. */
export function reloadOnReturn(page: Page): () => void {
  const back = (e: PageTransitionEvent) => {
    if (e.persisted) page.location.reload();
  };
  page.addEventListener('pageshow', back);
  return () => page.removeEventListener('pageshow', back);
}

/**
 * Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, section 3.6): a page the browser brings back frozen (its back button)
 * holds an old payment plan, used keys or a closed form: it is loaded again.
 */
export function useReloadOnReturn(): void {
  useEffect(() => reloadOnReturn(window), []);
}
