'use client';

import { useEffect } from 'react';

/** Puts the focus on the page's title once it loads (task 20.4, criterion C6): a full page load in the middle of paying. */
export function FocusHeading({ id }: { id: string }) {
  useEffect(() => {
    document.getElementById(id)?.focus({ preventScroll: true });
  }, [id]);
  return null;
}
