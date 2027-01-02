// Task 22.2: what staff see of the payment states that used to get stuck, rendered with what the API answers: every word
// comes from the messages, and each state offers its way out and no other.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { daysFromToday } from '../../../../api/test/support/trip';

const YESTERDAY = daysFromToday(-1);

const answers: Record<string, unknown> = {};
vi.mock('./catalogue/kit', async (original) => ({ ...(await original<object>()), useLoad: (url: string) => ({ data: answers[url] ?? null, reload: async () => undefined }) }));

const { RefundsPanel } = await import('./crm/refunds');
const { FailedEventsPanel, ReconciliationPanel } = await import('./reconciliation-panel');

const { processedMessage } = await import('@/lib/reconciliation-panel');

const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const refunds = (over: object) => {
  answers['/admin/payments/bookings/b-1/refunds'] = { refundable: [], refunds: [], disputes: [], mismatches: [], depositReversed: false, ...over };
  return words(renderToStaticMarkup(<RefundsPanel bookingId="b-1" />));
};
const mismatch = (over: object) => ({ paymentId: 'p-1', state: 'held', version: 0, expectedMinor: '50000', expectedCurrency: 'AUD', reportedMinor: '50100', reportedCurrency: 'AUD', heldMinor: '50100', returnedRef: null, movements: [], action: 'accept_or_refund', ...over });

beforeEach(() => { for (const k of Object.keys(answers)) delete answers[k]; });

