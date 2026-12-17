import { AdminPage } from '@/components/admin-page';
import { CustomerDetail } from '@/components/admin/crm/customers';
import { PrivacyPanel } from '@/components/admin/privacy-panel';
import { customerName } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await customerName(id ?? '');
  const title = name ?? t('admin.crm.customer.title');
  return (
    <AdminPage
      current="/admin/customers"
      title={title}
      intro={t('admin.crm.customer.intro')}
      crumbs={[{ label: t('admin.crumbs.customers'), href: '/admin/customers' }, { label: title }]}
    >
      <CustomerDetail id={id ?? ''} />
      <PrivacyPanel id={id ?? ''} />
    </AdminPage>
  );
}
