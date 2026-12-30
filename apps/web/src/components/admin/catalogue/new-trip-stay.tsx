'use client';

import { useState } from 'react';
import { PARTICIPATION_TYPES } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU, slugify, withEnAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { defaultPackageName, nightsOf, sameName, stayDefaults, stayProblems, todayIn } from '@/lib/new-trip-panel';
import { Status } from '../../auth/field';
import { catalogueError } from './kit';
import { ErrorSummary, StepActions, WField, describedBy, type Problem, type StepProps } from './new-trip';

const S = 'admin.newTrip.stay';
/** Who can book a new package unless the owner changes it (B-flows table c): runners with an entry and supporters. */
export const DEFAULT_TYPES: readonly string[] = ['runner_with_entry', 'supporter'];
/** Travellers per booking on a new package (B-flows table c: 1 to 4). */
const MAX_TRAVELLERS = 4;

interface PackageRow {
  id: string;
  slug: string;
  name: unknown;
  saleStatus: string;
}

/**
 * Step 2: the package. Its dates start around race day (2 nights before, 1 after), the balance 60 days before check-in,
 * its name from the number of nights, and runners with an entry and supporters can book. All of it stays editable. A
 * package of the same name in this edition is shown and only used when the person chooses it.
 */
export function StayStep({ trip, setIds, next, back }: StepProps) {
  const pkg = trip.pkg;
  const raceDate = trip.race?.editions.find((e) => e.id === trip.ids.editionId)?.startDate ?? null;
  const defaults = raceDate ? stayDefaults(raceDate, todayIn(new Date())) : null;
  const [v, setV] = useState(() => (pkg
    ? { name: enAU(pkg.name), checkInDate: pkg.checkInDate, checkOutDate: pkg.checkOutDate, balanceDueDate: pkg.balanceDueDate, types: pkg.participationOptions.filter((o) => o.enabled).map((o) => o.type) }
    : { name: defaults ? defaultPackageName(defaults.nights) : '', checkInDate: defaults?.checkInDate ?? '', checkOutDate: defaults?.checkOutDate ?? '', balanceDueDate: defaults?.balanceDueDate ?? '', types: [...DEFAULT_TYPES] }));
  // The name follows the nights until the person types one.
  const [nameTyped, setNameTyped] = useState(pkg !== null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [match, setMatch] = useState<PackageRow | null>(null);
  const [busy, setBusy] = useState(false);
  // The package this step made: until it has been read, "Save and continue" waits (it never makes a second one).
  const [createdId, setCreatedId] = useState<string | null>(null);
  const waiting = createdId !== null && pkg === null;

  const setDates = (patch: Partial<typeof v>) => setV((prev) => {
    const out = { ...prev, ...patch };
    const nights = nightsOf(out.checkInDate, out.checkOutDate);
    if (!nameTyped && nights !== null && nights > 0) out.name = defaultPackageName(nights);
    return out;
  });
  const toggle = (type: string, on: boolean) => setV((prev) => ({ ...prev, types: on ? [...prev.types, type] : prev.types.filter((x) => x !== type) }));
  function err(id: string) { return problems.find(function about(p) { return p.field === id; })?.text ?? null; }

  async function saveParticipation(forPackage: string, current: readonly string[]): Promise<boolean> {
    const wanted = PARTICIPATION_TYPES.filter((p) => v.types.includes(p));
    if ([...current].sort().join(',') === [...wanted].sort().join(',')) return true;
    const r = await api(`/admin/catalogue/packages/${forPackage}/participation`, { method: 'PUT', body: { types: wanted } });
    if (r.status >= 200 && r.status < 300) return true;
    setFailure(t(`${S}.failParticipation`, { error: catalogueError(r) }));
    return false;
  }

  async function submit(useExisting?: PackageRow) {
    setFailure(null);
    if (useExisting) {
      // The person chose the trip that exists: it is used as it is (nothing typed here is written over it).
      setMatch(null);
      setIds({ packageId: useExisting.id });
      next();
      return;
    }
    if (busy || waiting) return;
    const found = stayProblems(v);
    // The web address is made from the name: a name with no letters or digits it can use gives none.
    if (!pkg && v.name.trim() !== '' && slugify(v.name.trim()) === '') found.unshift({ field: 'name', key: 'packageNameAddress' });
    const ids: Record<string, string> = { name: 'new-trip-package-name', checkInDate: 'new-trip-check-in', checkOutDate: 'new-trip-check-out', balanceDueDate: 'new-trip-balance', types: `new-trip-type-${PARTICIPATION_TYPES[0]}` };
    setProblems(found.map((p) => ({ field: ids[p.field] ?? 'new-trip-package-name', text: t(`admin.newTrip.errors.${p.key}`) })));
    if (found.length > 0) return;
    const editionId = trip.ids.editionId;
    if (!editionId) return;
    setBusy(true);
    let moveOn = false;
    try {
      const name = v.name.trim();
      if (!pkg) {
        const edition = await api<{ packages: PackageRow[] }>(`/admin/catalogue/editions/${editionId}`);
        if (edition.status !== 200) {
          setFailure(catalogueError(edition));
          return;
        }
        const same = edition.body.packages.find((p) => sameName(enAU(p.name), name));
        if (same) {
          setMatch(same);
          return;
        }
        const created = await api<{ id: string }>(`/admin/catalogue/editions/${editionId}/packages`, {
          method: 'POST',
          body: { slug: slugify(name), name: withEnAU(undefined, name), checkInDate: v.checkInDate, checkOutDate: v.checkOutDate, balanceDueDate: v.balanceDueDate, maxTravellers: MAX_TRAVELLERS },
        });
        if (created.status !== 201) {
          setFailure(catalogueError(created));
          return;
        }
        const packageId = (created.body as { id: string }).id;
        // Saved: the address names the package now, so a failure below loses nothing; this step stays on screen.
        setCreatedId(packageId);
        setIds({ packageId });
        if (!(await saveParticipation(packageId, []))) return;
      } else {
        const changed = enAU(pkg.name) !== name || pkg.checkInDate !== v.checkInDate || pkg.checkOutDate !== v.checkOutDate || pkg.balanceDueDate !== v.balanceDueDate;
        if (changed) {
          const r = await api(`/admin/catalogue/packages/${pkg.id}`, {
            method: 'PATCH',
            body: { name: withEnAU(pkg.name, name), checkInDate: v.checkInDate, checkOutDate: v.checkOutDate, balanceDueDate: v.balanceDueDate, version: pkg.version },
          });
          if (!(r.status >= 200 && r.status < 300)) {
            setFailure(catalogueError(r));
            return;
          }
        }
        if (!(await saveParticipation(pkg.id, pkg.participationOptions.filter((o) => o.enabled).map((o) => o.type)))) return;
      }
      moveOn = true;
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      // Whatever happened, read again what is saved: a retry changes only what is still different (never a second package).
      await trip.reload();
      setBusy(false);
      if (moveOn) next();
    }
  }

  const date = (id: string, key: 'checkInDate' | 'checkOutDate' | 'balanceDueDate', label: string, hint?: string) => (
    <WField id={id} label={label} hint={hint} error={err(id)}>
      <input id={id} type="date" min="2000-01-01" max="2200-12-31" required value={v[key]} aria-describedby={describedBy(id, !!hint, !!err(id))} aria-invalid={err(id) ? true : undefined} onChange={(e) => setDates({ [key]: e.target.value })} />
    </WField>
  );

  return (
    <form method="post" className="form stack form--wide" noValidate aria-labelledby="new-trip-step-title" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <ErrorSummary problems={problems} />
      <WField id="new-trip-package-name" label={t(`${S}.name`)} hint={t(`${S}.nameHint`)} error={err('new-trip-package-name')}>
        <input id="new-trip-package-name" type="text" maxLength={150} required value={v.name} aria-describedby={describedBy('new-trip-package-name', true, !!err('new-trip-package-name'))} aria-invalid={err('new-trip-package-name') ? true : undefined} onChange={(e) => { setNameTyped(true); setMatch(null); setV((prev) => ({ ...prev, name: e.target.value })); }} />
      </WField>
      {match ? (
        <div className="notice stack" role="status" data-testid="new-trip-package-exists">
          <p>{t(`${S}.exists`, { name: enAU(match.name) || match.slug, status: t(`admin.catalogue.saleStatuses.${match.saleStatus}`) })}</p>
          <div className="actions"><button type="button" className="btn" onClick={() => void submit(match)}>{t(`${S}.useExisting`, { name: enAU(match.name) || match.slug })}</button></div>
          <p>{t(`${S}.orRename`)}</p>
        </div>
      ) : null}
      <div className="inline-row">
        {date('new-trip-check-in', 'checkInDate', t(`${S}.checkIn`))}
        {date('new-trip-check-out', 'checkOutDate', t(`${S}.checkOut`))}
      </div>
      {date('new-trip-balance', 'balanceDueDate', t(`${S}.balance`), defaults?.balanceMovedToToday && !pkg ? t(`${S}.balanceToday`) : t(`${S}.balanceHint`))}
      {raceDate && !pkg ? <p className="field__hint">{t(`${S}.around`, { date: raceDate })}</p> : null}
      <fieldset className="field">
        <legend>{t(`${S}.who`)}</legend>
        {PARTICIPATION_TYPES.map((p) => (
          <div className="field field--check" key={p}>
            <label htmlFor={`new-trip-type-${p}`}>
              <input id={`new-trip-type-${p}`} type="checkbox" checked={v.types.includes(p)} aria-describedby={`new-trip-type-${p}-hint`} onChange={(e) => toggle(p, e.target.checked)} /> {t(`admin.catalogue.participation.${p}`)}
            </label>
            <p id={`new-trip-type-${p}-hint`} className="field__hint">{t(`admin.catalogue.participationHelp.${p}`)}</p>
          </div>
        ))}
        {err(`new-trip-type-${PARTICIPATION_TYPES[0]}`) ? <p className="form-error">{err(`new-trip-type-${PARTICIPATION_TYPES[0]}`)}</p> : null}
      </fieldset>
      <p className="field__hint">{t(`${S}.rules`, { max: pkg?.maxTravellers ?? MAX_TRAVELLERS })}</p>
      <Status message={failure} />
      {waiting && trip.error && !busy ? <PackageReadFailed error={trip.error} onRetry={() => void trip.reload()} /> : null}
      <StepActions busy={busy || waiting} onBack={back} />
    </form>
  );
}

/** The package is saved but could not be read back: say so, and read it again (what is ticked stays as it is). */
export function PackageReadFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="stack" data-testid="new-trip-package-read-failed">
      <Status message={t(`${S}.readFailed`, { error })} />
      <div className="actions"><button type="button" className="btn btn--plain" onClick={onRetry}>{t('admin.newTrip.tryAgain')}</button></div>
    </div>
  );
}
