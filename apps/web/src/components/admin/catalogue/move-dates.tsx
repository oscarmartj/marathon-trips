'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { IdempotencyKeys } from '@/lib/booking-request';
import { formatMoney } from '@/lib/builder';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { useStepUp } from '../step-up';
import { catalogueError, formatDay, label } from './kit';

export interface PackageDates {
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
}
/** The dates the API refused because of the bookings sold with the old ones, and how many bookings those are. */
export interface RefusedDates {
  bookings: number;
  dates: PackageDates;
  /** The package already has these dates and only its bookings are behind. */
  align?: boolean;
}
export interface MoveBlocker {
  bookingId: string;
  reference: string;
  reason: string;
}

export interface WorseOff {
  bookingId: string;
  reference: string;
  /** Every reason that applies (PACKAGE_MOVE_WORSE). */
  why: string[];
  currency: string;
  penaltyBeforeMinor: string;
  penaltyAfterMinor: string;
  departureBefore: string;
  departureAfter: string;
  returnBefore: string;
  returnAfter: string;
  nightsBefore: number;
  nightsAfter: number;
  dueSooner: Array<{ amountMinor: string; before: string; after: string }>;
}
/** The bookings the API wants a yes for, by name; the digest stands for exactly these. */
export interface ToConfirm {
  worseOff: WorseOff[];
  paidInFull: Array<{ bookingId: string; reference: string }>;
  digest: string;
}

const M = 'admin.catalogue.packages.moveDates';
const DATES = ['checkInDate', 'checkOutDate', 'balanceDueDate'] as const;

export const bookingCount = (n: number): string => (n === 1 ? t(`${M}.bookingOne`) : t(`${M}.bookings`, { n }));

/** What the form says when the API refused its dates. */
export const refusedText = (r: RefusedDates): string => t(`${M}.refused`, { bookings: bookingCount(r.bookings) });

export const outOfStepText = (n: number): string => t(`${M}.outOfStep`, { bookings: bookingCount(n) });
export const alignText = (n: number): string => t(`${M}.alignSubmit`, { bookings: bookingCount(n) });

/** The race day changed and bookings kept their dates: how many, and what to do; null when nobody has booked. */
export function raceDayWarning(r: ApiResult): string | null {
  const w = (r.body as { dateWarning?: { bookings: number } }).dateWarning;
  return r.status === 200 && w ? t(`${M}.raceDay`, { bookings: bookingCount(w.bookings) }) : null;
}

/** Task 22.1: the refusal of a change of dates, read from the API's answer; null for any other answer. */
export function refusedDates(r: ApiResult, dates: PackageDates): RefusedDates | null {
  const body = r.body as { code?: string; bookings?: unknown };
  return r.status === 409 && body.code === 'package_has_live_bookings' && typeof body.bookings === 'number' ? { bookings: body.bookings, dates } : null;
}

/** The bookings in the way of a move, from the API's answer. */
export function blockersOf(r: ApiResult): MoveBlocker[] {
  const body = r.body as { code?: string; blockers?: MoveBlocker[] };
  return r.status === 409 && body.code === 'package_move_blocked' ? (body.blockers ?? []) : [];
}

/** What has to be confirmed, from the API's answer; null when there is nobody to name. */
export function toConfirm(r: ApiResult): ToConfirm | null {
  const body = r.body as { code?: string; worseOff?: WorseOff[]; paidInFull?: ToConfirm['paidInFull']; confirmationDigest?: string };
  if (r.status !== 409 || body.code !== 'package_move_needs_confirmation' || !body.confirmationDigest) return null;
  const lists = { worseOff: body.worseOff ?? [], paidInFull: body.paidInFull ?? [] };
  return lists.worseOff.length + lists.paidInFull.length > 0 ? { ...lists, digest: body.confirmationDigest } : null;
}

/** What the panel says about an answer: a list that changed since it was shown has its own words. */
export const moveErrorText = (r: ApiResult): string =>
  (r.body as { code?: string; stale?: boolean }).code === 'package_move_needs_confirmation' ? t(`${M}.confirm.${(r.body as { stale?: boolean }).stale ? 'stale' : 'asked'}`) : catalogueError(r);

/** What each reason means for one booking, in words. Amounts and dates are the API's. */
export function worseReasons(w: WorseOff): string[] {
  const nights = { before: w.nightsBefore, after: w.nightsAfter, from: formatDay(w.departureBefore), to: formatDay(w.returnBefore), newFrom: formatDay(w.departureAfter), newTo: formatDay(w.returnAfter) };
  return w.why.flatMap((why) => {
    switch (why) {
      case 'penalty_higher_today': return [t(`${M}.confirm.today`, { before: formatMoney(w.penaltyBeforeMinor, w.currency), after: formatMoney(w.penaltyAfterMinor, w.currency) })];
      case 'penalty_rises_sooner': return [t(`${M}.confirm.sooner`, { from: formatDay(w.departureBefore), to: formatDay(w.departureAfter) })];
      case 'fewer_nights': return [t(`${M}.confirm.fewerNights`, nights)];
      case 'other_nights': return [t(`${M}.confirm.otherNights`, nights)];
      case 'payment_due_sooner': return w.dueSooner.map((d) => t(`${M}.confirm.dueSooner`, { amount: formatMoney(d.amountMinor, w.currency), before: formatDay(d.before), after: formatDay(d.after) }));
      default: return [];
    }
  });
}

