import { AdminPage } from '@/components/admin-page';
import { EditionDetail } from '@/components/admin/catalogue/edition-detail';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { editionHead, editionTrail } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const head = await editionHead(id ?? '');
  const title = head.name ? (head.raceName ? t('admin.catalogue.editions.heading', { race: head.raceName, year: head.name }) : head.name) : t('admin.catalogue.editions.detailTitle');
  return (
    <AdminPage
      current="/admin/races"
      title={title}
      intro={t('admin.catalogue.editions.detailIntro')}
      crumbs={[...editionTrail(head), { label: head.name ?? t('admin.catalogue.editions.detailTitle') }]}
      status={head.status ? <StatusBadge {...entityStatus('edition', head.status)} /> : undefined}
    >
      <EditionDetail id={id ?? ''} />
    </AdminPage>
  );
}
