'use client';

import { type ReactNode, useEffect, useRef } from 'react';

const WIDE = '(min-width: 48rem)';

/**
 * The menu behind a "Menu" button on a narrow screen and always open on a wide one. The server renders it open, so
 * without JavaScript nothing is hidden; once loaded, a narrow screen starts closed.
 */
export function MenuDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const q = window.matchMedia(WIDE);
    const sync = () => { if (ref.current) ref.current.open = q.matches; };
    sync();
    q.addEventListener('change', sync);
    return () => q.removeEventListener('change', sync);
  }, []);
  return (
    <details ref={ref} className="admin-menu-toggle" open>
      <summary className="btn admin-menu-toggle__button">{label}</summary>
      {children}
    </details>
  );
}
