/**
 * Task 24.13: an email that may have been delivered without our knowing, and how often a send of this email was claimed and its result never recorded (the process died, or the database
 * could not be written after the message had gone). It is kept at the start of the `error` column, codes only, until the
 * email is sent. Staff sending it again start the count afresh and keep the mark: the first copy may still have arrived.
 */
export const UNRECORDED_PREFIX = 'unrecorded=';

/** `claimedUntil` still set on a row read after its claim lapsed is one more run whose result was never recorded. */
export function unrecordedSends(email: { error: string | null; claimedUntil: Date | null }): number {
  const kept = email.error?.startsWith(UNRECORDED_PREFIX) ? Number.parseInt(email.error.slice(UNRECORDED_PREFIX.length), 10) : 0;
  return kept + (email.claimedUntil ? 1 : 0);
}

/** True once any run of this email may have delivered it. */
export const mayHaveArrived = (email: { error: string | null; claimedUntil: Date | null; failureReason: string | null }): boolean =>
  email.claimedUntil !== null || email.failureReason === 'smtp_unconfirmed' || (email.error?.startsWith(UNRECORDED_PREFIX) ?? false);

/** `error` behind the mark and the count of `email`, when it may have arrived. */
export const withUnrecorded = (email: Parameters<typeof mayHaveArrived>[0], error: string): string =>
  (mayHaveArrived(email) ? `${UNRECORDED_PREFIX}${unrecordedSends(email)}; ${error}` : error);
