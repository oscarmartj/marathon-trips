import { AdminPage } from '@/components/admin-page';
import { RaceDetail } from '@/components/admin/catalogue/race-detail';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { raceHead } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const head = await raceHead(id ?? '');
  const title = head.name ?? t('admin.catalogue.races.detailTitle');
  return (
    <AdminPage
      current="/admin/races"
      title={title}
      intro={t('admin.catalogue.races.detailIntro')}
      crumbs={[{ label: t('admin.crumbs.races'), href: '/admin/races' }, { label: title }]}
      status={head.status ? <StatusBadge {...entityStatus('race', head.status)} /> : undefined}
    >
      <RaceDetail id={id ?? ''} />
    </AdminPage>
  );
}
