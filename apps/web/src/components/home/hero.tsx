import type { CSSProperties } from 'react';
import Link from 'next/link';
import type { RaceSummary } from '@/lib/catalogue';
import { localisedText } from '@/lib/catalogue';
import { countryName } from '@/lib/catalogue-format';
import { lp, t } from '@/lib/i18n';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { ArtPlaceholder, Button, Eyebrow } from '@/components/ui';

/** Seconds each slide stays; `home.css` has the matching keyframes for 2 to 5 slides (see `MAX_SLIDES`). */
const SLIDE_SECONDS = 7;
/** The first slide starts already this far into its turn, so it is fully shown from the first paint. */
const LEAD_SECONDS = 1;

function raceName(race: RaceSummary): string {
  return localisedText(race.name);
}

/** The animation start of slide `i` of `n`: negative, so every slide begins part way round and slide 0 is showing at once. */
function slideStyle(i: number, n: number): CSSProperties {
  return { '--hero-delay': `${-(LEAD_SECONDS + (n - i) * SLIDE_SECONDS)}s` } as CSSProperties;
}

/**
 * Task 17.5: the full-height home hero, with no script at all. The headline is the agency's own line and names no
 * destination; the featured races only change the picture behind it and the caption link. Each featured race shows its
 * approved main image (`hero` crop) or, with none, the brand artwork; with no featured race there is one brand slide and no
 * caption. Slide 1 shows with no styles loaded or for people who ask for reduced motion; otherwise CSS animations turn the
 * slides every few seconds. The slide buttons are radio buttons (arrow keys and Tab work) and "Pause slideshow" is a
 * checkbox; `:has()` in `home.css` reads them, so choosing a slide or pausing stops the rotation (WCAG 2.2.2). The pointer
 * over the caption bar and keyboard focus anywhere in the hero also hold the rotation.
 */
export function Hero({ slides }: { slides: readonly RaceSummary[] }) {
  const names = slides.map(raceName);
  const many = slides.length > 1;
  const classes = ['home-hero', 'on-night', ...(many ? ['home-hero--rotating', `home-hero--${slides.length}`] : [])];
  return (
    <section className={classes.join(' ')} aria-labelledby="home-hero-title">
      <div className="home-hero__slides">
        {slides.length === 0 ? (
          <div className="home-hero__slide" data-slide={0}>
            <ArtPlaceholder ratio="16:9" seed="brand" />
          </div>
        ) : (
          slides.map((race, i) => (
            <div className="home-hero__slide" key={race.slug} data-slide={i} style={slideStyle(i, slides.length)}>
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
            <div className="home-hero__captions">
              {slides.map((race, i) => (
                <p className="home-hero__caption" key={race.slug} data-slide={i} style={slideStyle(i, slides.length)}>
                  <span className="home-hero__caption-lead">{t('home.heroNow')}</span>{' '}
                  <Link href={lp(`/races/${race.slug}`)}>{t('home.heroCaption', { name: names[i]!, place: t('races.location', { city: race.city, country: countryName(race.countryCode) }) })}</Link>
                </p>
              ))}
            </div>
            {many ? (
              <fieldset className="home-hero__controls">
                <legend className="visually-hidden">{t('home.heroControls')}</legend>
                {names.map((name, i) => (
                  <span className="home-hero__choice" key={slides[i]!.slug}>
                    <input className="home-hero__radio" type="radio" name="hero-slide" id={`hero-slide-${i}`} />
                    <label className="home-hero__dot" htmlFor={`hero-slide-${i}`}>{name}</label>
                  </span>
                ))}
                <span className="home-hero__choice">
                  <input className="home-hero__radio home-hero__pause-input" type="checkbox" id="hero-pause" />
                  <label className="home-hero__dot home-hero__pause" htmlFor="hero-pause">{t('home.heroPause')}</label>
                </span>
              </fieldset>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
