import { AdminPage } from '@/components/admin-page';
import { PackageDetail } from '@/components/admin/catalogue/package-detail';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { packageHead, packageTrail } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const head = await packageHead(id ?? '');
  const title = head.name ?? t('admin.catalogue.packages.detailTitle');
  return (
    <AdminPage
      current="/admin/packages"
      title={title}
      intro={t('admin.catalogue.packages.detailIntro')}
      crumbs={[...packageTrail(head), { label: title }]}
      status={head.status ? <StatusBadge {...entityStatus('sale', head.status)} /> : undefined}
    >
      <PackageDetail id={id ?? ''} />
    </AdminPage>
  );
}
