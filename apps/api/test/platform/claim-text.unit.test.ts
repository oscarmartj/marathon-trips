import { describe, expect, it } from 'vitest';
import { boughtNames } from '../../src/platform/claims';
import { NO_CLAIMS, findClaimWord } from '../../src/platform/claims';

// Task 22.5: how claim words are matched. The words are refused outright; no sentence is interpreted.
describe('claim words', () => {
  it.each([
    ['official', 'official'], ['OFFICIALLY endorsed', 'official'], ['the official race website', 'official'], ['unofficial tour', 'official'],
    ['Operador oficial', 'oficial'], ['oficialmente', 'oficial'],
    ['accredited agent', 'accredited'], ['Accreditation', 'accredited'], ['agente acreditado', 'acreditado'], ['acreditación', 'acreditado'],
    ['guaranteed entry', 'guaranteed'], ['Entry guaranteed', 'guaranteed'], ['we guarantee your place', 'guaranteed'], ['guarantees', 'guaranteed'],
    ['entrada garantizada', 'garantizado'], ['dorsal garantizado', 'garantizado'], ['garantía de dorsal', 'garantizado'],
    ['Óffïcíal', 'official'], ['off-icial', 'official'], ['offi-\ncial', 'official'], ['o f f i c i a l', 'official'], ['G.U.A.R.A.N.T.E.E.D', 'guaranteed'],
    ['guaranteed    entry', 'guaranteed'], ['guaranteed-entry', 'guaranteed'], ['off\u200bic\u00adial', 'official'], ['offi&#99;ial', 'official'], ['offi&shy;cial', 'official'],
    ['оfficiаl', 'official'], ['0fficial', 'official'], ['ＯＦＦＩＣＩＡＬ', 'official'],
    ['off<b>ic</b>ial', 'official'], ['<p>Accredited</p>', 'accredited'], ['**off**icial', 'official'], ['[official](https://example.org)', 'official'], ['<a title="official">here</a>', 'official'],
  ])('finds the claim in %j', (text, word) => expect(findClaimWord(text, NO_CLAIMS)).toBe(word));

  it.each([
    'Race weekend in Brisbane', 'Visit our office', 'La oficina abre a las nueve', 'Pay with a Visa-credit card', 'A great off-road course', 'Credit is applied to the balance',
  ])('leaves %j alone', (text) => expect(findClaimWord(text, NO_CLAIMS)).toBeNull());

  // Review round 1: words staff would really type.
  it.each([
    ['assured entry', 'assured'], ['Your place is secured', 'secured'], ['confirmed entry', 'confirmed'], ['Entrada asegurada', 'asegurado'], ['dorsal confirmado', 'confirmado'],
    ['Authorised tour operator', 'authorised'], ['authorized agent', 'authorised'], ['Approved travel partner', 'approved'], ['certified race agency', 'certified'], ['Operador autorizado', 'autorizado'], ['agencia homologada', 'homologado'],
    ['Endorsed by the race', 'endorsed'], ['an endorsed partner', 'endorsed'], ['We cannot guarantee entry', 'guaranteed'], ['Official results', 'official'], ['Resultados oficiales', 'oficial'],
  ])('also finds the claim in %j', (text, word) => expect(findClaimWord(text, NO_CLAIMS)).toBe(word));

  it.each([
    'Race officials will check your bib', 'Ask the officials', 'Your booking is confirmed', 'We will confirm your entry by email', 'A secured car park', 'Rest assured, we are here to help',
    'Seguro de viaje y equipaje asegurado', 'A certified course', 'Approved by your doctor', 'Partner hotel',
  ])('leaves the everyday %j alone', (text) => expect(findClaimWord(text, NO_CLAIMS)).toBeNull());

  it('allows a word once its claim is on, and only that word', () => {
    expect(findClaimWord('Official partner', new Set(['official_partner']))).toBeNull();
    expect(findClaimWord('Official and accredited', new Set(['official_partner']))).toBe('accredited');
    expect(findClaimWord('Guaranteed entry', new Set(['official_partner', 'accredited_agent']))).toBe('guaranteed');
  });

  it('on legal pages refuses a guarantee only when it is about an entry', () => {
    const legal = { legal: true };
    expect(findClaimWord('Nothing here limits your rights under the consumer guarantees.', NO_CLAIMS, legal)).toBeNull();
    expect(findClaimWord('Your entry is guaranteed.', NO_CLAIMS, legal)).toBe('guaranteed');
    expect(findClaimWord('We offer guaranteed race entries.', NO_CLAIMS, legal)).toBe('guaranteed');
    expect(findClaimWord('We are an official operator.', NO_CLAIMS, legal)).toBe('official');
  });
});

