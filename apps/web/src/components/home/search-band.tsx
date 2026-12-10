import { DISTANCE_KINDS } from '@/lib/catalogue';
import { monthName } from '@/lib/catalogue-format';
import { t } from '@/lib/i18n';
import { lp } from '@/lib/i18n';
import { Band } from '@/components/ui';

/** Task 17.5: place or name, month and distance, sent to the race list as the filters it already understands. A plain GET form: no script. */
export function SearchBand() {
  return (
    <Band tone="lime" size="sm" labelledBy="home-search-title">
      <h2 id="home-search-title" className="visually-hidden">{t('home.searchHeading')}</h2>
      <form method="get" action={lp('/races')} role="search" className="home-search">
        <div className="home-search__field home-search__field--wide">
          <label htmlFor="home-q">{t('home.searchPlace')}</label>
          <input id="home-q" name="q" type="search" maxLength={80} placeholder={t('home.searchPlaceholder')} />
        </div>
        <div className="home-search__field">
          <label htmlFor="home-month">{t('races.filterMonth')}</label>
          <select id="home-month" name="month" defaultValue="">
            <option value="">{t('home.anyMonth')}</option>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1} value={i + 1}>{monthName(i + 1)}</option>
            ))}
          </select>
        </div>
        <div className="home-search__field">
          <label htmlFor="home-distance">{t('races.filterDistance')}</label>
          <select id="home-distance" name="distance" defaultValue="">
            <option value="">{t('home.anyDistance')}</option>
            {DISTANCE_KINDS.map((k) => (
              <option key={k} value={k}>{t(`races.distanceKinds.${k}`)}</option>
            ))}
          </select>
        </div>
        <button className="pill pill--dark pill--lg" type="submit">{t('home.searchButton')}</button>
      </form>
    </Band>
  );
}
