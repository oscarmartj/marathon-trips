import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from './builder';
import { countryName, editionDateText, formatDate, formatDistance } from './catalogue-format';
import { formatInstant } from './checkout';
import { t } from './i18n';
import { setRequestLocale } from './locale-server';
import { formatStands } from '@/components/booking/quote-view';

// Task 10.5: dates, amounts and numbers follow the language of the page. The amounts themselves always come from the API
// (as a string of minor units); only how they are written changes, and nothing is ever computed here.
afterEach(() => {
  setRequestLocale('en-AU');
  vi.unstubAllGlobals();
});

const spaces = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('the same value written for each language', () => {
  it('writes a calendar date in the language of the page', () => {
    setRequestLocale('en-AU');
    expect(formatDate('2027-04-12')).toBe('12 April 2027');
    setRequestLocale('es-ES');
    expect(formatDate('2027-04-12')).toBe('12 de abril de 2027');
  });

  it('writes an instant in Brisbane time, in the language of the page', () => {
    setRequestLocale('en-AU');
    expect(spaces(formatInstant('2027-04-12T02:30:00Z'))).toMatch(/^12 April 2027 at 12:30 pm$/);
    setRequestLocale('es-ES');
    expect(spaces(formatInstant('2027-04-12T02:30:00Z'))).toBe('12 de abril de 2027 a las 12:30');
    expect(spaces(formatStands('2027-04-12T02:30:00Z'))).toMatch(/12 de abril de 2027/);
  });

  it('writes an amount from the API with the language\'s own separators, never computing it', () => {
    setRequestLocale('en-AU');
    expect(formatMoney('123450', 'AUD')).toBe('$1,234.50');
    expect(formatMoney('123450', 'AUD', '-')).toBe('-$1,234.50');
    setRequestLocale('es-ES');
    expect(spaces(formatMoney('123450', 'AUD'))).toBe('1234,50 AUD');
    expect(spaces(formatMoney('123450000', 'AUD'))).toBe('1.234.500,00 AUD');
    expect(spaces(formatMoney('123450', 'AUD', '-'))).toBe('-1234,50 AUD');
    // The number of decimal places belongs to the currency, not the language.
    expect(spaces(formatMoney('150000', 'JPY'))).toMatch(/^150\.000 JPY$|^150000 JPY$/);
    expect(formatMoney('12.5', 'AUD')).toBe('');
  });

  it('writes a distance and a date range from the message catalogue and the language\'s numbers', () => {
    setRequestLocale('en-AU');
    expect(formatDistance('other', 21100, {})).toBe('21.1 km');
    expect(editionDateText({ startDate: '2027-04-12', endDate: '2027-04-14', dateConfirmed: true })).toBe('12 April 2027 to 14 April 2027');
    setRequestLocale('es-ES');
    expect(spaces(formatDistance('other', 21100, {}))).toBe('21,1 km');
    expect(editionDateText({ startDate: '2027-04-12', endDate: '2027-04-14', dateConfirmed: true })).toBe('12 de abril de 2027 al 14 de abril de 2027');
    expect(editionDateText({ startDate: '2027-04-12', endDate: '2027-04-12', dateConfirmed: true })).toBe('12 de abril de 2027');
  });

  it('names a country in the language of the page', () => {
    setRequestLocale('en-AU');
    expect(countryName('NZ')).toBe('New Zealand');
    setRequestLocale('es-ES');
    expect(countryName('NZ')).toBe('Nueva Zelanda');
    expect(countryName('not a code')).toBe('not a code');
  });
});

describe('a client component reads the page language from <html lang>', () => {
  it('is what makes client components render in Spanish on /es-ES (same strings the server rendered)', async () => {
    vi.resetModules();
    vi.stubGlobal('document', { documentElement: { lang: 'es-ES' } });
    const fresh = await import('./i18n');
    expect(fresh.currentLocale()).toBe('es-ES');
    expect(fresh.t('checkout.pay')).toBe('Pagar ahora');
    vi.stubGlobal('document', { documentElement: { lang: 'en-AU' } });
    expect(fresh.t('checkout.pay')).toBe('Pay now');
    vi.stubGlobal('document', { documentElement: { lang: 'xx-XX' } });
    expect(fresh.currentLocale()).toBe('en-AU');
    vi.stubGlobal('document', { documentElement: { lang: '' } });
    expect(fresh.currentLocale()).toBe('en-AU');
    expect(t('checkout.pay')).toBe('Pay now');
  });
});
