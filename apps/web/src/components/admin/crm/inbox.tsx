'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { BOOKING_STATUSES } from '@mt/shared';
import { Status } from '../../auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { INBOX_MIN_SEARCH, inboxParams } from '@/lib/bookings-inbox';
import { t } from '@/lib/i18n-admin';
import { Section, useLoad } from '../catalogue/kit';
import { useStepUp } from '../step-up';
import { ConfirmButton } from '../kit';
import { RecordNotes, crmError, formatMoment, fullName, statusLabel } from './crm-kit';
import { PaymentLinksPanel } from './payment-links';
import { TransfersPanel } from './transfers';
import { RefundsPanel } from './refunds';
import { ReceiptsPanel } from './receipts';
import { AmendmentPanel, type AmendmentRow } from './amendments';
import type { ConfigurationView } from '@/lib/amendments';
import type { CancellationQuoteView, CancellationView } from '@mt/shared';
import { CANCELLABLE, CancellationPanel } from './cancellation';
import { BookingSummary, type SummaryBooking, useRead, useReadable } from './booking-summary';
import { EmailsTable } from './emails-table';
import type { BookingOverview } from '@mt/shared';

interface Row {
  id: string;
  reference: string;
  status: string;
  currency: string;
  totalMinor: string;
  requestedAt: string;
  requestExpiresAt: string | null;
  customer: { id: string; givenName: string; familyName: string; email: string };
}

