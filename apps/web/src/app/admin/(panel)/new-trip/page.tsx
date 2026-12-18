import { AdminPage } from '@/components/admin-page';
import { NewTripWizard } from '@/components/admin/catalogue/new-trip';
import { t } from '@/lib/i18n-admin';
import { stepFromNumber } from '@/lib/new-trip-panel';

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string | undefined => {
  const s = Array.isArray(v) ? v[0] : v;
  return s && /^[0-9a-f-]{36}$/i.test(s) ? s : undefined;
};

/** Task 19.9: "New trip", six steps from a race to a trip on sale. `?race=`, `?edition=` or `?package=` resumes one. */
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const step = stepFromNumber(Array.isArray(q.step) ? q.step[0] : q.step);
  return (
    <AdminPage current="/admin/new-trip" title={t('admin.newTrip.title')} intro={t('admin.newTrip.intro')}>
      <NewTripWizard start={{ race: one(q.race), edition: one(q.edition), package: one(q.package), step }} />
    </AdminPage>
  );
}
