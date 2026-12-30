'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { ERROR_REFERENCE_EVENT } from '@/lib/unanswered';

/**
 * Task 24.1: the reference of an unexpected failure, for the customer to quote; it finds the failure in the API's log. The page
 * itself says what went wrong; this only adds the reference, and goes when it is closed or the visitor moves to another page.
 */
export function ErrorReference() {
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
            {t('common.errorReference')} <code>{reference}</code>
          </p>
          <button className="link-button" type="button" onClick={() => setReference(null)}>{t('common.closeReference')}</button>
        </div>
      ) : null}
    </div>
  );
}
