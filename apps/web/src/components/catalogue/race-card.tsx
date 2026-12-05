import Link from 'next/link';
import { editionDateText, countryName, formatDistance, monthName, nextEdition } from '@/lib/catalogue-format';
import { localisedText, type RaceSummary } from '@/lib/catalogue';
import { lp, t } from '@/lib/i18n';
import { MediaPlaceholder } from '@/components/media/media-placeholder';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { DateNotice } from './date-notice';

/** The grids that hold race cards: one column on small screens, two or three from 48rem (globals.css). */
export const CARD_SIZES = { 2: '(min-width: 48rem) 50vw, 100vw', 3: '(min-width: 48rem) 33vw, 100vw' } as const;

/**
 * One race in a list. Claim badges are exactly the claims the API reports as switched on for this race.
 * Task 15.2c: the race's main image (`card` crop) above the name, or the brand placeholder. The image is decorative here
 * (`alt=""`): the race name is the link right beside it, so it would only be announced twice. `eager` for the cards the
 * page shows first (plan 15.2, section 6); the rest load lazily.
 */
export function RaceCard({ race, headingLevel = 3, eager = false, columns = 2 }: { race: RaceSummary; headingLevel?: 2 | 3; eager?: boolean; columns?: 2 | 3 }) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  const edition = nextEdition(race);
  const name = localisedText(race.name);
  return (
    <article className="card stack race-card">
      <div className="media-frame media-frame--card">
        {race.mainImage && race.mainImage.sources.card.length > 0 ? (
          <ResponsiveImage sources={race.mainImage.sources.card} sizes={CARD_SIZES[columns]} alt="" eager={eager} />
        ) : (
          <MediaPlaceholder ratio="4:3" />
        )}
      </div>
      <Heading>
        <Link href={lp(`/races/${race.slug}`)}>{name}</Link>
      </Heading>
      <p>{t('races.location', { city: race.city, country: countryName(race.countryCode) })}</p>
      {race.distances.length > 0 ? (
        <ul className="chips" aria-label={t('races.distancesLabel')}>
          {race.distances.map((d) => (
            <li key={d.id}>{formatDistance(d.kind, d.distanceMetres, d.name)}</li>
          ))}
        </ul>
      ) : null}
      {edition ? (
        <p>
          {t('races.nextEdition', { year: edition.year, date: editionDateText(edition) })}
        </p>
      ) : race.typicalMonth ? (
        <p>{t('races.usuallyIn', { month: monthName(race.typicalMonth) })}</p>
      ) : null}
      {edition ? <DateNotice confirmed={edition.dateConfirmed} /> : null}
      {race.claims.length > 0 ? (
        <ul className="chips" aria-label={t('races.claimsLabel')}>
          {race.claims.map((c) => (
            <li key={c}>{t(`races.claims.${c}`)}</li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
