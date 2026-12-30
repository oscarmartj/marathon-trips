'use client';

import { useState } from 'react';
import { DISTANCE_KINDS, RACE_TYPES } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU, slugify, withEnAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { distanceDefaults, raceProblems, sameName, usableEditions, type RaceDraft } from '@/lib/new-trip-panel';
import { Status } from '../../auth/field';
import { catalogueError } from './kit';
import { RaceGeoFields } from './race-geo-fields';
import { ErrorSummary, StepActions, WField, describedBy, type Problem, type StepProps } from './new-trip';

const R = 'admin.newTrip.race';
const NEW_EDITION = '__new__';

interface RaceMatch {
  id: string;
  name: string;
  city: string;
  countryCode: string;
  status: string;
}
interface RaceRow {
  id: string;
  name: unknown;
  city: string;
  countryCode: string;
  status: string;
}

/**
 * Step 1: the race, its date (which makes the edition of that year) and one distance (name and length from its kind).
 * For a race that already exists only what it lacks is asked: a distance, an edition to sell. A race of the same name is
 * shown and only used when the person chooses it.
 */
export function RaceStep({ trip, setIds, next }: StepProps) {
  const race = trip.race;
  const first = distanceDefaults('marathon');
  const [v, setV] = useState<RaceDraft>({ name: '', countryCode: 'AU', city: '', timeZone: '', raceDate: '', summary: '', distanceKind: 'marathon', distanceName: first.name, distanceMetres: first.metres });
  const editions = race ? usableEditions(race.editions) : [];
  const [editionChoice, setEditionChoice] = useState<string>(trip.ids.editionId ?? editions[0]?.id ?? NEW_EDITION);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [match, setMatch] = useState<RaceMatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [raceType, setRaceType] = useState<string>('road');
  const newRace = !race;
  const needsDistance = !race || race.distances.length === 0;
  const editionFixed = trip.ids.packageId !== null && trip.ids.editionId !== null;
  const needsDate = newRace || (!editionFixed && (editions.length === 0 || editionChoice === NEW_EDITION));
  const set = (patch: Partial<RaceDraft>) => {
    setV((prev) => ({ ...prev, ...patch }));
    if (patch.name !== undefined) setMatch(null);
  };
  const setKind = (kind: string) => {
    const d = distanceDefaults(kind);
    set({ distanceKind: kind, distanceName: d.name, distanceMetres: d.metres });
  };

  async function addDistance(raceId: string): Promise<boolean> {
    const r = await api(`/admin/catalogue/races/${raceId}/distances`, { method: 'POST', body: { kind: v.distanceKind, distanceMetres: Number(v.distanceMetres), name: withEnAU(undefined, v.distanceName) } });
    if (r.status >= 200 && r.status < 300) return true;
    setFailure(t(`${R}.failDistance`, { error: catalogueError(r) }));
    return false;
  }

  async function submit(useExisting?: RaceMatch) {
    if (busy) return;
    setFailure(null);
    if (useExisting) {
      // The person chose the race that already exists: from now on only what it lacks is asked.
      setMatch(null);
      setIds({ raceId: useExisting.id, editionId: null, packageId: null });
      await Promise.resolve();
      return;
    }
    const found = raceProblems(v, { newRace, needsDate, needsDistance });
    // The web address is made from the name: a name with no letters or digits it can use gives none.
    if (newRace && v.name.trim() !== '' && slugify(v.name.trim()) === '') found.unshift({ field: 'name', key: 'raceNameAddress' });
    const fieldId: Record<string, string> = { name: 'new-trip-name', country: 'new-trip-geo-country', city: 'new-trip-geo-city', zone: 'new-trip-geo-zone', raceDate: 'new-trip-date', distanceName: 'new-trip-distance-name', distanceMetres: 'new-trip-distance-metres', summary: 'new-trip-summary' };
    setProblems(found.map((p) => ({ field: fieldId[p.field] ?? 'new-trip-name', text: t(`admin.newTrip.errors.${p.key}`) })));
    if (found.length > 0) return;
    setBusy(true);
    let moveOn = false;
    try {
      let raceId = race?.id ?? null;
      let editionId = editionFixed ? trip.ids.editionId : null;
      if (!raceId) {
        const name = v.name.trim();
        const listed = await api<{ items: RaceRow[] }>(`/admin/catalogue/races?q=${encodeURIComponent(name.slice(0, 80))}&pageSize=50`);
        if (listed.status !== 200) {
          setFailure(catalogueError(listed));
          return;
        }
        const same = listed.body.items.find((r) => sameName(enAU(r.name), name));
        if (same) {
          setMatch({ id: same.id, name: enAU(same.name), city: same.city, countryCode: same.countryCode, status: same.status });
          return;
        }
        const created = await api<{ id: string }>('/admin/catalogue/races', {
          method: 'POST',
          body: {
            slug: slugify(name), name: withEnAU(undefined, name), countryCode: v.countryCode, city: v.city.trim(), timeZone: v.timeZone, raceType,
            typicalMonth: Number(v.raceDate.slice(5, 7)), summary: withEnAU(undefined, v.summary), firstEdition: { startDate: v.raceDate, endDate: null, dateStatus: 'provisional' },
          },
        });
        if (created.status !== 201) {
          setFailure(catalogueError(created));
          return;
        }
        raceId = (created.body as { id: string }).id;
        const read = await api<{ editions: Array<{ id: string }> }>(`/admin/catalogue/races/${raceId}`);
        editionId = read.status === 200 ? (read.body.editions[0]?.id ?? null) : null;
        // The race is saved: the address names it now, so a failure below loses nothing and "Continue" carries on.
        setIds({ raceId, editionId, packageId: null });
      } else if (!editionId) {
        if (needsDate) {
          const made = await api<{ id: string }>(`/admin/catalogue/races/${race!.id}/editions`, { method: 'POST', body: { year: Number(v.raceDate.slice(0, 4)), startDate: v.raceDate, dateStatus: 'provisional' } });
          if (made.status !== 201) {
            setFailure(t(`${R}.failEdition`, { error: catalogueError(made) }));
            return;
          }
          editionId = (made.body as { id: string }).id;
          // A retry after a later failure uses this edition, never makes another (one per year).
          setEditionChoice(editionId);
        } else editionId = editionChoice;
        setIds({ raceId, editionId });
      }
      if (needsDistance && !(await addDistance(raceId))) return;
      if (editionId) moveOn = true;
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      // Whatever happened, read again what is saved, so "Save and continue" carries on from there.
      await trip.reload();
      setBusy(false);
      if (moveOn) next();
    }
  }

  const geo = { id: 'new-trip-geo', values: { countryCode: v.countryCode, city: v.city, timeZone: v.timeZone }, update: function update(p: Record<string, string | boolean>) { set(p as Partial<RaceDraft>); } };
  function err(field: string) { return problems.find(function about(p) { return p.field === field; })?.text ?? null; }
  const otherLength = v.distanceKind === 'ultra' || v.distanceKind === 'other';

  return (
    <form method="post" className="form stack form--wide" noValidate aria-labelledby="new-trip-step-title" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <ErrorSummary problems={problems} />
      {race ? (
        <div className="stack">
          <p>{t(`${R}.existing`, { name: enAU(race.name) || race.slug, city: race.city, country: race.countryCode, status: t(`admin.catalogue.raceStatuses.${race.status}`) })}</p>
          {race.distances.length > 0 ? <p>{t(`${R}.distances`, { list: race.distances.map((d) => enAU(d.name)).join(', ') })}</p> : null}
        </div>
      ) : (
        <>
          <WField id="new-trip-name" label={t(`${R}.name`)} hint={t(`${R}.nameHint`)} error={err('new-trip-name')}>
            <input id="new-trip-name" type="text" maxLength={150} required value={v.name} aria-describedby={describedBy('new-trip-name', true, !!err('new-trip-name'))} aria-invalid={err('new-trip-name') ? true : undefined} onChange={(e) => set({ name: e.target.value })} />
          </WField>
          <RaceGeoFields {...geo} />
          <WField id="new-trip-race-type" label={t('admin.catalogue.races.fields.raceType')} hint={t(`${R}.typeHint`)}>
            <select id="new-trip-race-type" value={raceType} aria-describedby="new-trip-race-type-hint" onChange={(e) => setRaceType(e.target.value)}>
              {RACE_TYPES.map((k) => <option key={k} value={k}>{t(`admin.catalogue.raceTypes.${k}`)}</option>)}
            </select>
          </WField>
        </>
      )}
      {match ? (
        <div className="notice stack" role="status" data-testid="new-trip-race-exists">
          <p>{t(`${R}.exists`, { name: match.name, city: match.city, country: match.countryCode, status: t(`admin.catalogue.raceStatuses.${match.status}`) })}</p>
          <div className="actions"><button type="button" className="btn" onClick={() => void submit(match)}>{t(`${R}.useExisting`, { name: match.name })}</button></div>
          <p>{t(`${R}.orRename`)}</p>
        </div>
      ) : null}
      {race && !editionFixed && editions.length > 0 ? (
        <WField id="new-trip-edition" label={t(`${R}.edition`)}>
          <select id="new-trip-edition" value={editionChoice} onChange={(e) => setEditionChoice(e.target.value)}>
            {editions.map((e) => <option key={e.id} value={e.id}>{t(`${R}.editionOption`, { year: e.year, status: t(`admin.catalogue.editionStatuses.${e.status}`) })}</option>)}
            <option value={NEW_EDITION}>{t(`${R}.newEdition`)}</option>
          </select>
        </WField>
      ) : null}
      {needsDate ? (
        <WField id="new-trip-date" label={t(`${R}.date`)} hint={t(`${R}.dateHint`)} error={err('new-trip-date')}>
          <input id="new-trip-date" type="date" min="2000-01-01" max="2200-12-31" required value={v.raceDate} aria-describedby={describedBy('new-trip-date', true, !!err('new-trip-date'))} aria-invalid={err('new-trip-date') ? true : undefined} onChange={(e) => set({ raceDate: e.target.value })} />
        </WField>
      ) : null}
      {needsDistance ? (
        <fieldset className="field stack">
          <legend>{t(`${R}.distance`)}</legend>
          <WField id="new-trip-distance-kind" label={t(`${R}.distanceKind`)}>
            <select id="new-trip-distance-kind" value={v.distanceKind} onChange={(e) => setKind(e.target.value)}>
              {DISTANCE_KINDS.map((k) => <option key={k} value={k}>{t(`admin.catalogue.distanceKinds.${k}`)}</option>)}
            </select>
          </WField>
          <details className="field" open={otherLength || !!err('new-trip-distance-name') || !!err('new-trip-distance-metres')}>
            <summary>{v.distanceMetres ? t(`${R}.distanceSummary`, { name: v.distanceName, metres: v.distanceMetres }) : t(`${R}.distanceSummaryNoLength`, { name: v.distanceName })}</summary>
            <WField id="new-trip-distance-name" label={t(`${R}.distanceName`)} error={err('new-trip-distance-name')}>
              <input id="new-trip-distance-name" type="text" maxLength={100} value={v.distanceName} aria-describedby={describedBy('new-trip-distance-name', false, !!err('new-trip-distance-name'))} onChange={(e) => set({ distanceName: e.target.value })} />
            </WField>
            <WField id="new-trip-distance-metres" label={t(`${R}.distanceMetres`)} error={err('new-trip-distance-metres')}>
              <input id="new-trip-distance-metres" type="number" inputMode="numeric" min={1} max={1000000} value={v.distanceMetres} aria-describedby={describedBy('new-trip-distance-metres', false, !!err('new-trip-distance-metres'))} onChange={(e) => set({ distanceMetres: e.target.value })} />
            </WField>
          </details>
        </fieldset>
      ) : null}
      {newRace ? (
        <WField id="new-trip-summary" label={t(`${R}.summary`)} hint={t(`${R}.summaryHint`)} error={err('new-trip-summary')}>
          <textarea id="new-trip-summary" maxLength={2000} rows={3} required value={v.summary} aria-describedby={describedBy('new-trip-summary', true, !!err('new-trip-summary'))} aria-invalid={err('new-trip-summary') ? true : undefined} onChange={(e) => set({ summary: e.target.value })} />
        </WField>
      ) : null}
      <Status message={failure} />
      <StepActions busy={busy} />
    </form>
  );
}
