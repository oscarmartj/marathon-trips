import { AdminPage } from '@/components/admin-page';
import { FailedEventsPanel, ReconciliationPanel } from '@/components/admin/reconciliation-panel';
import { t } from '@/lib/i18n-admin';
import { canOpenBookings } from '@/lib/reconciliation-panel';
import { getStaffSession } from '@/lib/server-session';

export default async function Page() {
  const session = await getStaffSession();
  return (
    <AdminPage current="/admin/reconciliation" title={t('admin.reconciliation.title')} intro={t('admin.reconciliation.intro')}>
      <FailedEventsPanel canOpenBookings={canOpenBookings(session)} />
      <ReconciliationPanel canOpenBookings={canOpenBookings(session)} />
    </AdminPage>
  );
}
