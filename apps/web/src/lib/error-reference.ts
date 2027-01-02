// Task 24.1. Apart from unanswered.ts and without the messages: the notice is on every page, and importing `t` there would put both
// languages' catalogues in the JavaScript of all of them (the budget in e2e/public-site-quality.spec.ts).

/** Sent on `window` when an answer carries a reference, for the one notice each layout has (components/error-reference.tsx). */
export const ERROR_REFERENCE_EVENT = 'mt:error-reference';

/** Announces the request id of a failed answer. Only an id in the API's own shape is ever shown. */
export function announceReference(status: number, body: unknown): void {
  const id = (body as { requestId?: unknown } | null)?.requestId;
  if (status < 500 || typeof window === 'undefined' || typeof id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return;
  window.dispatchEvent(new CustomEvent(ERROR_REFERENCE_EVENT, { detail: id }));
}
