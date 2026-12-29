'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookingMoneySummary, BookingOverview, CancellationQuoteView } from '@mt/shared';
import { Status } from '../../auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { localisedText } from '@/lib/catalogue';
import { t } from '@/lib/i18n-admin';
import { formatDay } from '../catalogue/kit';
import { SectionCard } from '../kit';
import { CANCELLABLE } from './cancellation';
import { crmError, formatMoment, fullName, statusLabel } from './crm-kit';

/** The part of GET /admin/bookings/:id the summary shows beside the overview (as on the page before 19.7). */
export interface SummaryBooking {
  reference: string;
  status: string;
  currency: string;
  requestedAt: string;
  requestExpiresAt: string | null;
  approvedInstantly?: boolean;
  /** No change yet: the deposit line is the snapshot's (after a change the plan's deposit is in Payments). */
  unchanged: boolean;
  travellerCount: number;
  roomCount: number;
  customer: { id: string; email: string; givenName: string; familyName: string };
}

/** What the payment view gave: its summary, or that this session may not read payments (403). */
export type MoneyState = { kind: 'loading' } | { kind: 'hidden' } | { kind: 'error'; message: string } | { kind: 'ready'; summary: BookingMoneySummary };

const tryT = (key: string, params?: Record<string, string>): string | null => {
  try {
    return t(key, params);
  } catch {
    return null;
  }
};

/** Where the next action is done on this page, when it is done here. */
const NEXT_TARGET: Partial<Record<string, string>> = {
  review_request: '#booking-actions-title',
  await_deposit: '#booking-payment-links-title',
  collect_balance: '#booking-payment-links-title',
  check_refund: '#booking-more',
};

const PAYMENT_TARGETS = ['await_deposit', 'collect_balance'];

/**
 * The top of the booking page (task 19.7): who, what and how much is owed. Every amount is the API's (the snapshot, the
 * payment plan's summary, the cancellation quote), only formatted here; nothing is added up in the browser.
 */
