import Link from 'next/link';
import { AdminPage } from '@/components/admin-page';
import { RacesPanel } from '@/components/admin/catalogue/races-panel';
import { t } from '@/lib/i18n-admin';

export default function Page() {
  return (
    <AdminPage current="/admin/races" title={t('admin.races.title')} intro={t('admin.races.intro')} action={<Link className="btn" href="/admin/new-trip">{t('admin.newTrip.title')}</Link>}>
      <RacesPanel />
    </AdminPage>
  );
}
