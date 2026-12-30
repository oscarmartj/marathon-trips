'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { t, lp } from '@/lib/i18n';
import { signOut } from '@/lib/sign-out';
import { Status } from './field';

/** Placeholder for the customer area (task 5.1): who is signed in, and signing out. */
export function AccountSummary() {
  // Null: there is no session. 'unknown': the server could not say, so the visitor may well be signed in.
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<{ email: string }>('/auth/customer/session').then(
      (r) => setEmail(r.status === 200 ? r.body.email : r.status === 401 ? null : 'unknown'),
      () => setEmail('unknown'),
    );
  }, []);

  // The whole page is loaded again, so nothing read with the session (the bookings) stays on screen.
  async function leave() {
    setFailed(false);
    if (await signOut('customer')) window.location.reload();
    else setFailed(true);
  }

  if (email === undefined) return null;
  if (email === null) {
    return (
      <p>
        {t('auth.customer.notSignedIn')} <a href={lp('/account/sign-in')}>{t('auth.customer.signInLink')}</a>
      </p>
    );
  }
  return (
    <div className="stack">
      {email === 'unknown' ? <Status message={t('auth.customer.sessionUnknown')} /> : <p>{t('auth.customer.signedInAs', { email })}</p>}
      <Status message={failed ? t('auth.customer.signOutFailed') : null} />
      <button className="btn" type="button" onClick={() => void leave()}>
        {t('auth.customer.signOut')}
      </button>
    </div>
  );
}
