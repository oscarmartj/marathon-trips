import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountBookingItem, PaymentPlanView } from '@mt/shared';
import { AccountBookings } from '@/components/account/account-bookings';
import { BookingOverview, type AccountBookingDetail } from '@/components/account/booking-overview';
import { CheckoutForm } from '@/components/checkout/checkout-form';
import { setRequestLocale } from '@/lib/locale-server';

// Task 10.5: the customer area in Spanish. The amounts are the API's strings written for the language; the pages are the same
// components as in English, so the same functions are there. (src/lib/i18n-parity.test.ts checks every message exists.)
beforeEach(() => setRequestLocale('es-ES'));
afterEach(() => setRequestLocale('en-AU'));

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/[\s\u00a0\u202f]+/g, ' ');
const name = (s: string) => ({ 'en-AU': s });

const item = (over: Partial<AccountBookingItem> = {}): AccountBookingItem => ({
  reference: 'MT-4YRAQQ', status: 'approved', requestedAt: '2026-11-01T00:00:00.000Z', departureDate: '2027-06-18', returnDate: '2027-06-21', currency: 'AUD', totalMinor: '132500',
  package: { name: name('Race weekend'), slug: 'weekend', editionYear: 2027, race: { name: name('Fremantle Run'), slug: 'fremantle' } }, ...over,
});
const plan = (over: Partial<PaymentPlanView> = {}): PaymentPlanView => ({
  reference: 'MT-4YRAQQ', currency: 'AUD', payable: true,
  items: [{ kind: 'deposit', sequence: 1, amountMinor: '100000', dueDate: '2027-01-10', paidMinor: '0' }, { kind: 'balance', sequence: 2, amountMinor: '32500', dueDate: '2027-04-18', paidMinor: '0' }],
  collectedMinor: '0', outstandingMinor: '132500', overpaidMinor: '0', depositDueBy: null, nextPayable: { sequence: 1, amountMinor: '100000' }, methods: ['card'], liveAttempt: null, manualIntent: null, ...over,
});
const detail = (over: Partial<AccountBookingDetail> = {}, status = 'approved'): AccountBookingDetail => ({
  booking: {
    reference: 'MT-4YRAQQ', status, departureDate: '2027-06-18', returnDate: '2027-06-21', currency: 'AUD', totalMinor: '132500', depositMinor: '100000',
    package: { name: name('Race weekend'), editionYear: 2027, race: { name: name('Fremantle Run') } },
    price: { subtotals: { accommodation: '90000', participation: '42500', extras: '0' } },
  },
  plan: plan(), payments: [], documents: [], ...over,
});

describe('the customer area in es-ES', () => {
  it('lists bookings in Spanish, with amounts written the Spanish way and links that keep the language', () => {
    const html = renderToStaticMarkup(<AccountBookings items={[item()]} />);
    expect(html).toContain('href="/es-ES/account/bookings/MT-4YRAQQ"');
    expect(text(html)).toContain('1325,00 AUD');
    expect(text(renderToStaticMarkup(<AccountBookings items={[]} />))).toContain('Todavía no tienes reservas.');
  });

  it('shows a booking with the API amounts, Spanish labels and Spanish dates', () => {
    const t = text(renderToStaticMarkup(<BookingOverview view={detail({ plan: plan({ outstandingMinor: '98765' }) })} />));
    expect(t).toContain('Pendiente de pago: 987,65 AUD');
    expect(t).toContain('Pagar 1000,00 AUD ahora');
    expect(t).toContain('Plan de pagos');
    expect(t).toContain('10 de enero de 2027');
    expect(t).not.toMatch(/Still to pay|Payment plan|Pay \$/);
  });

  it('pays in Spanish: the checkout says what the API says is payable and nothing in English', () => {
    const html = renderToStaticMarkup(
      <CheckoutForm
        plan={plan()}
        initialTerms={{ version: '3', digest: 'a'.repeat(64), title: 'Condiciones', body: 'Texto', acceptedAt: null } as never}
      />,
    );
    const t = text(html);
    expect(t).toContain('Tu plan de pagos');
    expect(t).toContain('Método de pago');
    expect(t).toContain('Tarjeta de crédito o débito');
    expect(t).toContain('Pagar ahora');
    expect(t).not.toMatch(/Your payment plan|Payment method|Pay now/);
  });
});

describe('customer pages take their language from the address', () => {
  it('renders the sign-in page and its title in Spanish for /es-ES, and in English otherwise', async () => {
    const { default: SignIn } = await import('./[locale]/account/sign-in/page');
    const { generateMetadata } = await import('./[locale]/account/privacy/page');
    setRequestLocale('en-AU');
    const es = renderToStaticMarkup(await SignIn({ params: Promise.resolve({ locale: 'es-ES' }) }));
    expect(es).toContain('<h1>Iniciar sesión</h1>');
    expect(((await generateMetadata({ params: Promise.resolve({ locale: 'es-ES' }) })).title as string)).toBe('Privacidad y comunicaciones');
    expect(renderToStaticMarkup(await SignIn({ params: Promise.resolve({ locale: 'en-AU' }) }))).toContain('<h1>Sign in</h1>');
  });
});
