// The booking summary and the customer page of the panel (task 19.7, plan docs/plans/19.7.md, section 4): every amount is
// the API's, shown as sent; names only when the API gave them; payments hidden on a refusal.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BookingMoneySummary, BookingOverview, CancellationQuoteView } from '@mt/shared';
import { BookingSummaryCard, type MoneyState, type SummaryBooking } from '@/components/admin/crm/booking-summary';
import { CustomerBookingsTable, type CustomerBooking } from '@/components/admin/crm/customers';
import { EmailsTable } from '@/components/admin/crm/emails-table';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const en = (s: string) => ({ 'en-AU': s });

const b = (over: Partial<SummaryBooking> = {}): SummaryBooking => ({
  reference: 'MT-4YRAQQ', status: 'approved', currency: 'AUD', requestedAt: '2026-12-01T00:00:00.000Z', requestExpiresAt: null, unchanged: true,
  travellerCount: 2, roomCount: 1, customer: { id: 'c1', email: 'mia@example.test', givenName: 'Mia', familyName: 'Fernández' }, ...over,
});

const overview = (over: Partial<BookingOverview> = {}): BookingOverview => ({
  id: 'b1', reference: 'MT-4YRAQQ', status: 'approved', currency: 'AUD', departureDate: '2027-06-18', returnDate: '2027-06-22',
  trip: { raceName: en('Gold Coast Marathon'), editionYear: 2027, packageName: en('Race weekend'), extraNightsBefore: 0, extraNightsAfter: 1 },
  rooms: [{ hotelName: 'Seaside Hotel', roomName: en('Twin room'), roomType: 'twin', occupancy: 2, travellerSlots: [1, 2] }],
  travellers: [
    { slot: 1, kind: 'runner_with_entry', distance: 'Marathon', isLead: true, name: 'Mia Fernández', erased: false },
    { slot: 2, kind: 'supporter', distance: null, isLead: false, name: null, erased: false },
  ],
  extras: [{ name: en('City tour'), quantity: 2, travellers: 2 }],
  // Deliberately not adding up: the page must show these as sent, never recompute them.
  price: { snapshotVersion: 1, subtotals: { accommodation: '100000', participation: '32500', extras: '24000' }, surchargesMinor: '0', discountsMinor: '1234', totalMinor: '167000', depositMinor: '40000', balanceMinor: '127000', balanceDueDate: '2027-04-19' },
  nextAction: { kind: 'await_deposit', by: '2026-12-08T03:00:00.000Z' },
  personalData: true,
  emails: [],
  ...over,
});

const summary = (over: Partial<BookingMoneySummary> = {}): BookingMoneySummary => ({
  planned: true, paidMinor: '40000', outstandingMinor: '127000', overpaidMinor: '0', nextDue: { kind: 'balance', dueDate: '2027-04-19', amountMinor: '127000' }, lastDueDate: '2027-04-19', ...over,
});
const ready = (over: Partial<BookingMoneySummary> = {}): MoneyState => ({ kind: 'ready', summary: summary(over) });

const quote = (over: Partial<CancellationQuoteView> = {}): CancellationQuoteView => ({
  bookingId: 'b1', currency: 'AUD', basis: 'policy', effectiveDate: '2026-12-10', daysBeforeDeparture: 190, tier: null, policy: null,
  heldMinor: '40000', policyPenaltyMinor: '10000', penaltyMinor: '10000', waivedMinor: '0', refundableMinor: '30000', blockedReason: null, quoteDigest: 'a'.repeat(64), ...over,
} as CancellationQuoteView);

const card = (o: Partial<Parameters<typeof BookingSummaryCard>[0]> = {}) =>
  text(renderToStaticMarkup(<BookingSummaryCard b={b()} overview={overview()} money={ready()} quote={null} {...o} />));

