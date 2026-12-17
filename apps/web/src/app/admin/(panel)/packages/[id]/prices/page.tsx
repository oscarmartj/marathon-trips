import { AdminPage } from '@/components/admin-page';
import { VersionsPanel } from '@/components/admin/pricing/versions-panel';
import { PackageCancellationPolicy } from '@/components/admin/pricing/cancellation-policies';
import { packageHead, packageTrail } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const head = await packageHead(id ?? '');
  return (
    <AdminPage
      current="/admin/packages"
      title={t('admin.pricing.versions.title')}
      intro={t('admin.pricing.versions.intro')}
      crumbs={[...packageTrail(head), { label: head.name ?? t('admin.catalogue.packages.detailTitle'), href: `/admin/packages/${id}` }, { label: t('admin.crumbs.prices') }]}
    >
      <VersionsPanel packageId={id ?? ''} />
      <PackageCancellationPolicy packageId={id ?? ''} />
    </AdminPage>
  );
}
