'use client';

import { useEffect, useState } from 'react';
import { referenceInEmbeddedPath } from '@/lib/embedded-page';
import { t, lp } from '@/lib/i18n';

/** The ways on from the embedded page's 404: the reference is only in the address, read once the page is in the browser. */
export function EmbeddedNotFoundLinks() {
  const [reference, setReference] = useState<string | null>(null);
  useEffect(() => {
    setReference(referenceInEmbeddedPath(window.location.pathname));
  }, []);
  return (
    <>
      {reference ? <p><a className="btn" href={lp(`/checkout/${encodeURIComponent(reference)}`)}>{t('embeddedPage.backToCheckout')}</a></p> : null}
      <p><a className="link-block" href={lp('/account')}>{t('embeddedPage.yourBookings')}</a></p>
    </>
  );
}
