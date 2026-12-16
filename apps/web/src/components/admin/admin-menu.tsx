import Link from 'next/link';
import { currentNavPath, type NavGroup } from '@/lib/admin-nav';
import { t } from '@/lib/i18n-admin';
import { MenuDisclosure } from './menu-disclosure';

/**
 * The admin menu: seven groups, each a native disclosure, so it works without JavaScript. The group of the current page is
 * open and its link has aria-current="page"; Advanced stays closed until one of its pages is shown. On a narrow screen the
 * whole menu sits behind a "Menu" button (MenuDisclosure). Server component: the groups come already filtered.
 */
export function AdminMenu({ groups, current }: { groups: readonly NavGroup[]; current: string }) {
  const active = currentNavPath(current);
  return (
    <MenuDisclosure label={t('admin.nav.menu')}>
      <nav aria-label={t('admin.nav.label')} className="admin-menu">
        {groups.map((g) => {
          const holdsCurrent = g.items.some((i) => { return i.path === active; });
          return (
            <details key={g.key} className="admin-menu__group" open={holdsCurrent || !g.collapsed}>
              <summary>{t(g.labelKey)}</summary>
              <ul className="admin-menu__list">
                {g.items.map((i) => (
                  <li key={i.path}>
                    <Link href={i.path} aria-current={i.path === active ? 'page' : undefined}>{t(i.labelKey)}</Link>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </nav>
    </MenuDisclosure>
  );
}
