import { AdminPage } from '@/components/admin-page';
import { GatewaysPanel } from '@/components/admin/gateways-panel';
import { PayReadinessPanel } from '@/components/admin/pay-readiness-panel';
import { RoutingPanel } from '@/components/admin/routing-panel';
import { canManagePaymentRules } from '@/lib/pay-readiness-panel';
import { getStaffSession } from '@/lib/server-session';
import { t } from '@/lib/i18n-admin';

export default async function Page() {
  const session = await getStaffSession();
  return (
    <AdminPage current="/admin/gateways" title={t('admin.gateways.title')} intro={t('admin.gateways.intro')}>
      {/* Task 20.2: "Can customers pay?" first, from the same read as Today and the go-live checklist. */}
      <PayReadinessPanel />
      <p><a className="link-block" href="/admin/gateways/connect">{t('admin.gatewaySetup.openAssistant')}</a></p>
      <GatewaysPanel canManageRules={canManagePaymentRules(session)} />
      <RoutingPanel />
    </AdminPage>
  );
}
