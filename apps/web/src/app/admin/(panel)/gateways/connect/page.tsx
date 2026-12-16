import { AdminPage } from '@/components/admin-page';
import { ConnectIndex } from '@/components/admin/gateway-wizard/connect-index';
import { t } from '@/lib/i18n-admin';

// Task 13.1b: the gateway setup assistant's start page. Reads only; the API checks the permissions on every call.
export default function Page() {
  return (
    <AdminPage current="/admin/gateways" title={t('admin.gatewaySetup.indexTitle')} intro={t('admin.gatewaySetup.indexIntro')}
      crumbs={[{ label: t('admin.crumbs.gateways'), href: '/admin/gateways' }, { label: t('admin.crumbs.setup') }]}
    >
      <ConnectIndex />
    </AdminPage>
  );
}
