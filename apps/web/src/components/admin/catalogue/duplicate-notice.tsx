'use client';
import { useEffect, useState } from 'react';
import { t } from '@/lib/i18n-admin';

// Task 16.4: a copy made by someone who may not manage prices has no price draft; the new package's page says so once.
export const PRICES_NOT_COPIED = 'pricesNotCopied';

/** Where the panel goes after a copy: the new package, flagged when its prices were not copied. */
export const duplicateRedirect = (newId: string, pricesCopied: boolean | undefined): string => `/admin/packages/${newId}${pricesCopied === false ? `?${PRICES_NOT_COPIED}=1` : ''}`;

export function PricesNotCopiedNotice({ show }: { show: boolean }) {
  return show ? <p className="notice" role="status">{t('admin.catalogue.packages.duplicatedNoPrices')}</p> : null;
}

/** Reads the flag from the address after the page has loaded (the page is built without it). */
export function PricesNotCopiedFromUrl() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    setShow(new URLSearchParams(window.location.search).get(PRICES_NOT_COPIED) === '1');
  }, []);

  return <PricesNotCopiedNotice show={show} />;
}
