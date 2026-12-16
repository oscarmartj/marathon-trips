import Link from 'next/link';
import { AdminPage } from '@/components/admin-page';
import { SectionCard } from '@/components/admin/kit';
import { canSee, adminNavGroups } from '@/lib/admin-nav';
import { getStaffSession } from '@/lib/server-session';
import { t } from '@/lib/i18n-admin';

// The settings hub: where the owner finds the rest of the set-up. A card is shown only if the session may open its page
// (the menu rule); the pages stay protected by the API either way.
const CARDS: ReadonlyArray<{ key: string; href: string; link: string; help: string; navPath?: string }> = [
  { key: 'team', href: '/admin/staff', link: 'admin.settings.teamLink', help: 'admin.settings.teamHelp', navPath: '/admin/staff' },
  { key: 'custom-fields', href: '/admin/settings/custom-fields', link: 'admin.settings.customFieldsLink', help: 'admin.settings.customFieldsHelp' },
  { key: 'languages', href: '/admin/settings/languages', link: 'admin.settings.languagesLink', help: 'admin.settings.languagesHelp' },
  { key: 'account', href: '/admin/account', link: 'admin.settings.accountLink', help: 'admin.settings.accountHelp' },
  { key: 'gateways', href: '/admin/gateways', link: 'admin.settings.gatewaysLink', help: 'admin.settings.gatewaysHelp', navPath: '/admin/gateways' },
];

export default async function Page() {
  const session = await getStaffSession();
  const menuSession = session ? { isOwner: session.isOwner, permissions: session.permissions, enabledModules: session.enabledModules ?? [] } : null;
  const items = adminNavGroups.flatMap((g) => g.items);
  const shown = CARDS.filter((c) => {
    const it = c.navPath ? items.find((i) => i.path === c.navPath) : undefined;
    return it ? canSee(it, menuSession) : true;
  });
  return (
    <AdminPage current="/admin/settings" title={t('admin.settings.title')} intro={t('admin.settings.intro')}>
      {shown.map((c) => (
        <SectionCard key={c.key} id={`settings-${c.key}`} title={<Link href={c.href}>{t(c.link)}</Link>} help={t(c.help)} />
      ))}
    </AdminPage>
  );
}
