import { AdminPage } from '@/components/admin-page';
import { DashboardPanel } from '@/components/admin/dashboard/dashboard-panel';
import { firstStepsFor } from '@/lib/dashboard-first-steps';
import { t } from '@/lib/i18n-admin';
import { getStaffSession } from '@/lib/server-session';

export default async function Page() {
  const session = await getStaffSession();
  const steps = firstStepsFor(
    session ? { isOwner: session.isOwner, permissions: session.permissions, enabledModules: session.enabledModules ?? [] } : null,
    (key, part) => t(`admin.dashboard.needs.steps.${key}.${part}`),
  );
  return (
    <AdminPage current="/admin" title={t('admin.dashboard.title')} intro={t('admin.dashboard.intro')}>
      <DashboardPanel steps={steps} />
    </AdminPage>
  );
}
