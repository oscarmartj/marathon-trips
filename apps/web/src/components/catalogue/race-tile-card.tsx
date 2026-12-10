import { editionDateText, countryName, formatDistance, monthName, nextEdition } from '@/lib/catalogue-format';
import { localisedText, type RaceSummary } from '@/lib/catalogue';
import { t } from '@/lib/i18n';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { RaceTile } from '@/components/ui';
import { DateNotice } from './date-notice';

const TILE_SIZES = '(min-width: 64rem) 33vw, (min-width: 48rem) 50vw, 100vw';

/**
 * One race in the list (task 17.7): the redesigned tile with the race's main image (`card` crop, decorative: the name is
 * beside it) or the brand placeholder. Everything shown comes from the API for this race: claim badges are exactly the claims
 * switched on for it, nothing is a sample, and no price appears (the list has none). `eager` for the tiles shown first.
 */
export function RaceTileCard({ race, eager = false }: { race: RaceSummary; eager?: boolean }) {
  const edition = nextEdition(race);
  const name = localisedText(race.name);
  const place = t('races.location', { city: race.city, country: countryName(race.countryCode) });
  const distances = race.distances.map((d) => formatDistance(d.kind, d.distanceMetres, d.name));
  const eyebrow = edition ? t('races.nextEdition', { year: edition.year, date: editionDateText(edition) }) : race.typicalMonth ? t('races.usuallyIn', { month: monthName(race.typicalMonth) }) : undefined;
  const hasExtra = race.claims.length > 0 || (edition && !edition.dateConfirmed);
  return (
    <RaceTile
      name={name}
      href={`/races/${race.slug}`}
      ctaLabel={t('races.viewRace')}
      eyebrow={eyebrow}
      subtitle={[place, ...distances].join(' · ')}
      headingLevel={2}
      media={race.mainImage && race.mainImage.sources.card.length > 0 ? <ResponsiveImage sources={race.mainImage.sources.card} sizes={TILE_SIZES} alt="" eager={eager} /> : undefined}
      extra={
        hasExtra ? (
          <>
            {edition ? <DateNotice confirmed={edition.dateConfirmed} /> : null}
            {race.claims.length > 0 ? (
              <ul className="chips chips--on-night" aria-label={t('races.claimsLabel')}>
                {race.claims.map((c) => (
                  <li key={c}>{t(`races.claims.${c}`)}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null
      }
    />
  );
}
