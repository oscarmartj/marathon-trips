import { AdminPage } from '@/components/admin-page';
import { FailedEmailsPanel } from '@/components/admin/emails/failed-emails-panel';
import { t } from '@/lib/i18n-admin';

export default function Page() {
  return (
    <AdminPage current="/admin/failed-emails" title={t('admin.failedEmails.title')} intro={t('admin.failedEmails.intro')}>
      <FailedEmailsPanel />
    </AdminPage>
  );
}
