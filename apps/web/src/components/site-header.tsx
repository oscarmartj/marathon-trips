import { Logo } from './logo';
import { Button } from './ui/button';
import { MenuLinks } from './menu-links';
import { getMenu } from '@/lib/content';
import { publicRoutes } from '@/lib/routes';
import { LanguageSwitcher } from './language-switcher';
import { currentLocale, t } from '@/lib/i18n';
import { siteLocales } from '@/lib/site-locales';

/**
 * Task 17.1: logo, the menu, a dark "Find a race" pill and the language switcher. Under 48rem the menu stacks as plain links
 * (no script: nothing to open or close, every link is a tab stop in reading order). The main menu is the one staff manage in the content manager; with none published, the built-in pages are shown. The
 * language switcher lists the languages switched on in the panel (task 12.1); the static 404 page turns it off, since
 * it is rendered once at build and would keep an old list.
 */
export async function SiteHeader({ languageSwitcher = true }: { languageSwitcher?: boolean } = {}) {
  const { header } = await getMenu();
  const items = header.length > 0 ? header : publicRoutes.filter((r) => r.nav).map((r) => ({ label: t(r.labelKey), href: r.path }));
  const locales = languageSwitcher ? await siteLocales() : [];
  return (
    <header className="site-header">
      <div className="container site-header__inner">
        <Logo />
        <div className="site-nav">
          <nav aria-label={t('common.mainNavigation')}>
            <MenuLinks items={items} />
          </nav>
          <Button href="/races" variant="dark">{t('nav.findRace')}</Button>
          {locales.length > 1 ? <LanguageSwitcher locales={locales} current={currentLocale()} label={t('common.language')} /> : null}
        </div>
      </div>
    </header>
  );
}
