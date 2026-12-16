import { AdminPage } from '@/components/admin-page';
import { CustomFieldsManager } from '@/components/admin/custom-fields/custom-fields-manager';
import { t } from '@/lib/i18n-admin';

export default function Page() {
  return (
    <AdminPage current="/admin/settings" title={t('admin.customFields.title')} intro={t('admin.customFields.intro')}
      crumbs={[{ label: t('admin.crumbs.settings'), href: '/admin/settings' }, { label: t('admin.customFields.title') }]}
    >
      <CustomFieldsManager />
    </AdminPage>
  );
}