export function BookingSummaryCard({ b, overview, overviewError, money, quote }: {
  b: SummaryBooking;
  overview: BookingOverview | null;
  overviewError?: string | null;
  money: MoneyState;
  quote: CancellationQuoteView | null;
}) {
  const cur = b.currency;
  const o = overview;
  const next = o ? nextLine(o) : null;
  // The payment links section is only on the page for a session that may read payments (review note 8).
  const kind = o?.nextAction.kind;
  const target = kind && (PAYMENT_TARGETS.includes(kind) ? money.kind === 'ready' : true) ? NEXT_TARGET[kind] : undefined;
  return (
    <SectionCard id="booking-summary" title={t('admin.crm.booking.summary', { reference: b.reference })}>
      {next ? (
        <p className="notice" data-testid="booking-next">
          <strong>{t('admin.crm.booking.next.heading')}</strong> {next}
          {target ? <> <a href={target}>{t(`admin.crm.booking.next.link.${o!.nextAction.kind}`)}</a></> : null}
        </p>
      ) : null}
      <dl>
        <dt>{t('admin.crm.columns.status')}</dt>
        <dd>{statusLabel('booking', b.status)}</dd>
        <dt>{t('admin.crm.columns.customer')}</dt>
        <dd><Link href={`/admin/customers/${b.customer.id}`}>{fullName(b.customer)}</Link> ({b.customer.email})</dd>
        {o ? (
          <>
            <dt>{t('admin.crm.booking.trip')}</dt>
            <dd>{t('admin.crm.booking.tripLine', { race: localisedText(o.trip.raceName), year: String(o.trip.editionYear), package: localisedText(o.trip.packageName) })}</dd>
            <dt>{t('admin.crm.booking.dates')}</dt>
            <dd>
              {t('admin.crm.booking.dateRange', { from: formatDay(o.departureDate), to: formatDay(o.returnDate) })}
              {o.trip.extraNightsBefore + o.trip.extraNightsAfter > 0 ? <> {t('admin.crm.booking.extraNights', { before: String(o.trip.extraNightsBefore), after: String(o.trip.extraNightsAfter) })}</> : null}
            </dd>
            <dt>{t('admin.crm.booking.rooms')}</dt>
            <dd>
              <ul className="plain-list">
                {o.rooms.map((r, i) => (
                  <li key={i}>{roomLine(r)}</li>
                ))}
              </ul>
            </dd>
            <dt>{t('admin.crm.booking.travellers')}</dt>
            <dd>
              <p>{t('admin.crm.booking.travellerCount', { count: String(b.travellerCount), rooms: String(b.roomCount) })}</p>
              <ul className="plain-list" data-testid="booking-travellers">
                {o.travellers.map((x) => (
                  <li key={x.slot}>{travellerLine(x, o.personalData)}</li>
                ))}
              </ul>
              {o.personalData ? null : <p className="field__hint">{t('admin.crm.booking.namesHidden')}</p>}
            </dd>
            <dt>{t('admin.crm.booking.extras')}</dt>
            <dd>
              {o.extras.length === 0 ? t('admin.crm.booking.noExtras') : (
                <ul className="plain-list">
                  {o.extras.map((e, i) => (
                    <li key={i}>{t('admin.crm.booking.extraLine', { name: e.name ? localisedText(e.name) : t('admin.crm.booking.extraUnknown'), quantity: String(e.quantity) })}</li>
                  ))}
                </ul>
              )}
            </dd>
          </>
        ) : null}
        <dt>{t('admin.crm.columns.requested')}</dt>
        <dd>{formatMoment(b.requestedAt)}</dd>
        {b.approvedInstantly ? (
          <>
            <dt>{t('admin.crm.booking.approval')}</dt>
            <dd>{t('admin.crm.booking.approvedInstantly')}</dd>
          </>
        ) : null}
        {b.requestExpiresAt && b.status === 'requested' ? (
          <>
            <dt>{t('admin.crm.booking.heldUntil')}</dt>
            <dd>{formatMoment(b.requestExpiresAt)}</dd>
          </>
        ) : null}
      </dl>
      {o ? (
        <div className="stack" data-testid="booking-price">
          <h3>{t('admin.crm.booking.priceHeading')}</h3>
          <dl>
            {(['accommodation', 'participation', 'extras'] as const).map((k) => (o.price.subtotals[k] !== '0' ? (
              <div key={k}><dt>{t(`admin.crm.booking.subtotal.${k}`)}</dt><dd>{formatMoney(o.price.subtotals[k], cur)}</dd></div>
            ) : null))}
            {o.price.surchargesMinor !== '0' ? <div><dt>{t('admin.crm.booking.subtotal.surcharges')}</dt><dd>{formatMoney(o.price.surchargesMinor, cur)}</dd></div> : null}
            {o.price.discountsMinor !== '0' ? <div><dt>{t('admin.crm.booking.subtotal.discounts')}</dt><dd>{formatMoney(o.price.discountsMinor, cur, '-')}</dd></div> : null}
            <div><dt>{t('admin.crm.columns.total')}</dt><dd><strong>{formatMoney(o.price.totalMinor, cur)}</strong></dd></div>
            {b.unchanged ? (
              <div><dt>{t('admin.crm.booking.deposit')}</dt><dd>{t('admin.crm.booking.depositLine', { amount: formatMoney(o.price.depositMinor, cur), date: formatDay(o.price.balanceDueDate) })}</dd></div>
            ) : null}
          </dl>
          <p className="field__hint">{t('admin.crm.booking.priceNote', { version: String(o.price.snapshotVersion) })}</p>
        </div>
      ) : <Status message={overviewError ?? null} />}
      <div className="stack" data-testid="booking-money">
        <h3>{t('admin.crm.booking.moneyHeading')}</h3>
        <MoneyLines money={money} currency={cur} status={b.status} />
        {/* What cancelling would keep and give back says what was collected: only for a session that may read payments. */}
        {quote && money.kind === 'ready' && CANCELLABLE.includes(b.status) ? (
          <p data-testid="booking-if-cancelled">
            {quote.blockedReason
              ? t('admin.crm.booking.ifCancelledBlocked')
              : quote.editionCalledOff ? t('admin.crm.booking.ifCancelledCalledOff')
              : t('admin.crm.booking.ifCancelled', { kept: formatMoney(quote.penaltyMinor, quote.currency), refund: formatMoney(quote.refundableMinor, quote.currency) })}
          </p>
        ) : null}
      </div>
    </SectionCard>
  );
}

/** Why a booking has no payment plan, by its status (review note 2): only a request still waits for one. */
const NO_PLAN: Record<string, string> = { requested: 'requested', declined: 'declined', expired: 'expired', cancelled: 'cancelled', refunded: 'cancelled' };