/** The inbox of booking requests: a tab per state with its count, a search box, and the rows. */
export function BookingsInbox() {
  const [status, setStatus] = useState<string>('requested');
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const summary = useLoad<{ counts: Record<string, number> }>('/admin/bookings/summary');
  const params = inboxParams({ status, q, cursor: cursors[cursors.length - 1] });
  const searching = q.length >= INBOX_MIN_SEARCH;
  const list = useLoad<{ items: Row[]; nextCursor: string | null }>(`/admin/bookings?${params.toString()}`);
  const counts = summary.data?.counts ?? {};
  const pick = (s: string) => {
    setStatus(s);
    setQ('');
    setDraft('');
    setCursors([]);
  };
  const search = (e: FormEvent) => {
    e.preventDefault();
    setQ(draft.trim());
    setCursors([]);
  };
  const tabs = ['', ...BOOKING_STATUSES.filter((s) => (counts[s] ?? 0) > 0 || s === 'requested')];
  return (
    <div className="stack">
      <form method="post" className="form" role="search" onSubmit={search}>
        <div className="field">
          <label htmlFor="inbox-search">{t('admin.crm.inbox.searchLabel')}</label>
          <input id="inbox-search" type="search" value={draft} maxLength={100} onChange={(e) => setDraft(e.target.value)} aria-describedby="inbox-search-hint" />
          <p id="inbox-search-hint" className="field__hint">{t('admin.crm.inbox.searchHint')}</p>
        </div>
        <div className="actions">
          <button className="btn" type="submit">{t('admin.crm.inbox.search')}</button>
        </div>
      </form>
      <div role="group" aria-label={t('admin.crm.inbox.tabsLabel')} className="actions">
        {tabs.map((s) => (
          <button key={s || 'all'} type="button" className={(searching ? s === '' : status === s) ? 'btn' : 'link-button'} aria-pressed={searching ? s === '' : status === s} onClick={() => pick(s)}>
            {s ? t('admin.crm.inbox.tab', { status: statusLabel('booking', s), count: String(counts[s] ?? 0) }) : t('admin.crm.inbox.tabAll')}
          </button>
        ))}
      </div>
      {searching ? <p role="status">{t('admin.crm.inbox.searchingAll', { text: q })}</p> : null}
      <Status message={summary.error ?? list.error} />
      {list.data ? (
        list.data.items.length === 0 ? (
          <p role="status">{t('admin.crm.inbox.empty')}</p>
        ) : (
          <table className="table">
            <caption>{t('admin.crm.inbox.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.crm.columns.reference')}</th>
                <th scope="col">{t('admin.crm.columns.customer')}</th>
                <th scope="col">{t('admin.crm.columns.status')}</th>
                <th scope="col">{t('admin.crm.columns.total')}</th>
                <th scope="col">{t('admin.crm.columns.requested')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((b) => (
                <tr key={b.id}>
                  <th scope="row"><Link href={`/admin/bookings/${b.id}`}>{b.reference}</Link></th>
                  <td>{fullName(b.customer)}</td>
                  <td>{statusLabel('booking', b.status)}</td>
                  <td>{formatMoney(b.totalMinor, b.currency)}</td>
                  <td>{formatMoment(b.requestedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <p role="status">{t('admin.common.loading')}</p>
      )}
      <div className="actions">
        <button type="button" className="link-button" disabled={cursors.length === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>{t('admin.crm.inbox.previous')}</button>
        <button type="button" className="link-button" disabled={!list.data?.nextCursor} onClick={() => list.data?.nextCursor && setCursors((c) => [...c, list.data!.nextCursor!])}>{t('admin.crm.inbox.next')}</button>
      </div>
    </div>
  );
}

interface BookingView {
  id: string;
  reference: string;
  status: string;
  version: number;
  currency: string;
  totalMinor: string;
  depositMinor: string;
  departureDate: string;
  returnDate: string;
  balanceDueDate: string;
  requestedAt: string;
  requestExpiresAt: string | null;
  /** Task 10.4: approved by the system on a payment the gateway confirmed (instant booking). */
  approvedInstantly?: boolean;
  customer: { id: string; email: string; givenName: string; familyName: string; phone: string | null; countryOfResidence: string };
  travellers: Array<{ id: string; slot: number; participationType: string; isLead: boolean; removedInVersion: number | null }>;
  rooms: Array<{ id: string; occupancy: number }>;
  packageId: string;
  currentSnapshotVersion: number;
  snapshots: Array<{ version: number; configuration: ConfigurationView }>;
  amendments: AmendmentRow[];
  /** Task 6.4: the cancellation record, when there is one. */
  cancellation?: CancellationView | null;
}

/**
 * One booking (task 19.7): a summary that says who, what and how much is owed; the decision while it is a request; the
 * payment sections; emails and notes; and, under "More actions", cancelling, refunds and changes, the same components
 * with the same requests, permissions, confirmations and authenticator codes as before.
 */
export function BookingDetail({ id }: { id: string }) {
  const { data: b, error, reload } = useLoad<BookingView>(`/admin/bookings/${id}`);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [tick, setTick] = useState(0);
  const overview = useRead<BookingOverview>(`/admin/bookings/${id}/overview`, tick);
  // Read once, for the summary's line and the Cancel section (review note 1); reloaded with everything else.
  const quoteRead = useReadable<CancellationQuoteView>(b && CANCELLABLE.includes(b.status) ? `/admin/bookings/${id}/cancellation-quote` : null, tick);
  const quote = quoteRead.state;
  const stepUp = useStepUp();
  if (!b) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;

  /** After anything changes: the booking and the summary (overview, payments, quote) are read again. */
  const refresh = async () => {
    await reload();
    setTick((n) => n + 1);
  };

  async function act(event: 'approve' | 'decline') {
    if (!b) return;
    if (event !== 'approve' && !reason.trim()) {
      setMessage({ text: t('admin.crm.booking.reasonRequired'), tone: 'error' });
      return;
    }
    const r = await stepUp.run(() => api(`/admin/bookings/${id}/${event}`, { method: 'POST', body: { version: b.version, ...(reason.trim() ? { reason: reason.trim() } : {}) } }));
    if (r.status === 200) {
      setReason('');
      setMessage({ text: t(`admin.crm.booking.done.${event}`), tone: 'info' });
      await refresh();
    } else setMessage({ text: crmError(r), tone: 'error' });
  }

  const open = b.status === 'requested';
  const summary: SummaryBooking = {
    reference: b.reference, status: b.status, currency: b.currency, requestedAt: b.requestedAt, requestExpiresAt: b.requestExpiresAt,
    approvedInstantly: b.approvedInstantly, customer: b.customer,
    // After a change the deposit asked is the payment plan's, not the new snapshot's (task 6.3, review m4).
    unchanged: (b.amendments ?? []).length === 0,
    travellerCount: b.travellers.filter((x) => x.removedInVersion === null).length, roomCount: b.rooms.length,
  };
  return (
    <div className="stack">
      <BookingSummary id={id} b={summary} tick={tick} overview={overview} quote={quote?.body ?? null} />
      {open ? (
        <Section id="booking-actions" title={t('admin.crm.booking.actions')}>
          <div className="field">
            <label htmlFor="booking-reason">{t('admin.crm.booking.reason')}</label>
            <textarea id="booking-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby="booking-reason-hint" />
            <p id="booking-reason-hint" className="field__hint">{t('admin.crm.booking.reasonHint')}</p>
          </div>
          <div className="actions">
            {/* Approving emails the customer (what to pay and by when): asked first, naming who receives it. */}
            {open ? <ConfirmButton text={t('admin.crm.booking.approve')} className="btn" title={t('admin.crm.booking.approveTitle', { reference: b.reference })} body={t('admin.crm.booking.approveConfirm', { email: b.customer.email })} onConfirm={() => act('approve')} /> : null}
            {open ? <ConfirmButton text={t('admin.crm.booking.decline')} body={t('admin.crm.booking.declineConfirm')} className="link-button link-button--danger" onConfirm={async () => { await act('decline'); }} /> : null}
          </div>
          {stepUp.prompt}
        </Section>
      ) : null}
      <Status message={message?.text ?? null} tone={message?.tone ?? 'error'} />
      <PaymentLinksPanel bookingId={id} status={b.status} customerEmail={b.customer.email} />
      <TransfersPanel bookingId={id} onChanged={refresh} />
      <ReceiptsPanel bookingId={id} />
      {overview?.body?.emails ? <EmailsTable id="booking-emails" title={t('admin.crm.booking.emailsHeading')} rows={overview.body.emails} /> : null}
      <Section id="booking-notes" title={t('admin.crm.notes.title')}>
        <RecordNotes entityType="Booking" id={id} />
      </Section>
      {/* Less frequent actions, closed until asked for (audit B, friction 6; C-screens row 14). Open when the booking was cancelled. */}
      <details id="booking-more" className="card more-actions" open={b.cancellation ? true : undefined}>
        <summary className="more-actions__summary">{t('admin.crm.booking.moreActions')}</summary>
        <p className="field__hint">{t('admin.crm.booking.moreActionsHint')}</p>
        <div className="stack">
          {/* Task 6.4: cancelling, with the penalty and refund the API works out, or the cancellation record. */}
          <CancellationPanel bookingId={id} status={b.status} version={b.version} cancellation={b.cancellation ?? null} onChanged={refresh} shared={{ data: quote?.body ?? null, error: quote?.error ?? null, reload: quoteRead.reload }} />
          <RefundsPanel bookingId={id} onChanged={refresh} />
          {b.snapshots ? (
            <AmendmentPanel
              bookingId={id} packageId={b.packageId} status={b.status} version={b.currentSnapshotVersion} currency={b.currency} rows={b.amendments ?? []}
              configuration={b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.configuration} onChanged={refresh}
            />
          ) : null}
        </div>
      </details>
    </div>
  );
}
