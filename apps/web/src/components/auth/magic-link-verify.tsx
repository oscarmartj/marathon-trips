'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, takeFragmentToken } from '@/lib/api-client';
import { takeReturnTo } from '@/lib/booking-request';
import { t, lp } from '@/lib/i18n';
import { Field, Status } from './field';
import { serverFailureText } from '@/lib/unanswered';

/**
 * Reads the token from the URL fragment and only uses it up when the person presses the button (M4), so a mail
 * scanner that opens the link signs nobody in.
 */
export function MagicLinkVerify() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [state, setState] = useState<'checking' | 'ready' | 'invalid' | 'second_factor'>('checking');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The link may be perfectly good when it is the server that failed (task 24.1). */
  const fail = (status: number) => {
    setError(serverFailureText(status));
    setState('invalid');
  };

  useEffect(() => {
    const tk = takeFragmentToken();
    setToken(tk);
    if (!tk) {
      setState('invalid');
      return;
    }
    api<{ email: string }>('/auth/customer/magic-link/inspect', { method: 'POST', body: { token: tk } }).then((r) => {
      if (r.status === 200) {
        setEmail(r.body.email);
        setState('ready');
      } else fail(r.status);
    });
  }, []);

  const done = () => window.location.assign(takeReturnTo(window.localStorage) ?? lp('/account'));

  async function confirm() {
    const r = await api('/auth/customer/magic-link/verify', { method: 'POST', body: { token } });
    // Task 10.3: with two-step verification on, the link only opens the second step (its cookie is set by the API).
    if (r.status === 200 && r.body.next === 'second_factor') setState('second_factor');
    // Back to the booking request that sent the person here (task 2.4), if any and if it is one of our request pages.
    else if (r.status === 200) done();
    else fail(r.status);
  }

  async function secondFactor(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const raw = String(new FormData(e.currentTarget).get('signInCode') ?? '').trim();
    const r = await api('/auth/customer/sign-in/second-factor', { method: 'POST', body: recovery ? { recoveryCode: raw } : { code: raw.replace(/\s/g, '') } });
    if (r.status === 200) done();
    else if (r.body.code === 'mfa_expired') {
      setError(null);
      setState('invalid');
    }
    else setError(r.status === 429 ? t('auth.customer.secondFactor.rateLimited') : serverFailureText(r.status) ?? t('auth.customer.secondFactor.invalid'));
  }

  if (state === 'checking') return <p role="status">{t('auth.customer.checking')}</p>;
  if (state === 'invalid') {
    return (
      <div className="stack">
        <Status message={error ?? t('auth.customer.invalidLink')} />
        <a href={lp('/account/sign-in')}>{t('auth.customer.requestNew')}</a>
      </div>
    );
  }
  if (state === 'second_factor') {
    return (
      <form method="post" className="card stack form" onSubmit={secondFactor} aria-labelledby="second-factor-title">
        <h2 id="second-factor-title">{t('auth.customer.secondFactor.heading')}</h2>
        <p>{t('auth.customer.secondFactor.help')}</p>
        <Status message={error} />
        {recovery ? (
          <Field key="recovery" label={t('auth.customer.secondFactor.recoveryLabel')} id="signInCode" autoComplete="off" maxLength={24} required autoFocus />
        ) : (
          <Field key="code" label={t('auth.customer.secondFactor.codeLabel')} id="signInCode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
        )}
        <button className="link-button" type="button" onClick={() => setRecovery(!recovery)}>
          {recovery ? t('auth.customer.secondFactor.useApp') : t('auth.customer.secondFactor.useRecovery')}
        </button>
        <div className="actions">
          <button className="btn" type="submit">{t('auth.customer.secondFactor.submit')}</button>
        </div>
      </form>
    );
  }
  return (
    <button className="btn" type="button" onClick={confirm}>
      {t('auth.customer.continueAs', { email: email ?? '' })}
    </button>
  );
}
