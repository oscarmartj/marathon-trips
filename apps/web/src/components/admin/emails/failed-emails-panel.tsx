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
  beforeRestore?: boolean;
}

/** The reasons the API records, in the order the filter offers them. */
const REASONS = ['smtp_unreachable', 'smtp_temporary', 'smtp_setup', 'smtp_refused', 'smtp_unconfirmed', 'mail_not_sendable', 'send_error', 'stale'];

export const listPath = (reason: string, page: number): string => `/admin/mail/failed?page=${page}${reason ? `&reason=${reason}` : ''}`;
/** What staff are asked before sending again: for one that may have arrived, that the customer could get it twice. */
export const confirmBody = (reason: string | null, beforeRestore = false): string =>
  t(beforeRestore ? 'admin.failedEmails.confirmBodyBeforeRestore' : reason === 'smtp_unconfirmed' ? 'admin.failedEmails.confirmBodyUnconfirmed' : 'admin.failedEmails.confirmBody');
/** Task 24.13: confirming the warning above is what lets the API send one from before a restore. */
export const resendBody = (m: Pick<FailedEmail, 'beforeRestore'>): { confirmBeforeRestore?: true } => (m.beforeRestore ? { confirmBeforeRestore: true } : {});

export function FailedEmailsControls({ reason, page, pageSize, total, onReason, onPage }: { reason: string; page: number; pageSize: number; total: number; onReason: (reason: string) => void; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div>
      <label htmlFor="failed-reason">{t('admin.failedEmails.columns.reason')}</label>{' '}
      <select id="failed-reason" value={reason} onChange={(e) => onReason(e.target.value)}>
        <option value="">{t('admin.failedEmails.anyReason')}</option>
        {REASONS.map((r) => <option key={r} value={r}>{t(`admin.failedEmails.reasons.${r}`)}</option>)}
      </select>{' '}
      <button type="button" className="btn btn--secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('admin.failedEmails.previous')}</button>{' '}
      <span>{t('admin.failedEmails.pageOf', { page, pages, total })}</span>{' '}
      <button type="button" className="btn btn--secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>{t('admin.failedEmails.next')}</button>
    </div>
  );
}

/** Task 24.2: the emails that did not go out, and "send again" for those that still can. */
export function FailedEmailsTable({ rows, onSend }: { rows: FailedEmail[]; onSend: (email: FailedEmail) => unknown }) {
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
                      body={confirmBody(m.reason, m.beforeRestore)}
                      onConfirm={async () => void (await onSend(m))}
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
  const [filter, setFilter] = useState({ reason: '', page: 1 });
  const list = useLoad<{ items: FailedEmail[]; total: number; page: number; pageSize: number }>(listPath(filter.reason, filter.page));
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);

  async function send(email: FailedEmail) {
    const r = await api<{ result: string }>(`/admin/mail/${email.id}/resend`, { method: 'POST', body: resendBody(email) });
    if (r.status === 200) {
      const result = (r.body as unknown as { result: string }).result;
      setMessage({ text: t(`admin.failedEmails.results.${result}`), tone: result === 'queued' ? 'info' : 'error' });
    } else setMessage({ text: catalogueError(r), tone: 'error' });
    await list.reload();
  }

  return (
    <SectionCard id="failed-emails" title={t('admin.failedEmails.title')}>
      {message ? <Status message={message.text} tone={message.tone} /> : null}
      {list.error ? <Status message={list.error} tone="error" /> : null}
      {!list.data ? (list.error ? null : <p role="status">{t('admin.failedEmails.loading')}</p>) : (
        <>
          <FailedEmailsControls
            reason={filter.reason} page={filter.page} pageSize={list.data.pageSize} total={list.data.total}
            onReason={(reason) => setFilter({ reason, page: 1 })} onPage={(page) => setFilter({ ...filter, page })}
          />
          <FailedEmailsTable rows={list.data.items} onSend={send} />
        </>
      )}
    </SectionCard>
  );
}
