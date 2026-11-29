import { AdminPage } from '@/components/admin-page';
import { OwnSessionsPanel } from '@/components/admin/own-sessions-panel';
import { t } from '@/lib/i18n-admin';

export default function Page() {
  return (
    <AdminPage current="/admin/account" title={t('admin.account.title')} intro={t('admin.account.intro')} placeholder={false}>
      <OwnSessionsPanel />
    </AdminPage>
  );
}
