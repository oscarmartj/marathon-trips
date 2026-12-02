import { AdminPage } from '@/components/admin-page';
import { TemplatesPanel } from '@/components/admin/templates/templates-panel';
import { t } from '@/lib/i18n-admin';
import { getStaffSession } from '@/lib/server-session';

/** Task 12.2: the test send button is shown to staff who may use it (the API checks again). */
export default async function Page() {
  const session = await getStaffSession();
  const canTest = session?.isOwner === true || (session?.permissions.includes('templates.template.testSend') === true && session.permissions.includes('templates.template.read'));
  return (
    <AdminPage current="/admin/templates" title={t('admin.templates.title')} intro={t('admin.templates.intro')} placeholder={false}>
      <TemplatesPanel canTest={canTest} />
    </AdminPage>
  );
}