/** The customers worse off and the bookings that may have a voucher, each list with its own box to tick. Amounts and dates are the API's. */
export function ConfirmLists({ ask }: { ask: ToConfirm }) {
  return (
    <>
      {ask.worseOff.length > 0 ? (
        <fieldset className="stack">
          <legend>{t(`${M}.confirm.worseTitle`)}</legend>
          <ul>
            {ask.worseOff.map((w) => (
              <li key={w.bookingId}>
                <Link href={`/admin/bookings/${w.bookingId}`}>{w.reference}</Link>
                <ul>{worseReasons(w).map((r) => <li key={r}>{r}</li>)}</ul>
              </li>
            ))}
          </ul>
          <div className="field field--check"><label htmlFor="move-dates-worse"><input id="move-dates-worse" type="checkbox" required /> {t(`${M}.confirm.worseYes`)}</label></div>
        </fieldset>
      ) : null}
      {ask.paidInFull.length > 0 ? (
        <fieldset className="stack">
          <legend>{t(`${M}.confirm.paidTitle`)}</legend>
          <ul>
            {ask.paidInFull.map((b) => <li key={b.bookingId}><Link href={`/admin/bookings/${b.bookingId}`}>{b.reference}</Link></li>)}
          </ul>
          <div className="field field--check"><label htmlFor="move-dates-paid"><input id="move-dates-paid" type="checkbox" required /> {t(`${M}.confirm.paidYes`)}</label></div>
        </fieldset>
      ) : null}
    </>
  );
}

/** The bookings that stop the move, each with why, linked to its page. */
export function MoveBlockers({ blockers }: { blockers: readonly MoveBlocker[] }) {
  if (blockers.length === 0) return null;
  return (
    <ul aria-label={t(`${M}.blockersLabel`)}>
      {blockers.map((b) => (
        <li key={`${b.bookingId}-${b.reason}`}>
          <Link href={`/admin/bookings/${b.bookingId}`}>{b.reference}</Link>: {label(`${M}.blockers.${b.reason}`, b.reason)}
        </li>
      ))}
    </ul>
  );
}

/**
 * Task 22.1: what staff can do when the dates of a package cannot change on their own: move the package and its bookings
 * together. It shows the old and new dates and what will happen, asks for a reason, and sends one move (the same key for
 * a retry of the same move). The API decides everything, asks for a fresh authenticator code, and lists what is in the way
 * and who has to be confirmed by name: the yes goes back with the digest of that very list.
 */
export function MoveDatesPanel({ packageId, version, from, refused, onMoved, onClose }: {
  packageId: string; version: number; from: PackageDates; refused: RefusedDates; onMoved(message: string): void; onClose(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const keys = useRef<IdempotencyKeys | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<MoveBlocker[]>([]);
  const [ask, setAsk] = useState<ToConfirm | null>(null);
  const stepUp = useStepUp();
  // The panel appears in answer to "Save": the person is taken to it, with the keyboard and a screen reader too.
  useEffect(() => {
    heading.current?.focus();
  }, [refused]);

  async function move(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const body = { version, ...refused.dates, reason: String(new FormData(e.currentTarget).get('reason') ?? '').trim(), ...(ask ? { confirmationDigest: ask.digest } : {}) };
    keys.current ??= new IdempotencyKeys();
    const key = keys.current.keyFor(body);
    setBusy(true);
    setMessage(null);
    setBlockers([]);
    try {
      const r = await stepUp.run(() => api(`/admin/bookings/packages/${packageId}/move-dates`, { method: 'POST', body, headers: { 'Idempotency-Key': key } }));
      if (r.status === 200 || r.status === 201) {
        onMoved(t(`${M}.done`, { bookings: bookingCount((r.body as { movedBookings?: number }).movedBookings ?? 0) }));
        return;
      }
      setBlockers(blockersOf(r));
      setAsk(toConfirm(r));
      setMessage(moveErrorText(r));
    } catch {
      setMessage(t('admin.common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="move-dates-title">
      <h3 id="move-dates-title" ref={heading} tabIndex={-1}>{t(`${M}.${refused.align ? 'alignTitle' : 'title'}`, { bookings: bookingCount(refused.bookings) })}</h3>
      <p>{t(`${M}.${refused.align ? 'alignWhy' : 'why'}`)}</p>
      <dl>
        {DATES.map((k) => (
          <div key={k}>
            <dt>{t(`admin.catalogue.packages.fields.${k}`)}</dt>
            <dd>{from[k] === refused.dates[k] ? t(`${M}.same`, { date: formatDay(from[k]) }) : t(`${M}.change`, { from: formatDay(from[k]), to: formatDay(refused.dates[k]) })}</dd>
          </div>
        ))}
      </dl>
      <p>{t(`${M}.whatTitle`)}</p>
      <ul>
        {(['price', 'cancellation', 'customers', 'race'] as const).map((k) => <li key={k}>{t(`${M}.what.${k}`)}</li>)}
      </ul>
      <form method="post" data-mutation="package-move-dates" className="form stack" onSubmit={(e) => void move(e)}>
        <div className="field">
          <label htmlFor="move-dates-reason">{t(`${M}.reason`)}<span aria-hidden="true"> *</span></label>
          <textarea id="move-dates-reason" name="reason" rows={2} maxLength={500} required aria-describedby="move-dates-reason-hint" />
          <p id="move-dates-reason-hint" className="field__hint">{t(`${M}.reasonHint`)}</p>
        </div>
        {/* A new list starts with its boxes empty. */}
        {ask ? <ConfirmLists key={ask.digest} ask={ask} /> : null}
        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t(`${M}.${refused.align ? 'alignSubmit' : 'submit'}`, { bookings: bookingCount(refused.bookings) })}</button>
          <button className="link-button" type="button" disabled={busy} onClick={onClose}>{t(`${M}.${refused.align ? 'alignCancel' : 'cancel'}`)}</button>
        </div>
      </form>
      {stepUp.prompt}
      <Status message={message} />
      <MoveBlockers blockers={blockers} />
    </section>
  );
}
