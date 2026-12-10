import type { ReactNode } from 'react';
import type { PublicImage } from '@mt/shared';
import { DateNotice } from '@/components/catalogue/date-notice';
import { ImageCredit } from '@/components/media/image-credit';
import { ResponsiveImage } from '@/components/media/responsive-image';
import { ArtPlaceholder, Band, Button, CardGrid, DayCard, Eyebrow, SectionHeading, StatStrip, type Stat } from '@/components/ui';
import { formatDate, editionDateText } from '@/lib/catalogue-format';
import { localisedText, type EditionDetail, type PackageDetail, type PackageSummary } from '@/lib/catalogue';
import { anyFromPrice, dayLabel, depositText, fromAmount, fromBasis, type ExtraItem } from '@/lib/race-page';
import { t } from '@/lib/i18n';

// Task 17.6: the sections of the race page. Server components only; each renders nothing when it has nothing to show.

/** The full-width header. The image is the approved main image, else the guide's own image (`fallback`), else brand artwork. */
export function RaceHero({ name, kicker, summary, image, fallback, slug, primary, secondary }: {
  name: string; kicker: string; summary: string; image: PublicImage | null; fallback?: ReactNode; slug: string;
  primary: { href: string; label: string }; secondary?: { href: string; label: string };
}) {
  const hasImage = image !== null && image.sources.hero.length > 0;
  return (
    <section className="race-hero on-night" aria-labelledby="race-title">
      <figure className="race-hero__media">
        {hasImage ? <ResponsiveImage sources={image.sources.hero} sizes="100vw" alt={image.alt} eager /> : (fallback ?? <ArtPlaceholder ratio="16:9" seed={slug} />)}
        {hasImage && (image.credit || image.licenceUrl) ? (
          <figcaption className="race-hero__credit"><ImageCredit image={image} /></figcaption>
        ) : null}
      </figure>
      <div className="container race-hero__content">
        <div className="race-hero__panel">
          {kicker ? <Eyebrow>{kicker}</Eyebrow> : null}
          <h1 id="race-title" className="race-hero__title">{name}</h1>
          {summary ? <p className="race-hero__body">{summary}</p> : null}
          <div className="race-hero__actions">
            <Button href={primary.href} size="lg">{primary.label}</Button>
            {secondary ? <Button href={secondary.href} variant="outline-light" size="lg">{secondary.label}</Button> : null}
          </div>
        </div>
      </div>
    </section>
  );
}

export function RaceFacts({ facts }: { facts: readonly Stat[] }) {
  if (facts.length === 0) return null;
  return (
    <Band tone="night" size="sm">
      <StatStrip stats={facts} />
    </Band>
  );
}

/** "The challenge" beside "Know before you go". `children` is the guide text; either side is left out when it has nothing. */
export function RaceIntro({ children, know }: { children: ReactNode; know: readonly string[] }) {
  const hasText = Boolean(children);
  if (!hasText && know.length === 0) return null;
  return (
    <Band tone="surface" labelledBy={hasText ? 'guide-heading' : 'know-heading'}>
      <div className={`race-intro${hasText && know.length > 0 ? ' race-intro--two' : ''}`}>
        {hasText ? (
          <div className="race-intro__text">
            <SectionHeading id="guide-heading" eyebrow={t('races.detail.challengeEyebrow')} title={t('races.detail.challengeHeading')} />
            {children}
          </div>
        ) : null}
        {know.length > 0 ? (
          <div className="race-know">
            <h2 id="know-heading">{t('races.detail.knowHeading')}</h2>
            <ul>{know.map((k, i) => <li key={`${i}-${k}`}>{k}</li>)}</ul>
          </div>
        ) : null}
      </div>
    </Band>
  );
}

export function RaceDays({ edition }: { edition: EditionDetail | undefined }) {
  const days = edition?.itinerary ?? [];
  if (days.length === 0) return null;
  return (
    <Band tone="tint" id="days" labelledBy="days-heading">
      <SectionHeading id="days-heading" eyebrow={t('races.detail.daysEyebrow')} title={t('races.detail.daysHeading')} />
      <CardGrid ordered min="sm">
        {days.map((d, i) => (
          <DayCard key={`${d.date ?? d.dayNumber}-${i}`} label={dayLabel(d)} title={localisedText(d.title)} text={localisedText(d.text) || undefined} raceDay={d.raceDay} />
        ))}
      </CardGrid>
    </Band>
  );
}

