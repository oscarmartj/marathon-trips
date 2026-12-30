'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { catalogueError, label, useLoad } from '../catalogue/kit';
import { formatMoment } from '../crm/crm-kit';
import { ConfirmButton, SectionCard, StatusBadge } from '../kit';

export interface FailedEmail {
  id: string;
  templateKey: string;
  status: 'failed' | 'expired';
  reason: string | null;
  reference: string | null;
  customerId: string | null;
  failedAt: string;
}

/** Task 24.2: the emails that did not go out, and "send again" for those that still can. */
export function FailedEmailsTable({ rows, onSend }: { rows: FailedEmail[]; onSend: (id: string) => unknown }) {
  if (rows.length === 0) return <p>{t('admin.failedEmails.empty')}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="visually-hidden">{t('admin.failedEmails.title')}</caption>
        <thead>
          <tr>
            {['kind', 'about', 'reason', 'when', 'action'].map((c) => <th key={c} scope="col">{t(`admin.failedEmails.columns.${c}`)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const kind = label(`admin.failedEmails.kinds.${m.templateKey.replace(/\./g, '_')}`, m.templateKey);
            const about = m.reference ?? (m.customerId ? t('admin.failedEmails.customer') : t('admin.failedEmails.noReference'));
            return (
              <tr key={m.id}>
                <th scope="row">{kind}</th>
                <td>{m.customerId ? <Link href={`/admin/customers/${m.customerId}`}>{about}</Link> : about}</td>
                <td>
                  <StatusBadge tone={m.status === 'failed' ? 'bad' : 'neutral'} label={t(`admin.crm.emailStatus.${m.status}`)} />{' '}
                  {label(`admin.failedEmails.reasons.${m.reason ?? 'unknown'}`, m.reason ?? '')}
                </td>
                <td>{formatMoment(m.failedAt)}</td>
                <td>
                  {m.status === 'failed' ? (
                    <ConfirmButton
                      text={t('admin.failedEmails.send')}
                      ariaLabel={t('admin.failedEmails.sendName', { kind, about })}
                      className="btn btn--secondary"
                      title={t('admin.failedEmails.confirmTitle')}
                      body={t('admin.failedEmails.confirmBody')}
                      onConfirm={async () => void (await onSend(m.id))}
                    />
                  ) : t('admin.failedEmails.tooLate')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function FailedEmailsPanel() {
  const list = useLoad<{ items: FailedEmail[]; total: number }>('/admin/mail/failed');
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);

  async function send(id: string) {
    const r = await api<{ result: string }>(`/admin/mail/${id}/resend`, { method: 'POST', body: {} });
    if (r.status === 200) {
      const result = (r.body as unknown as { result: string }).result;
      setMessage({ text: t(`admin.failedEmails.results.${result}`), tone: result === 'queued' ? 'info' : 'error' });
    } else setMessage({ text: catalogueError(r), tone: 'error' });
    await list.reload();
  }

  const shown = list.data?.items.length ?? 0;
  const total = list.data?.total ?? 0;
  const cut = shown < total;

  return (
    <SectionCard id="failed-emails" title={t('admin.failedEmails.title')}>
      {message ? <Status message={message.text} tone={message.tone} /> : null}
      {list.error ? <Status message={list.error} tone="error" /> : null}
      {!list.data ? (list.error ? null : <p role="status">{t('admin.failedEmails.loading')}</p>) : (
        <>
          {cut ? <p>{t('admin.failedEmails.more', { shown, total })}</p> : null}
          <FailedEmailsTable rows={list.data.items} onSend={send} />
        </>
      )}
    </SectionCard>
  );
}