describe('booking summary card', () => {
  it('answers who, what and how much: trip, room × occupancy, travellers by name and kind, extras, the snapshot breakdown, paid and balance', () => {
    const out = card();
    expect(out).toContain('Booking MT-4YRAQQ');
    expect(out).toContain('Gold Coast Marathon 2027, Race weekend');
    expect(out).toContain('Twin room at Seaside Hotel, 2 people');
    expect(out).toContain('Mia Fernández: runner with a race entry (Marathon), lead traveller');
    expect(out).toContain('Traveller 2 (name not given yet): supporter');
    expect(out).toContain('City tour × 2');
    expect(out).toContain('Includes 0 extra night(s) before and 1 after the trip.');
    expect(out).toContain('$1,000.00');
    expect(out).toContain('$325.00');
    expect(out).toContain('$240.00');
    expect(out).toContain('-$12.34');
    // The total is the snapshot's, as sent (the subtotals above do not add up to it on purpose).
    expect(out).toContain('$1,670.00');
    expect(out).toContain('Paid $400.00 · Balance $1,270.00 due 19 Apr 2027');
    expect(out).toContain('Next step: Waiting for the customer to pay the deposit by');
    expect(out).toContain('Send a payment link');
  });

  it('without personal data: no names, a slot number and a line that says why', () => {
    const out = card({ overview: overview({ personalData: false, emails: null, travellers: overview().travellers.map((x) => ({ ...x, name: null })) }) });
    expect(out).not.toContain('Mia Fernández:');
    expect(out).toContain('Traveller 1: runner with a race entry (Marathon), lead traveller');
    expect(out).toContain('Names are hidden: you need permission to see customers.');
  });

  it('an erased traveller says so', () => {
    const out = card({ overview: overview({ travellers: [{ slot: 1, kind: 'supporter', distance: null, isLead: true, name: null, erased: true }] }) });
    expect(out).toContain('Traveller 1 (details erased): supporter, lead traveller');
  });

  it('payments: hidden on a refusal, a note before approval, paid in full, the next item when it is due before the last, overpaid', () => {
    expect(card({ money: { kind: 'hidden' } })).toContain('Payments are hidden: you need permission to see payments.');
    expect(card({ money: ready({ planned: false, paidMinor: '0', outstandingMinor: '0', nextDue: null, lastDueDate: null }) })).toContain('Paid $0.00. The payment plan is made when the request is approved.');
    expect(card({ money: ready({ paidMinor: '167000', outstandingMinor: '0', nextDue: null, lastDueDate: null }) })).toContain('Paid $1,670.00 · Nothing left to pay');
    const two = card({ money: ready({ paidMinor: '0', outstandingMinor: '167000', nextDue: { kind: 'deposit', dueDate: '2026-12-08', amountMinor: '40000' } }) });
    expect(two).toContain('Paid $0.00 · Balance $1,670.00 due 19 Apr 2027');
    expect(two).toContain('Next: the deposit, $400.00, due 8 Dec 2026.');
    expect(card({ money: ready({ paidMinor: '170000', outstandingMinor: '0', overpaidMinor: '3000', nextDue: null, lastDueDate: null }) })).toContain('$30.00 was paid over what is owed.');
  });

  it('"If cancelled today" comes from the quote, for a booking that can be cancelled; a blocked quote says so', () => {
    expect(card({ quote: quote() })).toContain('If cancelled today: keep $100.00, refund $300.00.');
    expect(card({ quote: quote({ blockedReason: 'cancellation_blocked_by_pending_payment' }) })).toContain('Cancelling is not possible right now.');
    expect(card({ quote: quote(), b: b({ status: 'cancelled' }) })).not.toContain('If cancelled today');
  });

  it('after a change the deposit line is left to the payment plan (task 6.3, review m4)', () => {
    expect(card()).toContain('$400.00, with the balance due by 19 Apr 2027');
    expect(card({ b: b({ unchanged: false }) })).not.toContain('with the balance due by');
  });

  it('never adds up money: the file has no arithmetic on amounts', () => {
    const src = readFileSync(join(__dirname, '../components/admin/crm/booking-summary.tsx'), 'utf8');
    expect(src).not.toMatch(/BigInt|parseInt|parseFloat|Number\(/);
    expect(src).not.toMatch(/Minor\s*[-+*/]/);
  });
});

describe('customer page', () => {
  const bookings: CustomerBooking[] = [
    { id: 'b1', reference: 'MT-4YRAQQ', status: 'confirmed', departureDate: '2027-06-18', currency: 'AUD', totalMinor: '167000', requestedAt: '2026-12-01T00:00:00.000Z', package: { name: en('Race weekend'), edition: { year: 2027, race: { name: en('Gold Coast Marathon') } } } },
    { id: 'b2', reference: 'MT-ZZZZZZ', status: 'requested', departureDate: '2027-07-01', currency: 'AUD', totalMinor: '50000', requestedAt: '2026-12-02T00:00:00.000Z', package: { name: en('Race day') } },
  ];
  it('bookings with trip, status in words and the balance from the API', () => {
    const out = text(renderToStaticMarkup(<CustomerBookingsTable bookings={bookings} balances={{ kind: 'ready', byBooking: new Map([['b1', summary()], ['b2', summary({ planned: false })]]) }} />));
    expect(out).toContain('Gold Coast Marathon 2027, Race weekend');
    expect(out).toContain('Confirmed');
    expect(out).toContain('$1,270.00, due 19 Apr 2027');
    expect(out).toContain('No payment plan yet');
    expect(out).toContain('Still to pay');
  });
  it('without payments: no balance column, and a line that says why', () => {
    const out = text(renderToStaticMarkup(<CustomerBookingsTable bookings={bookings} balances={{ kind: 'hidden' }} />));
    expect(out).not.toContain('Still to pay');
    expect(out).toContain('Balances are hidden: you need permission to see payments.');
  });
  it('emails show subject and status in plain words', () => {
    const out = text(renderToStaticMarkup(<EmailsTable id="e" title="Emails" rows={[
      { id: '1', subject: 'Your request is approved', templateKey: 'booking.approved', status: 'sent', sentAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: '2', subject: '', templateKey: 'booking.requested', status: 'queued', sentAt: null, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: '3', subject: 'Bounced', templateKey: 'x', status: 'failed', sentAt: null, createdAt: '2026-12-01T00:00:00.000Z' },
    ]} />));
    expect(out).toContain('Your request is approved');
    expect(out).toContain('Sent');
    expect(out).toContain('No subject yet');
    expect(out).toContain('Waiting to send');
    expect(out).toContain('Not delivered');
    expect(out).not.toContain('booking.approved');
  });
});
