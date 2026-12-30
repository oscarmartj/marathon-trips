import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accountsOf, adminReceiptHref, canOpenBookings, differenceLabel, differenceRecord, entityLabel, moneyOrDash, processedMessage, receiptKindLabel, runStatusLabel, sideText, unreadText } from './reconciliation-panel';
import { receiptHref } from './account';

describe('reconciliation, customer money and receipts panels (task 4.6)', () => {
  it('labels every status and difference code, and formats the sides as the API sent them', () => {
    expect(runStatusLabel('mismatch')).toBe('differences found');
    expect(runStatusLabel('weird')).toBe('weird');
    expect(differenceLabel('unknown_gateway_refund')).toBe('Refund at the gateway the app does not know');
    expect(differenceLabel('made_up')).toBe('made_up');
    expect(sideText({ status: 'succeeded', amountMinor: '123456', currency: 'AUD' })).toBe('succeeded, $1,234.56');
    expect(sideText({ amountMinor: '-500', currency: 'AUD' })).toBe('-$5.00');
    expect(sideText(undefined)).toBeNull();
    expect(moneyOrDash(null, 'AUD')).toBe('not shown');
    expect(entityLabel('SettlementLine')).toBe('Payout line');
    expect(receiptKindLabel('void')).toBe('Receipt voided');
    expect(differenceLabel('settlement_line_duplicate')).toBe('Payout line for something already paid out');
    expect(accountsOf([{ id: 'r1', providerAccountId: 'a', accountName: 'Sim', forDate: '2026-11-20', attempt: 2, trigger: 'manual', status: 'matched', errorCode: null, checkedObjects: 1, differenceCount: 0 },
      { id: 'r2', providerAccountId: 'a', accountName: 'Sim', forDate: '2026-11-20', attempt: 1, trigger: 'scheduled', status: 'matched', errorCode: null, checkedObjects: 1, differenceCount: 0 }])).toEqual([{ id: 'a', name: 'Sim' }]);
  });

  it('download links only for document numbers', () => {
    expect(adminReceiptHref('MT-T-7')).toBe('/api/admin/payments/receipts/MT-T-7');
    expect(adminReceiptHref('MT-X-7')).toBeNull();
    expect(receiptHref('MT-4YRAQQ', 'MT-R-1')).toBe('/api/account/bookings/MT-4YRAQQ/receipts/MT-R-1');
    expect(receiptHref('MT-4YRAQQ', 'MT-T-0')).toBeNull();
    expect(receiptHref('bad', 'MT-T-1')).toBeNull();
  });

  it('no_tax_invoice_or_gst_in_web_copy while GST registration cannot be switched on (review R12 g)', () => {
    const messages = ['en-AU.json', 'en-AU.admin.json'].map((f) => readFileSync(new URL(`../../messages/${f}`, import.meta.url), 'utf8')).join('\n');
    expect(/tax invoice/i.test(messages)).toBe(false);
    expect(/\bGST\b/.test(messages)).toBe(false);
  });

  it('names the record a difference is about: the booking reference with a link, the gateway reference, never a bare id (task 19.8)', () => {
    const id = '0198d0a0-0000-7000-8000-000000000001';
    const ours = { code: 'payment_amount_differs', entityType: 'Payment', entityId: id };
    expect(differenceRecord(ours, { [id]: { bookingId: 'b-1', bookingReference: 'MT-ABC123' } })).toEqual({ kind: 'booking', reference: 'MT-ABC123', href: '/admin/bookings/b-1' });
    expect(differenceRecord({ code: 'unknown_gateway_payment', entityType: 'GatewayObject', entityId: 'pi_3Abc' }, {})).toEqual({ kind: 'gateway', reference: 'pi_3Abc' });
    expect(differenceRecord(ours, {})).toBeNull();
  });

  it('shows the booking reference as plain text when the session cannot open bookings, and the gateway reference of a payout or payout line (task 19.fix-7)', () => {
    const id = '0198d0a0-0000-7000-8000-000000000001';
    const ours = { code: 'payment_amount_differs', entityType: 'Payment', entityId: id };
    const records = { [id]: { bookingId: 'b-1', bookingReference: 'MT-ABC123' } };
    expect(differenceRecord(ours, records, false)).toEqual({ kind: 'booking', reference: 'MT-ABC123', href: null });
    expect(differenceRecord(ours, records, true)).toMatchObject({ href: '/admin/bookings/b-1' });
    const line = { code: 'settlement_line_unmatched', entityType: 'SettlementLine', entityId: '0198d0a0-0000-7000-8000-000000000002' };
    expect(differenceRecord(line, { [line.entityId]: { gatewayReference: 'l_adj' } })).toEqual({ kind: 'gateway', reference: 'l_adj' });
    expect(canOpenBookings({ isOwner: false, permissions: ['payments.reconciliation.read'] })).toBe(false);
    expect(canOpenBookings({ isOwner: false, permissions: ['bookings.booking.read'] })).toBe(true);
    expect(canOpenBookings({ isOwner: true, permissions: [] })).toBe(true);
    expect(canOpenBookings(null)).toBe(false);
  });

  it('says how an event processed again ended, and names an item that could not be read (task 22.2)', () => {
    expect(processedMessage(200, { status: 'processed', errorCode: null })).toMatchObject({ tone: 'info', text: 'The event was processed.' });
    expect(processedMessage(200, { status: 'ignored', errorCode: 'unknown_payment' })).toMatchObject({ tone: 'info', text: expect.stringContaining('unknown_payment') });
    expect(processedMessage(200, { status: 'failed', errorCode: 'provider_unavailable' })).toMatchObject({ tone: 'error', text: expect.stringContaining('provider_unavailable') });
    expect(processedMessage(403, { code: 'step_up_required' }).text).toContain('authenticator code');
    expect(processedMessage(403, { code: 'forbidden' }).text).toContain('permission');
    expect(processedMessage(404, null)).toMatchObject({ tone: 'error', text: expect.stringContaining('404') });
    expect(unreadText({ kind: 'dispute', ref: 'dp_1', code: 'provider_busy' })).toBe('Dispute, gateway reference dp_1 (provider_busy)');
  });
});
