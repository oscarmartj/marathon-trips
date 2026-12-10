import Link from 'next/link';
import type { ReactNode } from 'react';
import { brand } from '@mt/shared/brand';
import { localisedText, type Distance, type PublicCollection } from '@/lib/catalogue';
import { countryName, editionDateText, formatDistance, nextEdition } from '@/lib/catalogue-format';
import type { HomeTile } from '@/lib/home';
import { lp, t } from '@/lib/i18n';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { ArtPlaceholder, Band, Button, CardGrid, CollectionChips, Eyebrow, RaceTile, SectionHeading } from '@/components/ui';

const TILE_SIZES = '(min-width: 75rem) 25vw, (min-width: 48rem) 33vw, 100vw';

/** The line above a tile's name: its state and dates. Only what the catalogue holds: a race with no dates shows no date. */
function tileEyebrow({ race, status }: HomeTile): string | undefined {
  const edition = nextEdition(race);
  const label = status === 'open' ? t('home.tileOpen') : status === 'soon' ? t('home.tileSoon') : undefined;
  const date = edition?.startDate ? `${editionDateText(edition)}${edition.dateConfirmed ? '' : ` (${t('home.tileDateUnconfirmed')})`}` : undefined;
  return [label, date].filter(Boolean).join(' · ') || undefined;
}

function distanceLabel(d: Distance): string {
  return formatDistance(d.kind, d.distanceMetres, d.name);
}

function Tile({ tile }: { tile: HomeTile }) {
  const { race, status } = tile;
  const name = localisedText(race.name);
  const place = t('races.location', { city: race.city, country: countryName(race.countryCode) });
  const distances = race.distances.map(distanceLabel).join(', ');
  const soon = status === 'soon';
  return (
    <RaceTile
      name={name}
      href={soon ? `/races/${race.slug}#alert-heading` : `/races/${race.slug}`}
      ctaLabel={soon ? t('home.tileNotify') : t('home.tileSee')}
      variant={soon ? 'coming-soon' : 'open'}
      eyebrow={tileEyebrow(tile)}
      subtitle={[place, distances].filter(Boolean).join(' · ')}
      media={
        race.mainImage && race.mainImage.sources.card.length > 0 ? (
          <ResponsiveImage sources={race.mainImage.sources.card} sizes={TILE_SIZES} alt="" eager={false} />
        ) : undefined
      }
    />
  );
}

/** The collection links and the large race tiles (open first, then "Coming soon"). Nothing at all when there are no races. */
export function RacesSection({ tiles, chosen, collections }: { tiles: readonly HomeTile[]; chosen: boolean; collections: readonly PublicCollection[] }) {
  if (tiles.length === 0) return null;
  const chips = collections.length > 0 ? [{ label: t('home.chipAll'), href: '/races', current: true }, ...collections.map((c) => ({ label: localisedText(c.name), href: `/races?collection=${encodeURIComponent(c.slug)}` }))] : [];
  return (
    <section id="races" className="container home-races section" aria-labelledby="featured-heading">
      <SectionHeading id="featured-heading" eyebrow={t(chosen ? 'home.racesEyebrowFeatured' : 'home.racesEyebrow')} title={t('home.racesHeading')} />
      <CollectionChips items={chips} label={t('home.chipsLabel')} />
      <CardGrid min="lg">
        {tiles.map((tile) => (
          <Tile key={tile.race.slug} tile={tile} />
        ))}
      </CardGrid>
      <p className="home-races__all">
        <Link className="link-block" href={lp('/races')}>{t('home.seeAll')}</Link>
      </p>
    </section>
  );
}

/** "You run. We handle the rest." in four steps. */
export function StepsSection() {
  return (
    <Band tone="tint" id="how" labelledBy="steps-heading">
      <SectionHeading id="steps-heading" title={t('home.stepsHeading')} />
      <CardGrid min="sm" ordered>
        {[1, 2, 3, 4].map((n) => (
          <div className="home-step" key={n}>
            <p className="home-step__number" aria-hidden="true">{String(n).padStart(2, '0')}</p>
            <h3 className="home-step__title">{t(`home.step${n}Title`)}</h3>
            <p className="home-step__body">{t(`home.step${n}Body`)}</p>
          </div>
        ))}
      </CardGrid>
    </Band>
  );
}

/** What the agency promises: the agency's voice, no founder. */
export function WhySection(): ReactNode {
  return (
    <section id="why" className="container home-why section" aria-labelledby="why-heading">
      <div className="home-why__art">
        <ArtPlaceholder ratio="5:4" seed="why" tone="tint" />
      </div>
      <div className="home-why__text">
        <Eyebrow>{t('home.whyEyebrow', { brand: brand.name })}</Eyebrow>
        <h2 id="why-heading" className="section-heading__title">{t('home.whyHeading')}</h2>
        <p className="home-why__intro">{t('home.whyIntro')}</p>
        <ul className="home-why__list">
          {[1, 2, 3, 4].map((n) => (
            <li key={n}>{t(`home.whyPoint${n}`)}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function isComingSoon(tile: HomeTile): boolean {
  return tile.status === 'soon';
}

/**
 * The red band for races that are not open yet: each race links to its page, where the opening alert form (5.3) lives, so the
 * band needs no script. Only races that are coming soon are listed; with none, the band is left out.
 */
export function AlertsSection({ tiles }: { tiles: readonly HomeTile[] }) {
  const soon = tiles.filter(isComingSoon);
  if (soon.length === 0) return null;
  return (
    <Band tone="red" id="alerts" labelledBy="alerts-heading">
      <div className="home-alerts">
        <div className="home-alerts__intro">
          <h2 id="alerts-heading" className="section-heading__title">{t('home.alertsHeading')}</h2>
          <p>{t('home.alertsIntro')}</p>
        </div>
        <ul className="home-alerts__races" aria-label={t('home.alertsList')}>
          {soon.map(({ race }) => (
            <li key={race.slug}>
              <Button href={`/races/${race.slug}#alert-heading`} variant="dark">
                {t('home.alertsLink', { name: localisedText(race.name) })}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Band>
  );
}
