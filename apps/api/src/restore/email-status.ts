import { DISCARDED_AFTER_RESTORE } from './discard-mail';

/** The status the panel is given: an email discarded after a restore is not one whose address is blocked. */
export const panelEmailStatus = (email: { status: string; error: string | null }): string =>
  email.status === 'suppressed' && email.error === DISCARDED_AFTER_RESTORE ? 'discarded' : email.status;
