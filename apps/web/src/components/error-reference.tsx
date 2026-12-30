'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ERROR_REFERENCE_EVENT } from '@/lib/error-reference';

/**
 * Task 24.1: the reference of an unexpected failure, for the customer to quote; it finds the failure in the API's log. The page
 * itself says what went wrong; this only adds the reference, and goes when it is closed or the visitor moves to another page.
 * The layouts give it its words: it is on every page, so it must not bring the message catalogues with it.
 */
export function ErrorReference({ label, close }: { label: string; close: string }) {
  const path = usePathname();
  const [reference, setReference] = useState<string | null>(null);
  useEffect(() => {
    function show(e: Event) {
      setReference(String((e as CustomEvent).detail));
    }
    window.addEventListener(ERROR_REFERENCE_EVENT, show);
    return () => window.removeEventListener(ERROR_REFERENCE_EVENT, show);
  }, []);
  useEffect(function forget() {
    setReference(null);
  }, [path]);
  return (
    <div className="error-reference-region" aria-live="polite">
      {reference ? (
        <div className="error-reference">
          <p>
            {label} <code>{reference}</code>
          </p>
          <button className="link-button" type="button" onClick={() => setReference(null)}>{close}</button>
        </div>
      ) : null}
    </div>
  );
}
