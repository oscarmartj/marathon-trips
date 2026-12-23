'use client';

import { useEffect } from 'react';

/**
 * Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, section 3.6): a page the browser brings back frozen (its back button)
 * holds an old payment plan, used keys or a closed form: it is loaded again.
 */
export function useReloadOnReturn(): void {
  useEffect(() => {
    const back = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
}
