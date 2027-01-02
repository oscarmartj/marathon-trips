'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AccountSecurityView } from '@mt/shared';
import { api, type ApiResult } from '@/lib/api-client';
import { t, lp } from '@/lib/i18n';
import { Field, Status } from '../auth/field';
import { serverFailureText } from '@/lib/unanswered';

interface Action {
  (): Promise<ApiResult>;
}

type Ask = 'email' | 'second_factor';

/** What to ask for first, from the API's security view: the authenticator when it is on and not fresh, else the email. */
export function firstAsk(s: AccountSecurityView['stepUp'] | null): Ask {
  if (s && s.needs === 'second_factor' && !s.secondFactorValidUntil) return 'second_factor';
  if (s && !s.emailValidUntil) return 'email';
  return s?.needs === 'second_factor' ? 'second_factor' : 'email';
}

/**
 * Task 10.3: runs a customer action; if the API answers step_up_required, asks for what the API's security view says is
 * missing (the authenticator first when two-step verification is on, then an emailed code) and runs it again. The API
 * decides which actions need which check; this hook never does.
 */
export function useCustomerStepUp() {
  const pending = useRef<Action | null>(null);
  const resolver = useRef<((r: ApiResult) => void) | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [sent, setSent] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement | null>(null);

  // Plan section 6: focus moves to the title of each new step, so a screen reader announces it.
  useEffect(() => {
    if (ask) title.current?.focus();
  }, [ask, sent]);

  async function nextAsk(): Promise<Ask> {
    const r = await api<AccountSecurityView>('/account/security');
    return firstAsk(r.status === 200 ? r.body.stepUp : null);
  }

  async function run(action: Action): Promise<ApiResult> {
    const r = await action();
    if (r.status !== 403 || r.body.code !== 'step_up_required') return r;
    pending.current = action;
    setError(null);
    setSent(false);
    setRecovery(false);
    setAsk(await nextAsk());
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }

  /** Asks for a check now ("Confirm it's you"), for actions that come later, such as downloading the data. */
  async function confirmNow(): Promise<ApiResult> {
    return run(async () => {
      const r = await api<AccountSecurityView>('/account/security');
      const s = r.status === 200 ? r.body.stepUp : null;
      const fresh = s && (s.needs === 'second_factor' ? s.secondFactorValidUntil : s.emailValidUntil);
      return fresh ? { status: 200, body: {} } : { status: 403, body: { code: 'step_up_required' } };
    });
  }

  function failed(r: ApiResult) {
    if (r.body.code === 'session_revoked') {
      window.location.assign(lp('/account/sign-in'));
      return;
    }
    setError(r.status === 429 ? t('account.security.stepUp.tooMany') : serverFailureText(r.status) ?? t('account.security.stepUp.invalid'));
  }

  async function sendCode() {
    const r = await api('/auth/customer/step-up/email-code', { method: 'POST', body: {} });
    if (r.status === 202) {
      setSent(true);
      setError(null);
    } else failed(r);
  }

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const raw = String(new FormData(e.currentTarget).get('stepUpCode') ?? '').trim();
    const body = ask === 'email' ? { emailCode: raw.replace(/\s/g, '') } : recovery ? { recoveryCode: raw } : { code: raw.replace(/\s/g, '') };
    const r = await api('/auth/customer/step-up', { method: 'POST', body });
    if (r.status !== 200) {
      failed(r);
      return;
    }
    const result = await pending.current!();
    if (result.status === 403 && result.body.code === 'step_up_required') {
      // A full check needs the other factor too.
      setSent(false);
      setRecovery(false);
      setError(null);
      setAsk(await nextAsk());
      return;
    }
    setAsk(null);
    resolver.current?.(result);
  }

  function cancel() {
    setAsk(null);
    resolver.current?.({ status: 403, body: { code: 'step_up_required' } });
  }

  const prompt = ask ? (
    <section className="card stack" aria-labelledby="step-up-title">
      <h2 id="step-up-title" tabIndex={-1} ref={title}>{t('account.security.stepUp.title')}</h2>
      <Status message={error} />
      {ask === 'email' && !sent ? (
        <>
          <p>{t('account.security.stepUp.emailHelp')}</p>
          <div className="actions">
            <button className="btn" type="button" onClick={() => void sendCode()}>{t('account.security.stepUp.sendCode')}</button>
            <button className="link-button" type="button" onClick={cancel}>{t('account.security.stepUp.cancel')}</button>
          </div>
        </>
      ) : (
        <form method="post" className="stack form" onSubmit={confirm}>
          <p>{ask === 'email' ? t('account.security.stepUp.sent') : t('account.security.stepUp.secondFactorHelp')}</p>
          {ask === 'second_factor' && recovery ? (
            <Field key="recovery" label={t('account.security.stepUp.recoveryLabel')} id="stepUpCode" autoComplete="off" maxLength={24} required autoFocus />
          ) : (
            <Field key="code" label={ask === 'email' ? t('account.security.stepUp.emailCodeLabel') : t('account.security.stepUp.codeLabel')} id="stepUpCode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
          )}
          {ask === 'second_factor' ? (
            <button className="link-button" type="button" onClick={() => setRecovery(!recovery)}>
              {recovery ? t('account.security.stepUp.useApp') : t('account.security.stepUp.useRecovery')}
            </button>
          ) : null}
          <div className="actions">
            <button className="btn" type="submit">{t('account.security.stepUp.confirm')}</button>
            <button className="link-button" type="button" onClick={cancel}>{t('account.security.stepUp.cancel')}</button>
          </div>
        </form>
      )}
    </section>
  ) : null;

  return { run, confirmNow, prompt };
}
