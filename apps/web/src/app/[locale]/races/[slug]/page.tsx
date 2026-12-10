import '@/components/race/race.css';
import { RaceBeacon } from '@/components/race-beacon';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AlertForm } from '@/components/alerts/alert-form';
import { ContentImage } from '@/components/content-image';
import { Prose } from '@/components/prose';
import { RaceGallery } from '@/components/media/race-gallery';
import { RaceDays, RaceExtras, RaceFacts, RaceFinalBand, RaceHero, RaceIntro, RacePackages } from '@/components/race/race-sections';
import { Band, SectionHeading } from '@/components/ui';
import { shareImageOf } from '@/lib/race-media';
import { countryName, editionDateText, formatDistance, hasOpenPackage, monthName, nextEdition } from '@/lib/catalogue-format';
import { getRace, listRaceSlugs, localisedText } from '@/lib/catalogue';
import { accentStyle, extrasOf, readPackages } from '@/lib/race-page';
import { getGuide } from '@/lib/content';
import { JsonLdScript } from '@/components/json-ld';
import { breadcrumbJsonLd, pageMetadata, raceDescription, raceEventsJsonLd } from '@/lib/seo';
import { localeFromParams } from '@/lib/locale-server';
import { lp, t } from '@/lib/i18n';

// Built ahead for the races known at deploy time, and on first request for new ones; refreshed at most once a minute.
export const revalidate = 60;
export async function generateStaticParams() {
  return (await listRaceSlugs()).map((slug) => ({ slug }));
}

type Props = { params: Promise<{ locale?: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await localeFromParams(params);
  const slug = (await params).slug;
  const [race, guide] = await Promise.all([getRace(slug), getGuide(slug)]);
  return race
    ? pageMetadata({
        title: guide?.seoTitle || localisedText(race.name), description: guide?.seoDescription || raceDescription(race), path: `/races/${race.slug}`,
        // Task 15.2c: the main image as the share image; without one, the drawn opengraph-image of this segment.
        image: shareImageOf(race.mainImage, localisedText(race.name)),
      })
    : { title: t('races.detail.notFoundTitle'), robots: { index: false } };
}

export default async function RacePage({ params }: Props) {
  await localeFromParams(params);
  const { slug } = await params;
  const [race, guide] = await Promise.all([getRace(slug), getGuide(slug)]);
  if (!race) notFound();
  const name = localisedText(race.name);
  const summary = localisedText(race.summary);
  // The alert is for people who cannot book yet: it goes away once a package is open.
  const anyOpen = hasOpenPackage(race);
  const current = nextEdition(race);
  // The current edition first, then the others in the API's order.
  const editions = current ? [current, ...race.editions.filter((e) => e !== current)] : race.editions;
  // Task 17.6: a package's deposit and the extras it offers are not in the race payload, so each package is read on its own
  // (cached like the race). A read that fails only leaves that package without a deposit line and its extras unlisted.
  const reads = await readPackages(race.slug, editions);
  const details = new Map(reads.map((r) => [r.id, r.detail]));
  const extras = extrasOf(reads.filter((r) => r.year === current?.year).map((r) => r.detail));
  const facts = race.challengeFacts.flatMap((f) => {
    const value = localisedText(f.value);
    const label = localisedText(f.label);
    return value && label ? [{ value, label }] : [];
  });
  const know = race.knowBeforeYouGo.map((k) => localisedText(k)).filter(Boolean);
  const place = t('races.location', { city: race.city, country: countryName(race.countryCode) });
  const kicker = current ? t('races.detail.heroKicker', { place, dates: editionDateText(current) }) : place;
  const hasDays = (current?.itinerary.length ?? 0) > 0;
  const guideText = (
    <>
      {race.typicalMonth ? <p>{t('races.detail.typicalMonth', { month: monthName(race.typicalMonth) })}</p> : null}
      {race.claims.length > 0 ? (
        <ul className="chips" aria-label={t('races.claimsLabel')}>
          {race.claims.map((c) => (
            <li key={c}>{t(`races.claims.${c}`)}</li>
          ))}
        </ul>
      ) : null}
      {race.distances.length > 0 ? (
        <>
          <h3>{t('races.detail.distancesHeading')}</h3>
          <ul>
            {race.distances.map((d) => (
              <li key={d.id}>{formatDistance(d.kind, d.distanceMetres, d.name)}</li>
            ))}
          </ul>
        </>
      ) : null}
      {/* The guide sections come from the content manager; a section staff have not written shows the general wording. */}
      {guide?.course ? (
        <>
          <h3>{t('races.detail.courseHeading')}</h3>
          <Prose text={guide.course} />
        </>
      ) : null}
      {guide?.climate ? (
        <>
          <h3>{t('races.detail.climateHeading')}</h3>
          <Prose text={guide.climate} />
        </>
      ) : null}
      <h3>{t('races.detail.entryHeading')}</h3>
      {guide?.entry ? <Prose text={guide.entry} /> : <p>{t('races.detail.entryBody')}</p>}
      <h3>{t('races.detail.travelHeading')}</h3>
      {guide?.travelTips ? <Prose text={guide.travelTips} /> : <p>{t('races.detail.travelBody')}</p>}
      {race.websiteUrl ? (
        <p>
          <a href={race.websiteUrl} rel="noopener noreferrer">
            {t('races.detail.website')}
          </a>
        </p>
      ) : null}
    </>
  );
  return (
    <div style={accentStyle(race.accent)}>
      <RaceBeacon raceSlug={race.slug} kind="view" />
      <JsonLdScript
        data={[
          breadcrumbJsonLd([
            { name: t('nav.home'), path: lp('/') },
            { name: t('nav.races'), path: lp('/races') },
            { name, path: lp(`/races/${race.slug}`) },
          ]),
          ...raceEventsJsonLd(race),
        ]}
      />
      <RaceHero
        name={t('races.detail.title', { name })}
        kicker={kicker}
        summary={summary}
        slug={race.slug}
        // Task 15.2c: the race's main image (hero crop, the page's largest element: loaded first); else the guide's image; else brand artwork.
        image={race.mainImage}
        fallback={guide?.heroMedia ? <ContentImage media={guide.heroMedia} /> : undefined}
        primary={anyOpen ? { href: '#packages', label: t('races.detail.buildTrip') } : { href: '#alert-heading', label: t('races.detail.getAlert') }}
        secondary={hasDays ? { href: '#days', label: t('races.detail.seeDays') } : undefined}
      />
      <RaceFacts facts={facts} />
      <RaceIntro know={know}>{guideText}</RaceIntro>
      <RaceDays edition={current} />
      <RaceGallery items={race.gallery ?? []} />
      <RacePackages raceSlug={race.slug} editions={editions} details={details} />
      <RaceExtras extras={extras} />
      {anyOpen ? null : (
        <Band tone="tint" labelledBy="alert-heading" className="race-alert">
          <div className="stack">
            <SectionHeading id="alert-heading" title={t('alerts.heading')} />
            <p>{t('alerts.intro')}</p>
            <AlertForm raceSlug={race.slug} />
          </div>
        </Band>
      )}
      <RaceFinalBand name={name} open={anyOpen} />
    </div>
  );
}
