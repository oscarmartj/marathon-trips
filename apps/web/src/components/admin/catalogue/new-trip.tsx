'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PackageReadinessView } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { WIZARD_STEPS, firstOpenStep, newTripHref, reachable, stepNumber, type WizardStep } from '@/lib/new-trip-panel';
import { Status } from '../../auth/field';
import { catalogueError } from './kit';
import type { RaceView } from './race-detail';
import { RaceStep } from './new-trip-race';
import { StayStep } from './new-trip-stay';
import { RoomsStep } from './new-trip-rooms';
import { PackageSteps } from './new-trip-prices';

export interface TripIds {
  raceId: string | null;
  editionId: string | null;
  packageId: string | null;
}
type Deposit = { mode: 'per_person' | 'per_booking'; amountMinor: string } | { mode: 'percent'; bps: number } | null;
interface PoolRef {
  id: string;
  label: string;
}
/** The package as GET /admin/catalogue/packages/:id gives it, with what the assistant reads. */
export interface TripPackage {
  id: string;
  editionId: string;
  slug: string;
  name: unknown;
  saleStatus: string;
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
  deposit: Deposit;
  minTravellers: number;
  maxTravellers: number;
  maxExtraNightsBefore: number;
  maxExtraNightsAfter: number;
  autoConfirmOnDeposit: boolean;
  currency: string;
  version: number;
  edition: { id: string; year: number; raceId: string; race: { id: string; slug: string; isDemo: boolean; status: string } };
  participationOptions: Array<{ type: string; enabled: boolean }>;
  entryOptions: Array<{ id: string; raceDistance: { id: string; name: unknown }; entryPool: PoolRef }>;
  hotels: Array<{ id: string; hotel: { id: string; name: string; city: string }; rooms: Array<{ id: string; roomType: string; name: unknown; minOccupancy: number; maxOccupancy: number; roomPool: PoolRef }> }>;
  extras: Array<{ id: string; raceExtraId: string; name: unknown; kind: string; pricingUnit: string; availableTo: string; mandatory: boolean; maxPerBooking: number | null }>;
}

/** Everything the steps read, loaded again after each save. Only ordinary race, edition and package records. */
export interface Trip {
  ids: TripIds;
  race: RaceView | null;
  pkg: TripPackage | null;
  readiness: PackageReadinessView | null;
  error: string | null;
  loaded: boolean;
  reload(): Promise<void>;
}

/** Reads the race and package named in the address (a package names its edition and race; an edition names its race). */
async function resolveIds(start: { race?: string; edition?: string; package?: string }): Promise<{ ids: TripIds; error: string | null }> {
  if (start.package) {
    const r = await api<TripPackage>(`/admin/catalogue/packages/${start.package}`);
    if (r.status !== 200) return { ids: { raceId: null, editionId: null, packageId: null }, error: catalogueError(r) };
    return { ids: { raceId: r.body.edition.raceId, editionId: r.body.editionId, packageId: r.body.id }, error: null };
  }
  if (start.edition) {
    const r = await api<{ id: string; raceId: string }>(`/admin/catalogue/editions/${start.edition}`);
    if (r.status !== 200) return { ids: { raceId: null, editionId: null, packageId: null }, error: catalogueError(r) };
    return { ids: { raceId: r.body.raceId, editionId: r.body.id, packageId: null }, error: null };
  }
  return { ids: { raceId: start.race ?? null, editionId: null, packageId: null }, error: null };
}

function useTrip(ids: TripIds) {
  const [race, setRace] = useState<RaceView | null>(null);
  const [pkg, setPkg] = useState<TripPackage | null>(null);
  const [readiness, setReadiness] = useState<PackageReadinessView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const sequence = useRef(0);
  // A step may ask for a reload right after naming a new record: always read the records the address names now.
  const latest = useRef(ids);
  latest.current = ids;
  const reload = useCallback(async () => {
    const mine = ++sequence.current;
    const ids = latest.current;
    const [r, p, q] = await Promise.all([
      ids.raceId ? api<RaceView>(`/admin/catalogue/races/${ids.raceId}`) : Promise.resolve(null),
      ids.packageId ? api<TripPackage>(`/admin/catalogue/packages/${ids.packageId}`) : Promise.resolve(null),
      ids.packageId ? api<PackageReadinessView>(`/admin/catalogue/packages/${ids.packageId}/readiness`) : Promise.resolve(null),
    ]);
    if (mine !== sequence.current) return;
    const failed = [r, p, q].find((x) => x !== null && x.status !== 200);
    setError(failed ? catalogueError(failed) : null);
    setRace(r && r.status === 200 ? r.body : null);
    setPkg(p && p.status === 200 ? p.body : null);
    setReadiness(q && q.status === 200 ? q.body : null);
    setLoaded(true);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload, ids.raceId, ids.packageId]);
  return { ids, race, pkg, readiness, error, loaded, reload };
}

