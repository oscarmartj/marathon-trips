import { AdminPage } from '@/components/admin-page';
import { AutomationDetail } from '@/components/admin/automations/automation-detail';
import { automationName } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await automationName(id ?? '');
  const title = name ?? t('admin.automations.detailTitle');
  return (
    <AdminPage
      current="/admin/automations"
      title={title}
      intro={t('admin.automations.detailIntro')}
      crumbs={[{ label: t('admin.crumbs.automations'), href: '/admin/automations' }, { label: title }]}
    >
      <AutomationDetail id={id ?? ''} />
    </AdminPage>
  );
}