function PackageCard({ raceSlug, edition, pkg, detail }: { raceSlug: string; edition: EditionDetail; pkg: PackageSummary; detail: PackageDetail | null }) {
  const name = localisedText(pkg.name);
  const href = `/races/${raceSlug}/build?edition=${edition.year}&package=${encodeURIComponent(pkg.slug)}`;
  const deposit = detail ? depositText(detail.deposit, pkg.currency) : null;
  const from = pkg.fromPrice && fromAmount(pkg.fromPrice) ? pkg.fromPrice : null;
  const supporter = pkg.supporterFromPrice && fromAmount(pkg.supporterFromPrice) ? pkg.supporterFromPrice : null;
  const cta = pkg.saleStatus === 'open' ? t('races.detail.buildCta') : pkg.saleStatus === 'waitlist' || pkg.saleStatus === 'sold_out' ? t('races.detail.joinWaitlistCta') : null;
  return (
    <article className="pkg" aria-labelledby={`pkg-${pkg.id}`}>
      <p className="pkg__dates">{t('races.detail.packageDates', { checkIn: formatDate(pkg.checkInDate), checkOut: formatDate(pkg.checkOutDate) })}</p>
      <h4 id={`pkg-${pkg.id}`} className="pkg__name">{name}</h4>
      <ul className="chips pkg__status" aria-label={t('races.detail.saleStatusLabel')}>
        <li>{t(`races.detail.saleStatuses.${pkg.saleStatus}`)}</li>
        {/* Only when the API says so: the race claim is on and every entry stock is confirmed by the supplier. */}
        {pkg.guaranteedEntry ? <li>{t('races.guaranteedEntry')}</li> : null}
      </ul>
      {from ? (
        <>
          <p className="pkg__price">{t('races.detail.fromPrice', { amount: fromAmount(from) })}</p>
          {fromBasis(from).map((line) => <p className="pkg__note" key={line}>{line}</p>)}
        </>
      ) : null}
      {supporter ? (
        <>
          <p className="pkg__price pkg__price--supporter">{t('races.detail.supporterFromPrice', { amount: fromAmount(supporter) })}</p>
          {fromBasis(supporter, { supporter: true }).map((line) => <p className="pkg__note" key={line}>{line}</p>)}
        </>
      ) : null}
      {deposit ? <p className="pkg__note">{deposit}</p> : null}
      {cta ? (
        <Button className="pkg__cta" href={href} variant="dark">
          {cta}<span className="visually-hidden">: {name}</span>
        </Button>
      ) : null}
    </article>
  );
}

/** The packages of every edition, the current one first. `details` holds each package's own read (deposit), by package id. */
export function RacePackages({ raceSlug, editions, details }: { raceSlug: string; editions: readonly EditionDetail[]; details: ReadonlyMap<string, PackageDetail | null> }) {
  return (
    <Band tone="night" id="packages" labelledBy="packages-heading">
      <SectionHeading id="packages-heading" eyebrow={t('races.detail.editionsHeading')} title={t('races.detail.chooseHeading')} />
      <div className="race-editions">
        {editions.map((e) => (
          <section key={e.year} aria-labelledby={`edition-${e.year}`}>
            <div className="race-edition__head">
              <h3 id={`edition-${e.year}`}>{t('races.detail.editionHeading', { year: e.year })}</h3>
              <p>{editionDateText(e)}</p>
              <DateNotice confirmed={e.dateConfirmed} />
              {e.status === 'cancelled' || e.status === 'completed' ? <p>{t('races.detail.editionStatus', { status: t(`races.detail.editionStatuses.${e.status}`) })}</p> : null}
              {localisedText(e.notes) ? <p>{localisedText(e.notes)}</p> : null}
            </div>
            {e.packages.length === 0 ? (
              <p>{t('races.detail.noPackages')}</p>
            ) : (
              <CardGrid>
                {e.packages.map((p) => <PackageCard key={p.id} raceSlug={raceSlug} edition={e} pkg={p} detail={details.get(p.id) ?? null} />)}
              </CardGrid>
            )}
          </section>
        ))}
      </div>
      {anyFromPrice(editions) ? <p className="race-packages__note">{t('races.detail.priceNote')}</p> : null}
    </Band>
  );
}

export function RaceExtras({ extras }: { extras: readonly ExtraItem[] }) {
  if (extras.length === 0) return null;
  return (
    <Band tone="surface" labelledBy="extras-heading">
      <SectionHeading id="extras-heading" title={t('races.detail.extrasHeading')} />
      <p className="race-section-note">{t('races.detail.extrasIntro')}</p>
      <CardGrid>
        {extras.map((x) => (
          <div className="extra" key={x.key}>
            <h3>{x.name}</h3>
            {x.description ? <p>{x.description}</p> : null}
          </div>
        ))}
      </CardGrid>
    </Band>
  );
}

export function RaceFinalBand({ name, open }: { name: string; open: boolean }) {
  return (
    <Band tone="red" labelledBy="final-heading">
      <div className="race-final">
        <h2 id="final-heading">{t(open ? 'races.detail.finalOpen' : 'races.detail.finalSoon', { name })}</h2>
        <Button href={open ? '#packages' : '#alert-heading'} variant="dark" size="lg">{t(open ? 'races.detail.buildTrip' : 'races.detail.getAlert')}</Button>
      </div>
    </Band>
  );
}

