import { t } from './i18n';

// Task 24.1. The API answers 503 `outcome_unconfirmed` when the database ran out of time: what was asked may or may not have
// been done. No text that claims an outcome ("nothing has been charged", "this link is not valid") may be shown for it.

export const OUTCOME_UNCONFIRMED = 'outcome_unconfirmed';

export const isUnconfirmed = (code: unknown): boolean => code === OUTCOME_UNCONFIRMED;

/** For pages that only tell "done" from "this link or code is wrong": what to say when the server failed instead, or null. */
export const serverFailureText = (status: number): string | null => (status >= 500 ? t('common.unconfirmed') : null);
