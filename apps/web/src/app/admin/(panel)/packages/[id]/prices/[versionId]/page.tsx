import { AdminPage } from '@/components/admin-page';
import { VersionDetailView } from '@/components/admin/pricing/version-detail';
import { packageHead, packageTrail } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await params;
  const head = await packageHead(id ?? '');
  return (
    <AdminPage
      current="/admin/packages"
      title={t('admin.pricing.detail.title')}
      intro={t('admin.pricing.detail.intro')}
      crumbs={[
        ...packageTrail(head),
        { label: head.name ?? t('admin.catalogue.packages.detailTitle'), href: `/admin/packages/${id}` },
        { label: t('admin.crumbs.prices'), href: `/admin/packages/${id}/prices` },
        { label: t('admin.crumbs.priceVersion') },
      ]}
    >
      <VersionDetailView packageId={id ?? ''} versionId={versionId ?? ''} />
    </AdminPage>
  );
}