describe('money for another amount or currency (task 22.2)', () => {
  it('shows both amounts, and offers to accept it only when the API says so', () => {
    const held = refunds({ mismatches: [mismatch({})] });
    expect(held).toMatch(/Asked for .*500.*, the gateway says .*501.*: collected and on hold/);
    expect(held).toContain('Accept this money');
    expect(held).not.toContain('Record that it went back');
    const other = refunds({ mismatches: [mismatch({ reportedMinor: '50000', reportedCurrency: 'NZD', heldMinor: '50000', action: 'record_return' })] });
    expect(other).toContain('Record that it went back');
    expect(other).not.toContain('Accept this money');
    for (const [state, text] of [['no_money', 'no money was collected'], ['accepted', 'accepted as part of'], ['returned', 'given back to the customer'], ['charged_back', "taken by the customer's bank"]] as const) {
      const done = refunds({ mismatches: [mismatch({ state, heldMinor: '0', action: null })] });
      expect(done).toContain(text);
      expect(done).not.toMatch(/Accept this money|Record that it went back/);
    }
    expect(refunds({})).not.toContain('Money for another amount');
  });

  it('a booking that can no longer take the money: only a refund is offered', () => {
    const only = refunds({ mismatches: [mismatch({ action: 'refund' })] });
    expect(only).toContain('This booking can no longer take this money, so it can only be given back');
    expect(only).not.toMatch(/Accept this money|Record that it went back/);
  });

  it('each part that went back or was taken is listed with its reference, and what is left', () => {
    const at = `${YESTERDAY}T00:00:00.000Z`;
    const parts = refunds({ mismatches: [mismatch({ reportedMinor: '50000', reportedCurrency: 'NZD', heldMinor: '20000', action: 'record_return', movements: [
      { kind: 'refund', providerRef: 're_1', amountMinor: '10000', at }, { kind: 'refund_reversed', providerRef: 're_1', amountMinor: '10000', at }, { kind: 'chargeback', providerRef: 'dp_1', amountMinor: '30000', at }, { kind: 'chargeback_reversed', providerRef: 'dp_1', amountMinor: '30000', at },
    ] })] });
    expect(parts).toMatch(/100\.00 given back .*re_1.*100\.00 came back to us.*re_1.*300\.00 taken by the customer's bank.*dp_1.*300\.00 returned to us by the bank.*dp_1/);
    expect(parts).toMatch(/200\.00 on hold/);
    expect(parts).toContain('in one refund or several');
  });

  it('money that went back and was taken by the bank too is said to be owed, in its currency (task 25.1)', () => {
    const row = { reportedMinor: '50000', reportedCurrency: 'NZD', state: 'charged_back', heldMinor: '0', action: null };
    expect(refunds({ mismatches: [mismatch({ ...row, owedMinor: '20000' })] })).toMatch(/NZD.?200\.00 more has left than came in/);
    expect(refunds({ mismatches: [mismatch({ ...row, owedMinor: '0' })] })).not.toContain('than came in');
  });

  it('a refund waiting for its gateway reference can be marked as refunded; one that has it cannot', () => {
    const row = { id: 'r-1', paymentId: 'p-1', origin: 'app', manualRefund: false, amountMinor: '50000', currency: 'AUD', status: 'requested', providerRefundRef: null, failureCode: null, destinationHint: null, hasDestination: false, version: 0, createdAt: `${YESTERDAY}T00:00:00Z` };
    expect(refunds({ refunds: [row] })).toContain('Mark as refunded');
    expect(refunds({ refunds: [{ ...row, status: 'pending', providerRefundRef: 're_1' }] })).not.toContain('Mark as refunded');
  });
});

describe('a second charge while money is on hold (task 22.2)', () => {
  it('says that it was charged as asked, and why it waits', () => {
    const second = refunds({ mismatches: [mismatch({ extra: true, reportedMinor: '50000', heldMinor: '50000' })] });
    expect(second).toContain('collected as we asked, while other money of this booking was on hold');
    expect(second).not.toContain('Asked for');
    expect(second).toContain('Accept this money');
  });
});

describe('payment checks (task 22.2)', () => {
  it('lists the gateway events that failed, each with "Process again" and its booking', () => {
    answers['/admin/payments/webhook-events/failed'] = { events: [{ id: 'e-1', type: 'payment.updated', attempts: 6, errorCode: 'provider_unavailable', receivedAt: `${YESTERDAY}T00:00:00Z`, lastTriedAt: `${YESTERDAY}T01:00:00Z`, accountName: 'Card gateway', bookingId: 'b-1', bookingReference: 'MT-ABC123' }] };
    const html = renderToStaticMarkup(<FailedEventsPanel canOpenBookings />);
    expect(words(html)).toMatch(/Card gateway: payment\.updated, received .* tried 6 times.*provider_unavailable.*MT-ABC123.*Process again/);
    expect(html).toContain('href="/admin/bookings/b-1"');
    expect(renderToStaticMarkup(<FailedEventsPanel />)).not.toContain('href=');
    answers['/admin/payments/webhook-events/failed'] = { events: [] };
    expect(words(renderToStaticMarkup(<FailedEventsPanel />))).toContain('Every gateway event has been processed.');
  });

  it('an event the gateway does not know can be dismissed, and only that one', () => {
    const event = { id: 'e-1', type: 'refund.updated', attempts: 6, errorCode: 'refund_not_confirmed_by_gateway', dismissible: true, receivedAt: `${YESTERDAY}T00:00:00Z`, lastTriedAt: `${YESTERDAY}T01:00:00Z`, accountName: 'Card gateway', bookingId: null, bookingReference: null };
    answers['/admin/payments/webhook-events/failed'] = { events: [event] };
    expect(words(renderToStaticMarkup(<FailedEventsPanel />))).toMatch(/Process again.*Dismiss/);
    answers['/admin/payments/webhook-events/failed'] = { events: [{ ...event, errorCode: 'provider_unavailable', dismissible: false }] };
    expect(words(renderToStaticMarkup(<FailedEventsPanel />))).not.toContain('Dismiss');
    expect(processedMessage(200, { status: 'ignored', errorCode: 'dismissed_by_staff' })).toEqual({ text: 'The event was dismissed. Nothing else changed.', tone: 'info' });
  });

  it('a run says how many items it could not read', () => {
    answers['/admin/payments/reconciliation/runs'] = { runs: [{ id: 'n-1', providerAccountId: 'a-1', accountName: 'Card gateway', forDate: YESTERDAY, attempt: 1, trigger: 'scheduled', status: 'partial', errorCode: 'gateway_errors', checkedObjects: 3, differenceCount: 0, unreadCount: 2 }] };
    expect(words(renderToStaticMarkup(<ReconciliationPanel />))).toContain('2 gateway items could not be read');
  });
});
