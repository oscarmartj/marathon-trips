import type { BookingTravellersView, TravellerDetailsInput, TravellerView } from '@mt/shared';
import { isUnconfirmed } from './unanswered';

// Task 11.4: the details body is checked here by hand (the same rules as the shared package's strict schema, travellerDetailsSchema), because
// importing the schema would put the validation library in the browser bundle of every customer page that links here. travellers.test.ts
// compares this check, and the two finish-time helpers below, with the shared ones.

// Traveller details (task 5.2). Pure helpers, tested without a browser. The page shows what the API sends: whether a
// form is shown comes from `editable`, the deadline from `editableUntil`; nothing here decides either.

/** What the form holds while a person types: all text, as typed. */
export interface DetailsForm {
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  finishHours: string;
  finishMinutes: string;
}

export const emptyForm = (): DetailsForm => ({ givenName: '', familyName: '', dateOfBirth: '', emergencyContactName: '', emergencyContactPhone: '', finishHours: '', finishMinutes: '' });

export function formFrom(details: TravellerView['details']): DetailsForm {
  if (!details) return emptyForm();
  const finish = details.estimatedFinishSeconds === null ? { hours: '', minutes: '' } : secondsToFinishTime(details.estimatedFinishSeconds);
  return {
    givenName: details.givenName, familyName: details.familyName, dateOfBirth: details.dateOfBirth ?? '',
    emergencyContactName: details.emergencyContactName ?? '', emergencyContactPhone: details.emergencyContactPhone ?? '',
    finishHours: finish.hours, finishMinutes: finish.minutes,
  };
}

/** The form fields an error can point at (ids are `<field>` under a traveller's prefix). */
export type DetailsField = 'givenName' | 'familyName' | 'dateOfBirth' | 'emergencyContactName' | 'emergencyContactPhone' | 'estimatedFinish';
export type FormResult = { ok: true; body: TravellerDetailsInput } | { ok: false; errors: Partial<Record<DetailsField, string>> };

// Mirrored from @mt/shared (schemas/travellers.ts).
const FINISH_SECONDS_MIN = 600;
const FINISH_SECONDS_MAX = 259_200;
const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u;
const PHONE_PATTERN = /^\+?[0-9 ()-]{6,20}$/;

const validName = (v: string): boolean => v.length >= 1 && v.length <= 100 && NAME_PATTERN.test(v);
const validPhone = (v: string): boolean => PHONE_PATTERN.test(v) && v.replace(/\D/g, '').length >= 6;
/** A real calendar date, YYYY-MM-DD, not before 1900. */
const validDate = (v: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= '1900-01-01';
};

/** Hours and minutes typed by a runner to seconds for the API. Returns null for an empty or out-of-range entry. */
export function finishTimeToSeconds(hours: string, minutes: string): number | null {
  if (hours.trim() === '' && minutes.trim() === '') return null;
  if (!/^\d{1,2}$/.test(hours.trim() || '0') || !/^\d{1,2}$/.test(minutes.trim() || '0')) return null;
  const h = Number(hours.trim() || '0');
  const m = Number(minutes.trim() || '0');
  if (m > 59) return null;
  const seconds = h * 3600 + m * 60;
  return seconds >= FINISH_SECONDS_MIN && seconds <= FINISH_SECONDS_MAX ? seconds : null;
}

/** Seconds to the hours and minutes a form shows. */
export function secondsToFinishTime(seconds: number): { hours: string; minutes: string } {
  return { hours: String(Math.floor(seconds / 3600)), minutes: String(Math.round((seconds % 3600) / 60) % 60) };
}

const blank = (v: string): string | undefined => (v.trim() === '' ? undefined : v.trim());

/**
 * The body to send for one place: only the six detail keys (the API's strict schema refuses anything else), with the
 * runner-only ones left out for a supporter. Errors are message keys under account.travellers.errors.
 */
export function toDetailsBody(form: DetailsForm, runner: boolean): FormResult {
  const errors: Partial<Record<DetailsField, string>> = {};
  const seconds = runner ? finishTimeToSeconds(form.finishHours, form.finishMinutes) : null;
  if (runner && (form.finishHours.trim() !== '' || form.finishMinutes.trim() !== '') && seconds === null) errors.estimatedFinish = 'estimatedFinish';
  const candidate: TravellerDetailsInput = {
    givenName: form.givenName.trim(), familyName: form.familyName.trim(),
    ...(runner && blank(form.dateOfBirth) ? { dateOfBirth: form.dateOfBirth.trim() } : {}),
    ...(blank(form.emergencyContactName) ? { emergencyContactName: form.emergencyContactName.trim() } : {}),
    ...(blank(form.emergencyContactPhone) ? { emergencyContactPhone: form.emergencyContactPhone.trim() } : {}),
    ...(seconds !== null ? { estimatedFinishSeconds: seconds } : {}),
  };
  // The same checks as the schema, in its key order; the pair rule has no field of its own, so it points at the phone.
  if (!validName(candidate.givenName)) errors.givenName ??= 'givenName';
  if (!validName(candidate.familyName)) errors.familyName ??= 'familyName';
  if (candidate.dateOfBirth != null && !validDate(candidate.dateOfBirth)) errors.dateOfBirth ??= 'dateOfBirth';
  if (candidate.emergencyContactName != null && !validName(candidate.emergencyContactName)) errors.emergencyContactName ??= 'emergencyContactName';
  if (candidate.emergencyContactPhone != null && !validPhone(candidate.emergencyContactPhone)) errors.emergencyContactPhone ??= 'emergencyContactPhone';
  if ((candidate.emergencyContactName == null) !== (candidate.emergencyContactPhone == null)) errors.emergencyContactPhone ??= 'emergencyContactPhone';
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, body: candidate };
}

/** Message key (under account.travellers.errors) for an answer of the save and remove routes. */
export function saveErrorKey(status: number, code: string | undefined): string {
  if (isUnconfirmed(code)) return 'outcomeUnconfirmed';
  if (status === 409 && code === 'travellers_not_editable') return 'notEditable';
  if (status === 401 || status === 404) return 'notFound';
  if (status === 422) return code === 'invalid_date_of_birth' ? 'dateOfBirth' : 'rejected';
  if (status === 429) return 'tooMany';
  return 'generic';
}

/** How many places have what the entry needs, from the API's own `complete` flags. */
export function progress(view: Pick<BookingTravellersView, 'travellers'>): { done: number; total: number } {
  return { done: view.travellers.filter((x) => x.complete).length, total: view.travellers.length };
}

/** Whether the booking page shows the section: a form can be used, or there is something saved to read. */
export const showTravellerSection = (view: BookingTravellersView | null): view is BookingTravellersView => !!view && (view.editable || view.travellers.some((x) => x.details !== null));

export const travellerHref = (reference: string): string | null => (/^MT-[0-9A-HJKMNP-TV-Z]{6}$/.test(reference) ? `/account/bookings/${reference}/travellers` : null);

/** The API path of a place's save and remove routes. */
export const travellerPath = (reference: string, slot: number): string => `/account/bookings/${encodeURIComponent(reference)}/travellers/${slot}`;