// Review round 2.
describe('"confirmed" is a claim only as a noun phrase', () => {
  it.each([
    ['confirmed entry', 'confirmed'], ['Confirmed place', 'confirmed'], ['We sell confirmed-entry packages', 'confirmed'], ['confirmed bibs', 'confirmed'],
    ['entrada confirmada', 'confirmado'], ['plaza confirmada', 'confirmado'], ['Paquete con dorsal confirmado', 'confirmado'],
    ['Confirmed race entry', 'confirmed'], ['a confirmed marathon entry', 'confirmed'], ['confirmed 2027 race entry', 'confirmed'], ['Confirmed half-marathon places', 'confirmed'], ['confirmed 2027 half marathon entry', 'confirmed'], ['Plaza de maratón confirmada', 'confirmado'], ['plaza de medio maratón confirmada', 'confirmado'], ['confirmado dorsal de maratón', 'confirmado'], ['Con confirmada media maratón plaza', 'confirmado'],
  ])('finds it in %j', (text, word) => expect(findClaimWord(text, NO_CLAIMS)).toBe(word));

  it.each([
    'Your place is confirmed once we receive the deposit', 'When is my entry confirmed?', 'Your places are confirmed', 'See the confirmed entry list', 'Meeting place confirmed by email',
    'Entry confirmed', 'Once confirmed, places cannot be moved', 'Once your booking is confirmed your place is held', 'We confirmed by email the meeting place', 'Once confirmed we hold your entry', 'See the confirmed race entry list', 'Una vez confirmado tu dorsal',
    // Words other than the race's own between the adjective and the noun: ordinary sentences.
    'Your booking is confirmed if places remain.', 'Start times are confirmed after entries close.', 'Tu reserva queda confirmada si hay plazas.',
    'Your booking stays unconfirmed until places are released', 'Dates are confirmed until places run out', 'It is confirmed when places open', 'It is confirmed while places last',
    'Nothing is confirmed before places are released', 'Dates are confirmed but places are limited', 'We have confirmed more places', 'See you at the confirmed meeting place',
    'Tu reserva queda confirmada cuando haya plazas', 'Confirmed Gold Coast places', 'Tu dorsal queda confirmado al pagar', 'Tus plazas quedan confirmadas', 'Tu entrada está confirmada',
  ])('leaves %j alone', (text) => expect(findClaimWord(text, NO_CLAIMS)).toBeNull());
});

describe('words around other things', () => {
  it.each([
    'Stay at an approved partner hotel', 'Our cafe is certified organic', 'Certified organic food from our partner', 'A secured place for bags', 'There is a secured place for your bags', 'First place secured by Ana Lee',
  ])('leaves %j alone', (text) => expect(findClaimWord(text, NO_CLAIMS)).toBeNull());

  it.each([
    ['Licensed operator', 'licensed'], ['A licensed tour operator', 'licensed'], ['Appointed travel operator', 'appointed'], ['the operator appointed for the race', 'appointed'],
    ['Avalado por la carrera', 'avalado'], ['Viaje avalado por la organización', 'avalado'], ['approved partner', 'approved'], ['Your secured place in the race', 'secured'],
  ])('finds the claim in %j', (text, word) => expect(findClaimWord(text, NO_CLAIMS)).toBe(word));
});

describe('the names a booking was bought under', () => {
  const current = ['New race name', 'New package name'] as const;
  it('reads the stored names, and the current ones for a booking made before they were stored', () => {
    expect(boughtNames([{ shownNames: { raceName: 'Race then', packageName: 'Package then' } }], ...current)).toEqual({ raceName: 'Race then', packageName: 'Package then' });
    expect(boughtNames([{ shownNames: null }], ...current)).toEqual({ raceName: 'New race name', packageName: 'New package name' });
  });
});
