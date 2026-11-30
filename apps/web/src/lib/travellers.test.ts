import { FINISH_SECONDS_MAX, FINISH_SECONDS_MIN, TRAVELLER_DETAIL_FIELDS, finishTimeToSeconds as sharedFinishToSeconds, secondsToFinishTime as sharedSecondsToFinish, travellerDetailsSchema } from '@mt/shared';
import type { BookingTravellersView, TravellerView } from '@mt/shared';
import { describe, expect, it } from 'vitest';
import { messageCatalogue } from './i18n';
import { emptyForm, finishTimeToSeconds, formFrom, secondsToFinishTime, progress, saveErrorKey, showTravellerSection, toDetailsBody, travellerHref, travellerPath } from './travellers';

const form = (over: Partial<ReturnType<typeof emptyForm>> = {}) => ({ ...emptyForm(), givenName: 'Ana', familyName: 'Ruiz', ...over });
const traveller = (over: Partial<TravellerView> = {}): TravellerView => ({ slot: 1, participationType: 'runner_with_entry', isLead: true, runner: true, details: null, complete: false, ...over });
const view = (over: Partial<BookingTravellersView> = {}): BookingTravellersView => ({ editable: true, reason: null, editableUntil: '2027-06-06', travellers: [traveller()], ...over });

describe('toDetailsBody', () => {
  it('sends only the detail keys, trimmed, with the finish time in seconds', () => {
    const r = toDetailsBody(form({ givenName: ' Ana ', dateOfBirth: '1988-03-14', emergencyContactName: 'Bo Chen', emergencyContactPhone: '0400 123 456', finishHours: '3', finishMinutes: '45' }), true);
    expect(r).toEqual({ ok: true, body: { givenName: 'Ana', familyName: 'Ruiz', dateOfBirth: '1988-03-14', emergencyContactName: 'Bo Chen', emergencyContactPhone: '0400 123 456', estimatedFinishSeconds: 13_500 } });
    if (r.ok) for (const k of Object.keys(r.body)) expect(TRAVELLER_DETAIL_FIELDS as readonly string[]).toContain(k);
  });

  it('leaves out what was not typed', () => {
    expect(toDetailsBody(form(), true)).toEqual({ ok: true, body: { givenName: 'Ana', familyName: 'Ruiz' } });
  });

  it('never sends the runner-only fields for a supporter', () => {
    const r = toDetailsBody(form({ dateOfBirth: '1988-03-14', finishHours: '3', finishMinutes: '10' }), false);
    expect(r).toEqual({ ok: true, body: { givenName: 'Ana', familyName: 'Ruiz' } });
  });

  it.each([
    ['empty given name', { givenName: ' ' }, 'givenName'], ['digits in family name', { familyName: 'Ruiz2' }, 'familyName'],
    ['impossible date', { dateOfBirth: '1990-02-30' }, 'dateOfBirth'], ['minutes over 59', { finishHours: '3', finishMinutes: '75' }, 'estimatedFinish'],
    ['finish under ten minutes', { finishHours: '0', finishMinutes: '5' }, 'estimatedFinish'], ['finish text', { finishHours: 'x', finishMinutes: '5' }, 'estimatedFinish'],
    ['emergency name alone', { emergencyContactName: 'Bo' }, 'emergencyContactPhone'], ['emergency phone alone', { emergencyContactPhone: '0400123456' }, 'emergencyContactPhone'],
    ['short phone', { emergencyContactName: 'Bo', emergencyContactPhone: '123' }, 'emergencyContactPhone'],
  ])('refuses %s without calling the API', (_label, over, field) => {
    const r = toDetailsBody(form(over), true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors)).toContain(field);
  });
});

describe('form and view helpers', () => {
  it('fills the form from saved details, finish time as hours and minutes', () => {
    const f = formFrom({ givenName: 'Ana', familyName: 'Ruiz', dateOfBirth: '1988-03-14', emergencyContactName: null, emergencyContactPhone: null, estimatedFinishSeconds: 13_500 });
    expect(f).toMatchObject({ givenName: 'Ana', dateOfBirth: '1988-03-14', emergencyContactName: '', finishHours: '3', finishMinutes: '45' });
    expect(formFrom(null)).toEqual(emptyForm());
  });

  it('counts complete places from the API flags and nothing else', () => {
    expect(progress(view({ travellers: [traveller({ complete: true }), traveller({ slot: 2, complete: false }), traveller({ slot: 3, complete: true })] }))).toEqual({ done: 2, total: 3 });
  });

  it('shows the booking page section when a form can be used or something is saved, and otherwise not', () => {
    expect(showTravellerSection(null)).toBe(false);
    expect(showTravellerSection(view())).toBe(true);
    expect(showTravellerSection(view({ editable: false, reason: 'booking_status' }))).toBe(false);
    expect(showTravellerSection(view({ editable: false, reason: 'deadline_passed', travellers: [traveller({ details: { givenName: 'Ana', familyName: 'Ruiz', dateOfBirth: null, emergencyContactName: null, emergencyContactPhone: null, estimatedFinishSeconds: null } })] }))).toBe(true);
  });

  it.each([
    [409, 'travellers_not_editable', 'notEditable'], [404, 'not_found', 'notFound'], [401, 'unauthenticated', 'notFound'], [422, 'invalid_date_of_birth', 'dateOfBirth'],
    [422, 'validation_failed', 'rejected'], [429, undefined, 'tooMany'], [500, undefined, 'generic'],
  ])('maps %s %s to %s, and every key has copy', (status, code, key) => {
    expect(saveErrorKey(status, code)).toBe(key);
    expect(Object.keys((messageCatalogue() as { account: { travellers: { errors: object } } }).account.travellers.errors)).toContain(key);
  });

  it('builds paths only for well-formed references', () => {
    expect(travellerHref('MT-4YRAQQ')).toBe('/account/bookings/MT-4YRAQQ/travellers');
    expect(travellerHref('../x')).toBeNull();
    expect(travellerPath('MT-4YRAQQ', 2)).toBe('/account/bookings/MT-4YRAQQ/travellers/2');
  });
});

