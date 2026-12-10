import type { Metadata } from 'next';
import { Hero } from '@/components/home/hero';
import { AlertsSection, RacesSection, StepsSection, WhySection } from '@/components/home/home-sections';
import { SearchBand } from '@/components/home/search-band';
import '@/components/home/home.css';
import { loadHome } from '@/lib/home';
import { pageMetadata } from '@/lib/seo';
import { localeFromParams } from '@/lib/locale-server';
import { t } from '@/lib/i18n';
import { brand } from '@mt/shared/brand';

// Built ahead and refreshed at most once a minute. The panel also asks for a fresh render after the featured races or the
// collections change (the purge route). The only scripts on the page are the framework's, the hero's slide buttons and the
// alert form; with JavaScript off the first slide and every link and form still work, except sending an alert.
export const revalidate = 60;

type Props = { params?: Promise<{ locale?: string }> };

export async function generateMetadata({ params }: Props = {}): Promise<Metadata> {
  const locale = await localeFromParams(params);
  return pageMetadata({ title: brand.name, description: t('home.tagline'), path: '/', locale });
}

export default async function Home({ params }: Props = {}) {
  await localeFromParams(params);
  const { slides, tiles, chosen, collections } = await loadHome();
  return (
    <>
      <Hero slides={slides} />
      <SearchBand />
      <RacesSection tiles={tiles} chosen={chosen} collections={collections} />
      <StepsSection />
      <WhySection />
      <AlertsSection tiles={tiles} />
    </>
  );
}
