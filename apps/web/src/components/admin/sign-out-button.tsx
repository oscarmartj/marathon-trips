'use client';

import { useState } from 'react';
import { t } from '@/lib/i18n-admin';
import { signOut } from '@/lib/sign-out';
import { Status } from '../auth/field';

export function SignOutButton() {
  const [failed, setFailed] = useState(false);
  async function leave() {
    setFailed(false);
    // A full load of the sign-in page: nothing of the panel stays in the page.
    if (await signOut('staff')) window.location.assign('/admin/sign-in');
    else setFailed(true);
  }
  return (
    <>
      <Status message={failed ? t('admin.nav.signOutFailed') : null} />
      <button type="button" className="btn btn--accent" onClick={() => void leave()}>
        {t('admin.nav.signOut')}
      </button>
    </>
  );
}
