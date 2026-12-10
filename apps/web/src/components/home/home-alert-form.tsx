'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n';

export interface AlertRace {
  slug: string;
  name: string;
}

/**
 * Task 17.5: the alert form of the home page's red band. It is the race page's flow (5.3) with a race to choose, because an
 * alert is always for one race: same endpoint, same double confirmation, same answer for every address.
 */
export function HomeAlertForm({ races }: { races: readonly AlertRace[] }) {
  const [race, setRace] = useState(races.length === 1 ? races[0]!.slug : '');
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!race) return setError(t('home.alertsChoose'));
    setState('sending');
    const r = await api('/alerts/subscriptions', { method: 'POST', body: { email: email.trim(), raceSlug: race } });
    if (r.status === 202) setState('sent');
    else {
      setState('idle');
      setError(r.status === 422 ? t('alerts.invalidEmail') : r.status === 429 ? t('alerts.tooMany') : t('alerts.failed'));
    }
  }

  if (state === 'sent') return <p className="home-alerts__sent" role="status">{t('alerts.sent')}</p>;
  return (
    <form className="home-alerts__form" onSubmit={submit} noValidate>
      <div className="home-search__field">
        <label htmlFor="home-alert-race">{t('home.alertsRace')}</label>
        <select id="home-alert-race" value={race} onChange={(e) => setRace(e.target.value)} required>
          <option value="">{t('home.alertsPick')}</option>
          {races.map((r) => (
            <option key={r.slug} value={r.slug}>{r.name}</option>
          ))}
        </select>
      </div>
      <div className="home-search__field">
        <label htmlFor="home-alert-email">{t('alerts.email')}</label>
        <input id="home-alert-email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <button className="pill pill--dark pill--lg" type="submit" disabled={state === 'sending'}>{state === 'sending' ? t('alerts.sending') : t('alerts.submit')}</button>
      {error ? <p className="home-alerts__error" role="alert">{error}</p> : null}
    </form>
  );
}
