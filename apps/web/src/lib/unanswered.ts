import { t } from './i18n';

// Task 24.1. The API answers 503 `outcome_unconfirmed` when the database ran out of time: what was asked may or may not have
// been done. No text that claims an outcome ("nothing has been charged", "this link is not valid") may be shown for it.

export const OUTCOME_UNCONFIRMED = 'outcome_unconfirmed';

export const isUnconfirmed = (code: unknown): boolean => code === OUTCOME_UNCONFIRMED;

/** For pages that only tell "done" from "this link or code is wrong": what to say when the server failed instead, or null. */
export const serverFailureText = (status: number): string | null => (status >= 500 ? t('common.unconfirmed') : null);

/** Sent on `window` when an answer carries a reference, for the one notice each layout has (components/error-reference.tsx). */
export const ERROR_REFERENCE_EVENT = 'mt:error-reference';

/** Announces the request id of a failed answer. Only an id in the API's own shape is ever shown. */
export function announceReference(status: number, body: unknown): void {
  const id = (body as { requestId?: unknown } | null)?.requestId;
  if (status < 500 || typeof window === 'undefined' || typeof id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return;
  window.dispatchEvent(new CustomEvent(ERROR_REFERENCE_EVENT, { detail: id }));
}
