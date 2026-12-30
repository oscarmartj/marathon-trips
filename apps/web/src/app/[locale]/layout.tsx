import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { brand, brandCssVariables } from '@mt/shared/brand';
import { Banners } from '@/components/banners';
import { SiteHeader } from '@/components/site-header';
import { SiteFooter } from '@/components/site-footer';
import { SkipLink } from '@/components/skip-link';
import { setRequestLocale } from '@/lib/locale-server';
import { isRegistered, openGraphLocale } from '@/lib/locales';
import { siteLocales } from '@/lib/site-locales';
import { siteUrl } from '@/lib/site';
import { t } from '@/lib/i18n';
import '../fonts';
import '../globals.css';
import '@/components/ui/ui.css';
import { ErrorReference } from '@/components/error-reference';

// Brand colours and fonts become CSS custom properties here, from the single brand config file.
const brandStyles = brandCssVariables();

// Header, footer and banners read the content manager. The reads are cached for a minute, so a change staff publish
// reaches every page within about a minute without a deploy. Each language is its own set of pages, built on first
// request and refreshed by the pages' own `revalidate`. Which languages are served is switched in the panel (task 12.1)
// and read at render time; at build the API is usually not reachable, so only the default language is prerendered.
export const dynamicParams = true;
export async function generateStaticParams() {
  return (await siteLocales()).map((locale) => ({ locale }));
}

type Props = { children: ReactNode; params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Pick<Props, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  const l = setRequestLocale(locale);
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: t('home.title'), template: `%s | ${brand.name}` },
    description: t('home.tagline'),
    openGraph: { type: 'website', siteName: brand.name, locale: openGraphLocale(l) },
    twitter: { card: 'summary_large_image' },
  };
}

export default async function LocaleLayout({ children, params }: Props) {
  const { locale: raw } = await params;
  // A language that is registered but not enabled is a 404, exactly like one that does not exist. (The proxy already
  // answers 404 for it; this is the second line.)
  if (!isRegistered(raw) || !(await siteLocales()).includes(raw)) notFound();
  const locale = setRequestLocale(raw);
  return (
    <html lang={locale}>
      <head>
        <style dangerouslySetInnerHTML={{ __html: brandStyles }} />
      </head>
      <body>
        <SkipLink />
        <Banners />
        <SiteHeader />
        <main id="main">{children}</main>
        <SiteFooter />
        <ErrorReference label={t('common.errorReference')} close={t('common.closeReference')} />
      </body>
    </html>
  );
}
