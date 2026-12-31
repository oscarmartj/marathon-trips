'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, takeFragmentToken } from '@/lib/api-client';
import { t, lp } from '@/lib/i18n';
import { Status } from '../auth/field';
import { serverFailureText } from '@/lib/unanswered';

/**
 * Reads the token from the URL fragment and only uses it up when the person presses the button, so a mail scanner
 * that opens the link confirms nobody.
 */
export function AlertConfirm() {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<'checking' | 'ready' | 'done' | 'invalid'>('checking');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const tk = takeFragmentToken();
    setToken(tk);
    setState(tk ? 'ready' : 'invalid');
  }, []);

  async function confirm() {
    const r = await api('/alerts/confirm', { method: 'POST', body: { token } });
    // The link may be perfectly good when it is the server that failed (task 24.1).
    const failure = serverFailureText(r.status);
    setError(failure);
    if (!failure) setState(r.status === 200 ? 'done' : 'invalid');
  }

  if (state === 'checking') return <p role="status">{t('alerts.confirm.checking')}</p>;
  if (state === 'done') return <Status tone="info" message={t('alerts.confirm.done')} />;
  if (state === 'invalid') {
    return (
      <div className="stack">
        <Status message={t('alerts.confirm.invalid')} />
        <Link className="link-block" href={lp('/races')}>{t('alerts.confirm.browse')}</Link>
      </div>
    );
  }
  return (
    <div className="stack">
      <Status message={error} />
      <button className="btn" type="button" onClick={confirm}>
        {t('alerts.confirm.button')}
      </button>
    </div>
  );
}
