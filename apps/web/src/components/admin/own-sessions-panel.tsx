'use client';

import { useEffect, useState } from 'react';
import type { SessionList, SessionListItem } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { formatMoment } from '@/lib/business-time';
import { Status } from '../auth/field';
import { errorMessage, useStepUp } from './step-up';
import { ConfirmButton } from './kit';

const when = (iso: string): string => formatMoment(iso);
const device = (s: SessionListItem) =>
  t('admin.account.device', { browser: t(`account.security.browsers.${s.browser}`), os: t(`account.security.systems.${s.os}`) });

/** Task 10.3 (S-13): the staff member's own sessions; signing out the others asks for a fresh authenticator code. */
export function OwnSessionsPanel() {
  const [list, setList] = useState<SessionList | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const { run, prompt } = useStepUp();

  async function load() {
    const r = await api<SessionList>('/auth/staff/sessions');
    if (r.status === 200) setList(r.body);
    else setMessage({ text: errorMessage(r), tone: 'error' });
  }
  useEffect(() => {
    void load();
  }, []);

  async function revokeOthers() {
    const r = await run(() => api('/auth/staff/sessions/revoke-others', { method: 'POST', body: {} }));
    if (r.status === 200) {
      setMessage({ text: t('admin.account.done', { count: String((r.body as { revoked?: number }).revoked ?? 0) }), tone: 'info' });
      await load();
    } else if (r.body.code !== 'step_up_required') setMessage({ text: errorMessage(r), tone: 'error' });
  }

  if (!list) return message ? <Status message={message.text} /> : null;
  const others = list.items.filter((s) => !s.current).length;
  return (
    <div className="stack">
      {message ? <Status tone={message.tone} message={message.text} /> : null}
      {prompt}
      <ul className="stack" aria-label={t('admin.account.title')}>
        {list.items.map((s) => (
          <li key={s.id} className="card stack">
            <p>
              <strong>{device(s)}</strong>
              {s.current ? <> · {t('admin.account.current')}</> : null}
            </p>
            <p className="muted">{t('admin.account.signedIn', { date: when(s.createdAt) })} · {t('admin.account.lastSeen', { date: when(s.lastSeenAt) })}</p>
          </li>
        ))}
      </ul>
      {others > 0 ? (
        <div className="actions">
          <ConfirmButton text={t('admin.account.signOutOthers')} body={t('admin.account.signOutOthersConfirm')} onConfirm={async () => { await revokeOthers(); }} />
        </div>
      ) : (
        <p>{t('admin.account.none')}</p>
      )}
    </div>
  );
}
