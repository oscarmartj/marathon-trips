'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { IdempotencyKeys } from '@/lib/booking-request';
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
}
export interface MoveBlocker {
  bookingId: string;
  reference: string;
  reason: string;
}

const M = 'admin.catalogue.packages.moveDates';
const DATES = ['checkInDate', 'checkOutDate', 'balanceDueDate'] as const;

export const bookingCount = (n: number): string => (n === 1 ? t(`${M}.bookingOne`) : t(`${M}.bookings`, { n }));

/** What the form says when the API refused its dates. */
export const refusedText = (r: RefusedDates): string => t(`${M}.refused`, { bookings: bookingCount(r.bookings) });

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
 * a retry of the same move). The API decides everything, asks for a fresh authenticator code, and lists what is in the way.
 */
export function MoveDatesPanel({ packageId, version, from, refused, onMoved, onClose }: {
  packageId: string; version: number; from: PackageDates; refused: RefusedDates; onMoved(message: string): void; onClose(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const keys = useRef<IdempotencyKeys | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<MoveBlocker[]>([]);
  const stepUp = useStepUp();
  // The panel appears in answer to "Save": the person is taken to it, with the keyboard and a screen reader too.
  useEffect(() => {
    heading.current?.focus();
  }, [refused]);

  async function move(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const body = { version, ...refused.dates, reason: String(new FormData(e.currentTarget).get('reason') ?? '').trim() };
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
      setMessage(catalogueError(r));
    } catch {
      setMessage(t('admin.common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="move-dates-title">
      <h3 id="move-dates-title" ref={heading} tabIndex={-1}>{t(`${M}.title`, { bookings: bookingCount(refused.bookings) })}</h3>
      <p>{t(`${M}.why`)}</p>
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
      <form data-mutation="package-move-dates" className="form stack" onSubmit={(e) => void move(e)}>
        <div className="field">
          <label htmlFor="move-dates-reason">{t(`${M}.reason`)}<span aria-hidden="true"> *</span></label>
          <textarea id="move-dates-reason" name="reason" rows={2} maxLength={500} required aria-describedby="move-dates-reason-hint" />
          <p id="move-dates-reason-hint" className="field__hint">{t(`${M}.reasonHint`)}</p>
        </div>
        <div className="actions">
          <button className="btn" type="submit" disabled={busy}>{t(`${M}.submit`, { bookings: bookingCount(refused.bookings) })}</button>
          <button className="link-button" type="button" disabled={busy} onClick={onClose}>{t(`${M}.cancel`)}</button>
        </div>
      </form>
      {stepUp.prompt}
      <Status message={message} />
      <MoveBlockers blockers={blockers} />
    </section>
  );
}
