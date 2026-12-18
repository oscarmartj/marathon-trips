import { AdminPage } from '@/components/admin-page';
import { RaceDetail } from '@/components/admin/catalogue/race-detail';
import { RaceTabs } from '@/components/admin/catalogue/race-tabs';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { raceHead } from '@/lib/admin-records-panel';
import { raceTab } from '@/lib/race-tabs';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ tab?: string | string[] }> }) {
  const { id } = await params;
  const tab = raceTab((await searchParams)?.tab);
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
      <RaceTabs raceId={id ?? ''} current={tab} />
      <div id="race-tabpanel" role="tabpanel" aria-labelledby={`race-tab-${tab}`} tabIndex={-1}>
        <RaceDetail id={id ?? ''} tab={tab} />
      </div>
    </AdminPage>
  );
}
