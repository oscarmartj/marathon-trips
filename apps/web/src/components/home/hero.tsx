import type { RaceSummary } from '@/lib/catalogue';
import { localisedText } from '@/lib/catalogue';
import { countryName } from '@/lib/catalogue-format';
import { lp, t } from '@/lib/i18n';
import Link from 'next/link';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { ArtPlaceholder, Button, Eyebrow } from '@/components/ui';
import { HeroControls } from './hero-controls';

function raceName(race: RaceSummary): string {
  return localisedText(race.name);
}

/**
 * Task 17.5: the full-height home hero. The headline is the agency's own line and names no destination; the featured races
 * only change the picture behind it and the caption link. Each featured race shows its approved main image (`hero` crop) or,
 * with none, the brand artwork; with no featured race there is one brand slide and no caption. Slide 1 shows without
 * JavaScript; the others stay out of the page until `HeroControls` (the one script) moves them in.
 */
export function Hero({ slides }: { slides: readonly RaceSummary[] }) {
  const names = slides.map(raceName);
  return (
    <section className="home-hero on-night" aria-labelledby="home-hero-title" data-hero>
      <div className="home-hero__slides">
        {slides.length === 0 ? (
          <div className="home-hero__slide" data-slide={0} data-active="true">
            <ArtPlaceholder ratio="16:9" seed="brand" />
          </div>
        ) : (
          slides.map((race, i) => (
            <div className="home-hero__slide" key={race.slug} data-slide={i} data-active={i === 0 ? 'true' : undefined}>
              {race.mainImage && race.mainImage.sources.hero.length > 0 ? (
                <ResponsiveImage sources={race.mainImage.sources.hero} sizes="100vw" alt="" eager={i === 0} />
              ) : (
                <ArtPlaceholder ratio="16:9" seed={race.slug} />
              )}
            </div>
          ))
        )}
      </div>
      <div className="container home-hero__content">
        <div className="home-hero__panel">
          <Eyebrow>{t('home.heroKicker')}</Eyebrow>
          <h1 id="home-hero-title" className="home-hero__title">{t('home.heroHeading')}</h1>
          <p className="home-hero__body">{t('home.heroBody')}</p>
          <div className="home-hero__actions">
            <Button href="#races" size="lg">{t('home.heroCta')}</Button>
            <Button href="#how" variant="outline-light" size="lg">{t('home.heroSecondary')}</Button>
          </div>
        </div>
        {slides.length > 0 ? (
          <div className="home-hero__foot">
            <div className="home-hero__captions" data-captions aria-live="off">
              {slides.map((race, i) => (
                <p className="home-hero__caption" key={race.slug} data-slide={i} data-active={i === 0 ? 'true' : undefined}>
                  <span className="home-hero__caption-lead">{t('home.heroNow')}</span>{' '}
                  <Link href={lp(`/races/${race.slug}`)}>{t('home.heroCaption', { name: names[i]!, place: t('races.location', { city: race.city, country: countryName(race.countryCode) }) })}</Link>
                </p>
              ))}
            </div>
            {slides.length > 1 ? <HeroControls labels={names} groupLabel={t('home.heroControls')} pauseLabel={t('home.heroPause')} playLabel={t('home.heroPlay')} /> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
