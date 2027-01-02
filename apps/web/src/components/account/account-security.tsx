'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { AccountSecurityView, SessionList, SessionListItem } from '@mt/shared';
import { api, type ApiResult } from '@/lib/api-client';
import { currentLocale, t, lp } from '@/lib/i18n';
import { Field, Status } from '../auth/field';
import { useCustomerStepUp } from './customer-step-up';
import { isUnconfirmed } from '@/lib/unanswered';

/** Date and time in the page's language; the API sends instants, the browser only formats them. */
export const when = (iso: string): string =>
  new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

export function deviceLabel(s: Pick<SessionListItem, 'browser' | 'os'>): string {
  return t('account.security.sessions.device', { browser: t(`account.security.browsers.${s.browser}`), os: t(`account.security.systems.${s.os}`) });
}

/** The list of sessions. Only other sessions get a sign-out button: this one ends with "Sign out". */
export function SessionRows({ list, onRevoke }: { list: SessionList; onRevoke?: (id: string) => void }) {
  return (
    <ul className="stack" aria-label={t('account.security.sessions.heading')}>
      {list.items.map((s) => (
        <li key={s.id} className="card stack">
          <p>
            <strong>{deviceLabel(s)}</strong>
            {s.current ? <> · {t('account.security.sessions.current')}</> : null}
          </p>
          <p className="muted">
            {t('account.security.sessions.signedIn', { date: when(s.createdAt) })} · {t('account.security.sessions.lastSeen', { date: when(s.lastSeenAt) })}
          </p>
          {!s.current && onRevoke ? (
            <div className="actions">
              <button className="btn" type="button" onClick={() => onRevoke(s.id)} aria-label={`${t('account.security.sessions.signOut')}: ${deviceLabel(s)}`}>
                {t('account.security.sessions.signOut')}
              </button>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Task 10.3: two-step verification and the session list, as the API reports them (plan section 6). */
export function AccountSecurity({ initial }: { initial?: { view: AccountSecurityView; sessions: SessionList } | null }) {
  const [data, setData] = useState<{ view: AccountSecurityView; sessions: SessionList } | null | undefined>(initial);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const { run, confirmNow, prompt } = useCustomerStepUp();

  async function load() {
    const [v, s] = await Promise.all([api<AccountSecurityView>('/account/security'), api<SessionList>('/account/sessions')]);
    setData(v.status === 200 && s.status === 200 ? { view: v.body, sessions: s.body } : null);
  }
  useEffect(() => {
    if (initial === undefined) void load();
  }, [initial]);

  const error = (r: ApiResult) => setMessage({ text: isUnconfirmed(r.body.code) ? t('common.unconfirmed') : t('account.security.error'), tone: 'error' });

  async function startSetup() {
    setMessage(null);
    const r = await run(() => api('/account/security/two-factor/setup', { method: 'POST', body: {} }));
    if (r.status === 200) setSetup(r.body as unknown as { secret: string; uri: string });
    else if (r.body.code !== 'step_up_required') error(r);
  }

  async function confirmSetup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('totpCode') ?? '').replace(/\s/g, '');
    const r = await run(() => api('/account/security/two-factor/confirm', { method: 'POST', body: { code } }));
    if (r.status === 200) {
      setSetup(null);
      setCodes((r.body as unknown as { recoveryCodes: string[] }).recoveryCodes);
    } else if (r.status === 422 && r.body.code === 'invalid_code') setMessage({ text: t('account.security.twoFactor.invalidCode'), tone: 'error' });
    else if (r.body.code !== 'step_up_required') error(r);
  }

  async function savedCodes() {
    setCodes(null);
    setMessage({ text: t('account.security.twoFactor.enabled'), tone: 'info' });
    await load();
  }

  async function turnOff() {
    if (!window.confirm(t('account.security.twoFactor.turnOffConfirm'))) return;
    const r = await run(() => api('/account/security/two-factor/disable', { method: 'POST', body: {} }));
    if (r.status === 200) {
      setMessage({ text: t('account.security.twoFactor.disabled'), tone: 'info' });
      await load();
    } else if (r.body.code !== 'step_up_required') error(r);
  }

  async function revokeOne(id: string) {
    const r = await run(() => api(`/account/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} }));
    if (r.status === 200) {
      setMessage({ text: t('account.security.sessions.oneDone'), tone: 'info' });
      await load();
    } else if (r.body.code !== 'step_up_required') error(r);
  }

  async function revokeOthers() {
    const r = await run(() => api('/account/sessions/revoke-others', { method: 'POST', body: {} }));
    if (r.status === 200) {
      setMessage({ text: t('account.security.sessions.done', { count: String((r.body as unknown as { revoked: number }).revoked) }), tone: 'info' });
      await load();
    } else if (r.body.code !== 'step_up_required') error(r);
  }

  async function copyCodes() {
    if (!codes) return;
    await navigator.clipboard?.writeText(codes.join('\n'));
    setCopied(true);
  }

  if (data === undefined) return <p role="status">{t('account.security.loading')}</p>;
  if (data === null) {
    return (
      <p>
        <a href={lp('/account/sign-in')}>{t('account.security.signIn')}</a>
      </p>
    );
  }
  const tf = data.view.twoFactor;
  const others = data.sessions.items.filter((s) => !s.current).length;
  const hasMore = data.sessions.items.length < data.sessions.total;
  return (
    <div className="stack">
      {message ? <Status tone={message.tone} message={message.text} /> : null}
      {prompt}
      <section className="card stack" aria-labelledby="security-confirm">
        <h2 id="security-confirm">{t('account.security.confirm.heading')}</h2>
        <p>{t('account.security.confirm.body')}</p>
        <div className="actions">
          <button className="btn" type="button" onClick={() => void confirmNow().then((r) => r.status === 200 && setMessage({ text: t('account.security.confirm.done'), tone: 'info' }))}>
            {t('account.security.confirm.button')}
          </button>
        </div>
      </section>
      <section className="card stack" aria-labelledby="security-two-factor">
        <h2 id="security-two-factor">{t('account.security.twoFactor.heading')}</h2>
        {tf.resetScheduledFor ? <Status tone="error" message={t('account.security.twoFactor.resetScheduled', { date: when(tf.resetScheduledFor) })} /> : null}
        {codes ? (
          <div className="stack">
            <h3>{t('account.security.twoFactor.codesHeading')}</h3>
            <p>{t('account.security.twoFactor.codesHelp')}</p>
            <ul className="codes">
              {codes.map((c) => <li key={c}><code>{c}</code></li>)}
            </ul>
            <div className="actions">
              <button className="btn" type="button" onClick={() => void copyCodes()}>{t('account.security.twoFactor.copy')}</button>
              <button className="btn" type="button" onClick={() => void savedCodes()}>{t('account.security.twoFactor.saved')}</button>
            </div>
            {copied ? <p role="status">{t('account.security.twoFactor.copied')}</p> : null}
          </div>
        ) : tf.enabled ? (
          <>
            <p>{t('account.security.twoFactor.onBody', { date: tf.enabledAt ? when(tf.enabledAt) : '' })}</p>
            <p>{t('account.security.twoFactor.codesLeft', { count: String(tf.recoveryCodesLeft) })}</p>
            {tf.recoveryCodesLeft <= 2 ? <Status tone="error" message={t('account.security.twoFactor.codesLow')} /> : null}
            <div className="actions">
              <button className="btn" type="button" onClick={() => void turnOff()}>{t('account.security.twoFactor.turnOff')}</button>
            </div>
          </>
        ) : setup ? (
          <form method="post" className="stack form" onSubmit={confirmSetup}>
            <p>{t('account.security.twoFactor.scanHelp')}</p>
            <p>
              {t('account.security.twoFactor.secretLabel')}: <code className="secret">{setup.secret}</code>
            </p>
            <p>
              <a href={setup.uri}>{t('account.security.twoFactor.openInApp')}</a>
            </p>
            <Field label={t('account.security.twoFactor.codeLabel')} id="totpCode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required />
            <div className="actions">
              <button className="btn" type="submit">{t('account.security.twoFactor.confirm')}</button>
            </div>
          </form>
        ) : tf.available ? (
          <>
            <p>{t('account.security.twoFactor.offBody')}</p>
            <div className="actions">
              <button className="btn" type="button" onClick={() => void startSetup()}>{t('account.security.twoFactor.turnOn')}</button>
            </div>
          </>
        ) : (
          <p>{t('account.security.twoFactor.unavailable')}</p>
        )}
      </section>
      <section className="card stack" aria-labelledby="security-sessions">
        <h2 id="security-sessions">{t('account.security.sessions.heading')}</h2>
        <SessionRows list={data.sessions} onRevoke={(id) => void revokeOne(id)} />
        {hasMore ? (
          <p className="muted">{t('account.security.sessions.more', { shown: String(data.sessions.items.length), total: String(data.sessions.total) })}</p>
        ) : null}
        {others > 0 ? (
          <div className="actions">
            <button className="btn" type="button" onClick={() => void revokeOthers()}>{t('account.security.sessions.signOutOthers')}</button>
          </div>
        ) : (
          <p>{t('account.security.sessions.none')}</p>
        )}
      </section>
    </div>
  );
}
