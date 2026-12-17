import { AdminPage } from '@/components/admin-page';
import { SiteLocalesPanel } from '@/components/admin/site-locales-panel';
import { t } from '@/lib/i18n-admin';
import { pinnedLocales } from '@/lib/site-locales';

// Task 12.1: the public site's language switch. The pin is a setting of this web server, so it is read here (never sent
// from the browser).
export const dynamic = 'force-dynamic';

export default function Page() {
  const pin = pinnedLocales() ? (process.env.ENABLED_LOCALES ?? '').trim() : null;
  return (
    <AdminPage current="/admin/settings" title={t('admin.siteLocales.title')} intro={t('admin.siteLocales.intro')}
      crumbs={[{ label: t('admin.crumbs.settings'), href: '/admin/settings' }, { label: t('admin.siteLocales.title') }]}
    >
      <SiteLocalesPanel pinned={pin} />
    </AdminPage>
  );
}
