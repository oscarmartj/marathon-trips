import { AdminPage } from '@/components/admin-page';
import { ConnectWizard } from '@/components/admin/gateway-wizard/connect-wizard';
import { t } from '@/lib/i18n-admin';

// Task 13.1b: one gateway's setup assistant. The key only chooses which guide to show; the API decides everything else.
export default async function Page({ params }: { params: Promise<{ adapterKey: string }> }) {
  const { adapterKey } = await params;
  const key = /^[a-z][a-z0-9_]{0,40}$/.test(adapterKey ?? '') ? adapterKey : '';
  return (
    <AdminPage current="/admin/gateways" title={t('admin.gatewaySetup.wizardTitle')} intro={t('admin.gatewaySetup.wizardIntro')} placeholder={false}>
      <ConnectWizard adapterKey={key} />
    </AdminPage>
  );
}