/** A field with an id the error summary can link to. */
export function WField({ id, label, hint, error, optional = false, children }: { id: string; label: string; hint?: string; error?: string | null; optional?: boolean; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {optional ? <span className="field__optional"> {t('admin.kit.optional')}</span> : null}
      </label>
      {children}
      {hint ? <p id={`${id}-hint`} className="field__hint">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="form-error">{error}</p> : null}
    </div>
  );
}
/** The aria-describedby of a `WField` control. */
export const describedBy = (id: string, hint: boolean, error: boolean): string | undefined => [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

export interface Problem {
  /** The id of the control it is about. */
  field: string;
  text: string;
}

/**
 * The problems of a step in one box at the top of the form (WCAG 3.3.1): it takes focus when it appears, and each line
 * links to its field.
 */
export function ErrorSummary({ problems }: { problems: readonly Problem[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = problems.map((p) => p.field + p.text).join('|');
  useEffect(() => {
    if (shown) ref.current?.focus();
  }, [shown]);
  if (problems.length === 0) return null;
  return (
    <div ref={ref} className="notice error-summary stack" role="alert" tabIndex={-1} aria-labelledby="new-trip-errors-title">
      <h3 id="new-trip-errors-title">{problems.length === 1 ? t('admin.newTrip.errors.titleOne') : t('admin.newTrip.errors.title', { count: problems.length })}</h3>
      <ul>
        {problems.map((p) => (
          <li key={p.field + p.text}><a href={`#${p.field}`}>{p.text}</a></li>
        ))}
      </ul>
    </div>
  );
}

/** What every step gets. */
export interface StepProps {
  trip: Trip;
  /** Remember a record made or chosen in this step (the address follows, so the trip can be resumed). */
  setIds: (patch: Partial<TripIds>) => void;
  /** Go on to the next step (after a successful save). */
  next: () => void;
  back: () => void;
  /** Task 19.fix-9: go to a step and put focus on one of its controls (by id) instead of its heading, when it is there. */
  goTo: (step: WizardStep, focusId?: string) => void;
}

/** The step's footer: "Back" and the button that saves and goes on. */
export function StepActions({ busy, onBack, label = t('admin.newTrip.continue') }: { busy: boolean; onBack?: () => void; label?: string }) {
  return (
    <div className="actions wizard__actions">
      <button className="btn" type="submit" disabled={busy} data-testid="new-trip-continue">{label}</button>
      {onBack ? <button className="btn btn--plain" type="button" onClick={onBack}>{t('admin.newTrip.back')}</button> : null}
    </div>
  );
}

/**
 * Task 19.9: "New trip", six steps on the existing endpoints (plan docs/plans/19.9.md). Each step saves through the API
 * as it goes, so leaving half-way loses nothing: the address names the race and package made so far, and the trip can
 * be resumed here or carried on in the race and package pages and the "What's left" list.
 */
export function NewTripWizard({ start }: { start: { race?: string; edition?: string; package?: string; step?: WizardStep | null } }) {
  const [ids, setIdsState] = useState<TripIds | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [step, setStep] = useState<WizardStep | null>(start.step ?? null);
  const [announce, setAnnounce] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const focusAfter = useRef<string | null>(null);
  const shownStep = useRef<WizardStep | null>(null);
  useEffect(() => {
    let live = true;
    void resolveIds(start).then((r) => {
      if (!live) return;
      setIdsState(r.ids);
      setStartError(r.error);
    });
    return () => {
      live = false;
    };
    // The address is read once; later changes are this page's own.
  }, []);
  const trip = useTrip(ids ?? { raceId: null, editionId: null, packageId: null });

  // With no step in the address, open the first one the records say is not done.
  useEffect(() => {
    if (step !== null || !ids || !trip.loaded) return;
    // Only from the records the address names (the first read, before the address was resolved, named none).
    if ((ids.raceId && trip.race?.id !== ids.raceId) || (ids.packageId && trip.pkg?.id !== ids.packageId)) return;
    const edition = ids.editionId;
    setStep(firstOpenStep({ race: trip.race, editionId: edition, pkg: trip.pkg, steps: trip.readiness?.steps ?? null }));
  }, [step, ids, trip.loaded, trip.race, trip.pkg, trip.readiness]);

  // The address follows the records and the step, so a reload or a bookmark resumes the same trip (no browser storage).
  useEffect(() => {
    if (!ids || !step) return;
    const href = newTripHref({ package: ids.packageId ?? undefined, edition: ids.editionId ?? undefined, race: ids.raceId ?? undefined }, step);
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.replaceState(null, '', href);
  }, [ids, step]);

  // A new step: say which, and move focus to its heading (not on the first render, which keeps the page's own focus).
  useEffect(() => {
    if (!step) return;
    setAnnounce(t('admin.newTrip.stepAnnounce', { number: stepNumber(step), name: t(`admin.newTrip.steps.${step}`) }));
    if (!moved.current) return;
    const target = focusAfter.current ? document.getElementById(focusAfter.current) : null;
    focusAfter.current = null;
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.focus();
    } else heading.current?.focus();
  }, [step]);

  if (startError) return <Status message={startError} />;
  if (!ids || !step || (!trip.loaded && (ids.raceId || ids.packageId))) return <p role="status">{t('admin.common.loading')}</p>;

  const go = (s: WizardStep, focusId?: string) => {
    moved.current = true;
    focusAfter.current = focusId ?? null;
    setStep(s);
  };
  const index = WIZARD_STEPS.indexOf(step);
  const setIds = (patch: Partial<TripIds>) => setIdsState((prev) => ({ ...(prev ?? { raceId: null, editionId: null, packageId: null }), ...patch }));
  const props: StepProps = {
    trip,
    setIds,
    next: () => go(WIZARD_STEPS[Math.min(index + 1, WIZARD_STEPS.length - 1)]!),
    back: () => go(WIZARD_STEPS[Math.max(index - 1, 0)]!),
    goTo: go,
  };
  function can(s: WizardStep) { return reachable(s, ids!); }
  // Until the records named by the address have been read again, the steps wait (their forms start from them).
  const raceFresh = !ids.raceId || trip.race?.id === ids.raceId;
  const fresh = raceFresh && (!ids.packageId || trip.pkg?.id === ids.packageId);
  // The stay step names the package it has just made while its other requests are still running: it stays on screen (with
  // what was ticked and any error) instead of waiting for the package to be read (review 19.9).
  const keepMounted = step === 'stay' && shownStep.current === 'stay' && raceFresh;
  if (fresh || !keepMounted) shownStep.current = fresh ? step : null;

  return (
    <div className="stack wizard">
      <nav aria-label={t('admin.newTrip.stepsLabel')}>
        <ol className="wizard__steps">
          {WIZARD_STEPS.map((s, i) => {
            const label = t('admin.newTrip.stepLabel', { number: i + 1, name: t(`admin.newTrip.steps.${s}`) });
            if (s === step) return <li key={s} className="wizard__step wizard__step--current" aria-current="step">{label}</li>;
            if (!can(s)) return <li key={s} className="wizard__step">{label}<span className="visually-hidden"> {t('admin.newTrip.notYet')}</span></li>;
            return (
              <li key={s} className="wizard__step">
                <a href={newTripHref({ package: ids.packageId ?? undefined, edition: ids.editionId ?? undefined, race: ids.raceId ?? undefined }, s)} onClick={(e) => { e.preventDefault(); go(s); }}>{label}</a>
              </li>
            );
          })}
        </ol>
      </nav>
      <p className="visually-hidden" role="status" aria-live="polite">{announce}</p>
      <section className="card stack" aria-labelledby="new-trip-step-title" data-testid="new-trip-step" data-step={step}>
        <h2 id="new-trip-step-title" ref={heading} tabIndex={-1}>{t('admin.newTrip.stepHeading', { number: index + 1, name: t(`admin.newTrip.steps.${step}`) })}</h2>
        <p>{t(`admin.newTrip.help.${step}`)}</p>
        {trip.error ? <Status message={trip.error} /> : null}
        {!can(step) ? (
          <p className="notice" role="note">{t('admin.newTrip.needsEarlier')} <a href="#" onClick={(e) => { e.preventDefault(); go(ids.raceId && ids.editionId ? 'stay' : 'race'); }}>{t('admin.newTrip.goEarlier')}</a></p>
        ) : !fresh && !keepMounted && !trip.error ? (
          <p role="status">{t('admin.common.loading')}</p>
        ) : step === 'race' ? (
          <RaceStep key={trip.race?.id ?? 'new'} {...props} />
        ) : step === 'stay' ? (
          <StayStep key={trip.race?.id ?? 'none'} {...props} />
        ) : step === 'rooms' ? (
          <RoomsStep key={trip.pkg?.id ?? 'none'} {...props} />
        ) : trip.pkg ? (
          <PackageSteps {...props} step={step} />
        ) : (
          <p role="status">{t('admin.common.loading')}</p>
        )}
      </section>
      {ids.packageId ? (
        <p className="field__hint">
          {t('admin.newTrip.elsewhere')} <Link href={`/admin/packages/${ids.packageId}`}>{trip.pkg ? enAU(trip.pkg.name) || trip.pkg.slug : t('admin.newTrip.packagePage')}</Link>
        </p>
      ) : ids.raceId ? (
        <p className="field__hint">
          {t('admin.newTrip.elsewhereRace')} <Link href={`/admin/races/${ids.raceId}`}>{trip.race ? enAU(trip.race.name) || trip.race.slug : t('admin.newTrip.racePage')}</Link>
        </p>
      ) : null}
    </div>
  );
}
