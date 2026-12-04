'use client';

import { useEffect, useState } from 'react';
import { t } from '@/lib/i18n-admin';
import { type Geo, countryOptions, onCityChange, onCountryChange, zoneOptions } from '@/lib/race-geo';
import type { CustomFieldContext } from './kit';

/** The geography data is loaded on first use of the race form, not with the page: it is about 20 KB the other admin pages do not need. */
let loading: Promise<Geo> | null = null;
const loadGeo = (): Promise<Geo> => (loading ??= import('@mt/shared/geo') as Promise<Geo>);

function useGeo(): Geo | null {
  const [geo, setGeo] = useState<Geo | null>(null);
  useEffect(() => {
    let live = true;
    void loadGeo().then((g) => live && setGeo(g));
    return () => {
      live = false;
    };
  }, []);
  return geo;
}

/**
 * Country, city and time zone as three linked native controls: a select of countries, a text box with city suggestions (any town
 * can still be typed) and a select of the zones of that country. Native controls give keyboard type-ahead, focus and screen reader
 * behaviour for free. The values stay in the form under `countryCode`, `city` and `timeZone`.
 */
export function RaceGeoFields({ id, values, update }: CustomFieldContext) {
  const geo = useGeo();
  const country = String(values.countryCode ?? '');
  const city = String(values.city ?? '');
  const zone = String(values.timeZone ?? '');
  const ids = { country: `${id}-country`, city: `${id}-city`, cityList: `${id}-city-list`, zone: `${id}-zone` };
  const loadingText = t('admin.catalogue.races.fields.geoLoading');
  const countries = geo ? countryOptions(geo) : [];
  const suggestions = geo && country ? geo.citySuggestions(country) : [];
  const zones = geo ? zoneOptions(geo, country, zone) : zone ? [zone] : [];

  return (
    <>
      <div className="field">
        <label htmlFor={ids.country}>
          {t('admin.catalogue.races.fields.countryCode')}
          <span aria-hidden="true"> *</span>
        </label>
        <select id={ids.country} required aria-describedby={`${ids.country}-hint`} value={country} disabled={!geo} onChange={(e) => update(onCountryChange(geo!, e.target.value))}>
          <option value="">{geo ? t('admin.catalogue.races.fields.countryPlaceholder') : loadingText}</option>
          {countries.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <p id={`${ids.country}-hint`} className="field__hint">{t('admin.catalogue.races.fields.countryHint')}</p>
      </div>
      <div className="field">
        <label htmlFor={ids.city}>
          {t('admin.catalogue.races.fields.city')}
          <span aria-hidden="true"> *</span>
        </label>
        <input
          id={ids.city}
          type="text"
          required
          maxLength={100}
          autoComplete="off"
          list={ids.cityList}
          aria-describedby={`${ids.city}-hint`}
          value={city}
          disabled={!geo}
          onChange={(e) => update(onCityChange(geo!, country, e.target.value, zone))}
        />
        <datalist id={ids.cityList}>
          {suggestions.map((s) => (
            <option key={s.city} value={s.city} />
          ))}
        </datalist>
        <p id={`${ids.city}-hint`} className="field__hint">{t('admin.catalogue.races.fields.cityHint')}</p>
      </div>
      <div className="field">
        <label htmlFor={ids.zone}>
          {t('admin.catalogue.races.fields.timeZone')}
          <span aria-hidden="true"> *</span>
        </label>
        <select id={ids.zone} required aria-describedby={`${ids.zone}-hint`} value={zone} disabled={!geo || !country} onChange={(e) => update({ timeZone: e.target.value })}>
          <option value="">{geo ? t('admin.catalogue.races.fields.timeZonePlaceholder') : loadingText}</option>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
        <p id={`${ids.zone}-hint`} className="field__hint">{t('admin.catalogue.races.fields.timeZoneHint')}</p>
      </div>
    </>
  );
}
