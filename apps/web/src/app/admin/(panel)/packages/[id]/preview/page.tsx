import { AdminPage } from '@/components/admin-page';
import { PackagePreview } from '@/components/admin/catalogue/package-preview';
import { packageHead, packageTrail } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const head = await packageHead(id ?? '');
  return (
    <AdminPage
      current="/admin/packages"
      title={t('admin.catalogue.preview.title')}
      intro={t('admin.catalogue.preview.intro')}
      crumbs={[...packageTrail(head), { label: head.name ?? t('admin.catalogue.packages.detailTitle'), href: `/admin/packages/${id}` }, { label: t('admin.crumbs.preview') }]}
    >
      <PackagePreview id={id ?? ''} />
    </AdminPage>
  );
}