describe('the hand-written checks agree with the shared schema (11.4)', () => {
  const field: Record<string, string> = { estimatedFinishSeconds: 'estimatedFinish' };
  /** What the form showed before 11.4: the shared schema's issues, one message key per field (the pair rule points at the phone). */
  const viaSchema = (f: ReturnType<typeof form>, runner: boolean) => {
    const errors: Record<string, string> = {};
    const seconds = runner ? sharedFinishToSeconds(f.finishHours, f.finishMinutes) : null;
    if (runner && (f.finishHours.trim() !== '' || f.finishMinutes.trim() !== '') && seconds === null) errors.estimatedFinish = 'estimatedFinish';
    const blank = (v: string) => (v.trim() === '' ? undefined : v.trim());
    const candidate = {
      givenName: f.givenName.trim(), familyName: f.familyName.trim(), ...(runner && blank(f.dateOfBirth) ? { dateOfBirth: f.dateOfBirth.trim() } : {}),
      ...(blank(f.emergencyContactName) ? { emergencyContactName: f.emergencyContactName.trim() } : {}), ...(blank(f.emergencyContactPhone) ? { emergencyContactPhone: f.emergencyContactPhone.trim() } : {}),
      ...(seconds !== null ? { estimatedFinishSeconds: seconds } : {}),
    };
    const parsed = travellerDetailsSchema.safeParse(candidate);
    if (!parsed.success) for (const i of parsed.error.issues) { const k = String(i.path[0] ?? ''); errors[field[k] ?? k] ??= field[k] ?? k; }
    if (!parsed.success && Object.keys(errors).length === 0) errors.emergencyContactPhone = 'emergencyContactPhone';
    return Object.keys(errors).length > 0 || !parsed.success ? { ok: false, errors } : { ok: true, body: parsed.data };
  };

  const names = ['Ana', 'Ruiz', 'Anne-Marie O’Neil', "D'Arcy Jr.", 'José Ñandú', '李', '', ' ', '2Pac', 'Ruiz2', '-Bo', 'A'.repeat(100), 'A'.repeat(101), 'Bo!', 'Zoë'];
  const phones = ['', '0400 123 456', '+61 400 123 456', '(07) 3000 0000', '123', '12345', '123456', '1-2-3-4-5', '------', '+', '0400-123-456', '0400 123 456 789 012 3', 'abc 123456', '++61400123456'];
  const dates = ['', '1988-03-14', '1900-01-01', '1899-12-31', '1990-02-30', '2024-02-29', '2023-02-29', '88-03-14', '1988-3-14', 'abcd-ef-gh', '1988-13-01', '0000-00-00'];
  const finishes: Array<[string, string]> = [['', ''], ['3', '45'], ['0', '10'], ['0', '9'], ['72', '0'], ['72', '1'], ['99', '59'], ['3', '75'], ['x', '5'], ['', '30'], ['3', ''], [' 4 ', ' 5 '], ['100', '0']];

  it('details body: the same answer as the schema over a grid of names, phones, dates and finish times', () => {
    let n = 0;
    for (const runner of [true, false]) {
      for (const g of names) for (const fam of ['Ruiz', ...names.slice(5)]) {
        const f = form({ givenName: g, familyName: fam });
        expect(toDetailsBody(f, runner), `${g}|${fam}|${runner}`).toEqual(viaSchema(f, runner)); n++;
      }
      for (const nm of names) for (const ph of phones) {
        const f = form({ emergencyContactName: nm, emergencyContactPhone: ph });
        expect(toDetailsBody(f, runner), `${nm}|${ph}`).toEqual(viaSchema(f, runner)); n++;
      }
      for (const dob of dates) for (const [h, m] of finishes) for (const bad of [false, true]) {
        const f = form({ dateOfBirth: dob, finishHours: h, finishMinutes: m, ...(bad ? { givenName: '' , emergencyContactName: 'Bo' } : {}) });
        expect(toDetailsBody(f, runner), `${dob}|${h}|${m}|${bad}`).toEqual(viaSchema(f, runner)); n++;
      }
    }
    expect(n).toBeGreaterThan(1000);
  });

  it('finish time helpers: the same as the shared ones, and the bounds are the shared bounds', () => {
    for (const h of ['', '0', '1', '3', '72', '99', '100', 'x', ' 2 ', '-1']) for (const m of ['', '0', '9', '10', '45', '59', '60', 'x', ' 5 ']) expect(finishTimeToSeconds(h, m), `${h}:${m}`).toBe(sharedFinishToSeconds(h, m));
    for (const s of [FINISH_SECONDS_MIN, FINISH_SECONDS_MAX, 13_500, 3_599, 3_600, 3_660]) expect(secondsToFinishTime(s)).toEqual(sharedSecondsToFinish(s));
    expect(finishTimeToSeconds('0', '10')).toBe(FINISH_SECONDS_MIN);
    expect(finishTimeToSeconds('72', '0')).toBe(FINISH_SECONDS_MAX);
    expect(finishTimeToSeconds('72', '1')).toBeNull();
  });
});
