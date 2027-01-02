// Task 23.8: what the customer's booking page says of a cancellation whose refund was undone by the gateway. The amount is
// the cancellation's own record, so the page never says that it has reached them, in either language; and the panel has
// words for a booking whose refunds wait until staff check one.
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { BookingOverview, type AccountBookingDetail } from '@/components/account/booking-overview';
import { setRequestLocale } from '@/lib/locale-server';
import { t as admin } from '@/lib/i18n-admin';
import { trip } from '../../../api/test/support/trip';

afterEach(() => setRequestLocale('en-AU'));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

/** As the API answers once the refund was undone: closed again, with the cancellation as it was recorded. */
const view = (status: 'cancelled' | 'refunded'): AccountBookingDetail => ({
  booking: {
    reference: 'MT-4YRAQQ', status, currency: 'AUD', departureDate: trip.start, returnDate: trip.end, totalMinor: '132500', depositMinor: '100000', balanceDueDate: trip.balanceDue,
    package: { name: { 'en-AU': 'Race weekend' }, editionYear: trip.year, race: { name: { 'en-AU': 'Fremantle Run' } } }, price: { subtotals: { accommodation: '90000', participation: '42500', extras: '0' } },
  },
  plan: { reference: 'MT-4YRAQQ', currency: 'AUD', payable: false, notPayableReason: 'booking_not_payable', items: [], collectedMinor: '40000', outstandingMinor: '0', overpaidMinor: '40000', depositDueBy: null, nextPayable: null, methods: [], liveAttempt: null, manualIntent: null },
  payments: [], documents: [], cancellation: { record: { currency: 'AUD', penaltyMinor: '0', waivedMinor: '0', refundableMinor: '40000' }, customerCancellationsEnabled: true, editionCalledOff: false },
} as unknown as AccountBookingDetail);

describe('a cancelled booking whose refund was undone', () => {
  it('is closed, and shows the amount of the refund without saying that the customer has it', () => {
    const words = text(renderToStaticMarkup(<BookingOverview view={view('cancelled')} />));
    expect(words).toContain('This booking is closed.');
    expect(words).toMatch(/Refund amount \$400\.00/);
    expect(words).not.toMatch(/refunded|business days/i);
  });

  it('the same in Spanish', () => {
    setRequestLocale('es-ES');
    const words = text(renderToStaticMarkup(<BookingOverview view={view('cancelled')} />));
    expect(words).toContain('Importe del reembolso');
    expect(words).toContain('400,00');
    expect(words).not.toMatch(/se te reembolsa|reembolsad[oa]|días laborables/i);
  });

  it('only a booking that holds no money says that it is refunded', () => {
    expect(text(renderToStaticMarkup(<BookingOverview view={view('refunded')} />))).toContain('This booking is closed and refunded.');
  });

  it('the panel says why no refund can be asked for, in its list and when it is refused', () => {
    for (const key of ['admin.crm.refunds.blocked.undone_refund_to_check', 'admin.crm.refunds.errors.undone_refund_to_check']) {
      expect(admin(key)).toContain('now shows as sent at the gateway');
      expect(admin(key)).toContain('unless the gateway says that it did not go out');
      expect(admin(key)).not.toMatch(/close/i);
    }
  });
});
