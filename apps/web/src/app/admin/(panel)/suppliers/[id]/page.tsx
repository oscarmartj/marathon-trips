import { AdminPage } from '@/components/admin-page';
import { SupplierDetail } from '@/components/admin/suppliers/supplier-detail';
import { supplierName } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await supplierName(id ?? '');
  const title = name ?? t('admin.suppliers.detailTitle');
  return (
    <AdminPage
      current="/admin/suppliers"
      title={title}
      intro={t('admin.suppliers.detailIntro')}
      crumbs={[{ label: t('admin.crumbs.suppliers'), href: '/admin/suppliers' }, { label: title }]}
    >
      <SupplierDetail id={id ?? ''} />
    </AdminPage>
  );
}
