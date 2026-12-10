import { Logo } from './logo';
import { MenuLinks } from './menu-links';
import { getMenu } from '@/lib/content';
import { publicRoutes } from '@/lib/routes';
import { t } from '@/lib/i18n';

const builtIn = (group: 'company' | 'legal') => publicRoutes.filter((r) => r.footer === group).map((r) => ({ label: t(r.labelKey), href: r.path }));

/**
 * Task 17.1: brand and tagline, then the company and legal links, then the rights line. Footer links come from the content
 * manager; a group with nothing published shows the built-in links.
 */
export async function SiteFooter() {
  const menu = await getMenu();
  return (
    <footer className="site-footer on-night">
      <div className="container site-footer__grid">
        <div className="site-footer__brand">
          <Logo />
          <p className="site-footer__tagline">{t('footer.tagline')}</p>
        </div>
        <nav aria-label={t('common.footerNavigation')} className="footer-nav footer-nav--cols">
          <div>
            <h2>{t('common.company')}</h2>
            <MenuLinks items={menu.footer_company.length > 0 ? menu.footer_company : builtIn('company')} />
          </div>
          <div>
            <h2>{t('common.legal')}</h2>
            <MenuLinks items={menu.footer_legal.length > 0 ? menu.footer_legal : builtIn('legal')} />
          </div>
        </nav>
        <div className="site-footer__fine">
          <p>{t('footer.rights')}</p>
        </div>
      </div>
    </footer>
  );
}
