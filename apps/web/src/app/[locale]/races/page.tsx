import Link from 'next/link';
import type { Metadata } from 'next';
import { PageHeader } from '@/components/page-header';
import { RaceTileCard } from '@/components/catalogue/race-tile-card';
import { Band, CardGrid, SectionHeading } from '@/components/ui';
import { RaceFiltersForm } from '@/components/catalogue/race-filters';
import { CatalogueUnavailableError, PAGE_SIZE, listCountryCodes, parseFilters, racesHref, searchRaces, type RaceSearchResult } from '@/lib/catalogue';
import { pageMetadata } from '@/lib/seo';
import { localeFromParams } from '@/lib/locale-server';
import { lp, t } from '@/lib/i18n';

// Filtered and paged results are thin variants of the same list: they point at /races and ask not to be indexed.
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  await localeFromParams(params);
  const filters = parseFilters(await searchParams);
  const base = await pageMetadata({ title: t('races.title'), description: t('races.intro'), path: '/races' });
  return Object.keys(filters).length > 0 ? { ...base, robots: { index: false, follow: true } } : base;
}

// The filters are in the URL, so this page is rendered per request; the catalogue data behind it is cached for a minute.
export const revalidate = 60;

type Props = { params?: Promise<{ locale?: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function Races({ params, searchParams }: Props) {
  await localeFromParams(params);
  const filters = parseFilters(await searchParams);
  const thisYear = new Date().getUTCFullYear();
  const years = [thisYear, thisYear + 1, thisYear + 2];
  let result: RaceSearchResult | null = null;
  try {
    result = await searchRaces(filters);
  } catch (e) {
    if (!(e instanceof CatalogueUnavailableError)) throw e;
  }
  const countries = await listCountryCodes(filters.country);
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  const page = filters.page ?? 1;
  return (
    <>
      <PageHeader title={t('races.title')} intro={t('races.intro')} />
      <Band tone="tint" size="sm">
        <RaceFiltersForm filters={filters} countries={countries} years={years} />
      </Band>
      <Band tone="surface" labelledBy="results-heading">
        <SectionHeading id="results-heading" title={t('races.resultsHeading')} />
        {result === null ? (
          <p className="notice" role="alert">
            {t('races.unavailable')}
          </p>
        ) : (
          <>
            <p aria-live="polite">{result.total === 1 ? t('races.resultsCountOne') : t('races.resultsCount', { count: result.total })}</p>
            {result.items.length === 0 ? <p>{t('races.noResults')}</p> : null}
            {result.items.length > 0 ? (
              <CardGrid min="lg">
                {result.items.map((race, i) => (
                  <RaceTileCard key={race.slug} race={race} eager={i < 2} />
                ))}
              </CardGrid>
            ) : null}
            {pages > 1 ? (
              <nav aria-label={t('races.pagination')} className="pager">
                {page > 1 ? <Link className="pill pill--outline-dark" href={lp(racesHref({ ...filters, page: page - 1 }))}>{t('races.previousPage')}</Link> : null}
                <span>{t('races.pageOf', { page, pages })}</span>
                {page < pages ? <Link className="pill pill--outline-dark" href={lp(racesHref({ ...filters, page: page + 1 }))}>{t('races.nextPage')}</Link> : null}
              </nav>
            ) : null}
          </>
        )}
      </Band>
    </>
  );
}
