import { t } from '@/lib/i18n-admin';
import { SectionCard, StatusBadge, type Tone } from '../kit';
import { formatMoment } from './crm-kit';

export interface EmailRow {
  id: string;
  subject: string | null;
  templateKey: string;
  status: string;
  sentAt: string | null;
  createdAt: string;
}

const TONE: Record<string, Tone> = { queued: 'attention', sent: 'good', failed: 'bad', suppressed: 'neutral', expired: 'neutral', discarded: 'neutral' };

/** An email's status in plain words; a status this file does not know shows as itself with spaces. */
export function emailStatusLabel(status: string): string {
  try {
    return t(`admin.crm.emailStatus.${status}`);
  } catch {
    return status.replace(/_/g, ' ');
  }
}

/** Emails sent to a customer (task 19.7): subject, status in plain words, and when. Never the address or the body. */
export function EmailsTable({ id, title, rows }: { id: string; title: string; rows: EmailRow[] }) {
  return (
    <SectionCard id={id} title={title}>
      {rows.length === 0 ? <p>{t('admin.crm.customer.noEmails')}</p> : (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{title}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.crm.emailColumns.subject')}</th>
                <th scope="col">{t('admin.crm.emailColumns.status')}</th>
                <th scope="col">{t('admin.crm.emailColumns.when')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <th scope="row">{m.subject || t('admin.crm.emailColumns.noSubject')}</th>
                  <td><StatusBadge tone={TONE[m.status] ?? 'neutral'} label={emailStatusLabel(m.status)} /></td>
                  <td>{formatMoment(m.sentAt ?? m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}
