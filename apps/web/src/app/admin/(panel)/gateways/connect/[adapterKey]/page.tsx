import { AdminPage } from '@/components/admin-page';
import { ConnectWizard } from '@/components/admin/gateway-wizard/connect-wizard';
import { canManagePaymentRules } from '@/lib/pay-readiness-panel';
import { getStaffSession } from '@/lib/server-session';
import { t } from '@/lib/i18n-admin';

// Task 13.1b: one gateway's setup assistant. The key only chooses which guide to show; the API decides everything else.
// Task 20.2: whether "Offer to customers" is a button depends on the session's permission (the API checks it again).
export default async function Page({ params }: { params: Promise<{ adapterKey: string }> }) {
  const { adapterKey } = await params;
  const key = /^[a-z][a-z0-9_]{0,40}$/.test(adapterKey ?? '') ? adapterKey : '';
  const session = await getStaffSession();
  return (
    <AdminPage current="/admin/gateways" title={t('admin.gatewaySetup.wizardTitle')} intro={t('admin.gatewaySetup.wizardIntro')}
      crumbs={[{ label: t('admin.crumbs.gateways'), href: '/admin/gateways' }, { label: t('admin.crumbs.setup'), href: '/admin/gateways/connect' }, { label: t('admin.gatewaySetup.wizardTitle') }]}
    >
      <ConnectWizard adapterKey={key} canManageRules={canManagePaymentRules(session)} />
    </AdminPage>
  );
}