function MoneyLines({ money, currency, status }: { money: MoneyState; currency: string; status: string }) {
  if (money.kind === 'loading') return <p role="status">{t('admin.common.loading')}</p>;
  if (money.kind === 'hidden') return <p>{t('admin.crm.booking.moneyHidden')}</p>;
  if (money.kind === 'error') return <Status message={money.message} />;
  const s = money.summary;
  function m(minor: string): string {
    return formatMoney(minor, currency);
  }
  if (!s.planned) return <p data-testid="booking-paid">{t(`admin.crm.booking.noPlan.${NO_PLAN[status] ?? 'other'}`, { paid: m(s.paidMinor) })}</p>;
  return (
    <>
      <p data-testid="booking-paid">
        <strong>
          {s.outstandingMinor === '0' || !s.lastDueDate
            ? t('admin.crm.booking.paidInFull', { paid: m(s.paidMinor) })
            : t('admin.crm.booking.paidLine', { paid: m(s.paidMinor), balance: m(s.outstandingMinor), date: formatDay(s.lastDueDate) })}
        </strong>
      </p>
      {s.nextDue && s.nextDue.dueDate !== s.lastDueDate ? (
        <p>{t('admin.crm.booking.nextDue', { item: tryT(`admin.crm.booking.dueItem.${s.nextDue.kind}`) ?? s.nextDue.kind, amount: m(s.nextDue.amountMinor), date: formatDay(s.nextDue.dueDate) })}</p>
      ) : null}
      {s.overpaidMinor !== '0' ? <p>{t('admin.crm.booking.overpaid', { amount: m(s.overpaidMinor) })}</p> : null}
    </>
  );
}

function roomLine(r: BookingOverview['rooms'][number]): string {
  const room = r.roomName ? localisedText(r.roomName) : t('admin.crm.booking.roomUnknown');
  const people = t(r.occupancy === 1 ? 'admin.crm.booking.onePerson' : 'admin.crm.booking.people', { count: String(r.occupancy) });
  return r.hotelName ? t('admin.crm.booking.roomLine', { room, hotel: r.hotelName, people }) : t('admin.crm.booking.roomLineNoHotel', { room, people });
}

function travellerLine(x: BookingOverview['travellers'][number], personalData: boolean): string {
  const who = x.name ?? (x.erased
    ? t('admin.crm.booking.travellerErased', { slot: String(x.slot) })
    : personalData ? t('admin.crm.booking.travellerNoName', { slot: String(x.slot) }) : t('admin.crm.booking.travellerSlot', { slot: String(x.slot) }));
  const kind = tryT(`admin.crm.booking.kind.${x.kind}`) ?? x.kind.replace(/_/g, ' ');
  const parts = [x.distance ? t('admin.crm.booking.kindWithDistance', { kind, distance: x.distance }) : kind];
  if (x.isLead) parts.push(t('admin.crm.booking.lead'));
  return t('admin.crm.booking.travellerLine', { who, what: parts.join(', ') });
}

function nextLine(o: BookingOverview): string {
  const k = o.nextAction.kind;
  const by = o.nextAction.by;
  if (!by) return t(`admin.crm.booking.next.${k}`);
  const when = by.length === 10 ? formatDay(by) : formatMoment(by);
  return tryT(`admin.crm.booking.next.${k}By`, { when }) ?? t(`admin.crm.booking.next.${k}`);
}

export interface ReadState<T> { status: number; body: T | null; error: string | null }

/** Reads one admin path; `status` tells a refusal (403) from another failure. Reloads when `tick` changes. */
export function useRead<T>(path: string | null, tick: number) {
  return useReadable<T>(path, tick).state;
}

const readStateOf = <T,>(r: { status: number; body: unknown }): ReadState<T> =>
  r.status === 200 ? { status: 200, body: r.body as T, error: null } : { status: r.status, body: null, error: crmError(r as { status: number; body: { code?: string } }) };

/**
 * useRead with `reload`: reads this one path again and resolves once its new answer is in the state (task 19.fix-5, review:
 * the Cancel section shows the new quote, never the old one, after "the quote changed").
 */
export function useReadable<T>(path: string | null, tick: number) {
  const [state, setState] = useState<ReadState<T> | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    const mine = ++sequence.current;
    if (path === null) {
      setState(null);
      return;
    }
    void api<T>(path).then((r) => {
      if (mine === sequence.current) setState(readStateOf<T>(r));
    });
  }, [path, tick]);
  const reload = useCallback(async () => {
    if (path === null) return;
    const mine = ++sequence.current;
    const r = await api<T>(path);
    if (mine === sequence.current) setState(readStateOf<T>(r));
  }, [path]);
  return { state, reload };
}

/** Shows the overview and the cancellation quote (read once by the page) and loads the payment summary. */
export function BookingSummary({ id, b, tick, overview, quote }: { id: string; b: SummaryBooking; tick: number; overview: ReadState<BookingOverview> | null; quote: CancellationQuoteView | null }) {
  const payments = useRead<{ summary: BookingMoneySummary }>(`/admin/payments/bookings/${id}`, tick);
  const money: MoneyState = !payments ? { kind: 'loading' }
    : payments.status === 403 ? { kind: 'hidden' }
      : payments.body?.summary ? { kind: 'ready', summary: payments.body.summary }
        : { kind: 'error', message: payments.error ?? '' };
  return <BookingSummaryCard b={b} overview={overview?.body ?? null} overviewError={overview?.error ?? null} money={money} quote={quote} />;
}
