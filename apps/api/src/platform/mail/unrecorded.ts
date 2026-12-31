/**
 * Task 24.13: how often a send of this email was claimed and its result never recorded (the process died, or the database
 * could not be written after the message had gone). Each such time the message may have been delivered. It is kept at the
 * start of the `error` column, codes only, until the email is sent or staff send it again.
 */
export const UNRECORDED_PREFIX = 'unrecorded=';

/** `claimedUntil` still set on a row read after its claim lapsed is one more run whose result was never recorded. */
export function unrecordedSends(email: { error: string | null; claimedUntil: Date | null }): number {
  const kept = email.error?.startsWith(UNRECORDED_PREFIX) ? Number.parseInt(email.error.slice(UNRECORDED_PREFIX.length), 10) : 0;
  return kept + (email.claimedUntil ? 1 : 0);
}

export const withUnrecorded = (count: number, error: string): string => (count > 0 ? `${UNRECORDED_PREFIX}${count}; ${error}` : error);
