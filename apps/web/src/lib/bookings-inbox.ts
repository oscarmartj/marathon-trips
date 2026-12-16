/** A search needs at least this many characters (the API's own limit is lower; one letter matches almost everyone). */
export const INBOX_MIN_SEARCH = 2;

/**
 * The list request for the bookings inbox. A typed search always looks at every status: a booking reference pasted while the
 * "Requested" tab is open used to answer "not found" because the tab's status was sent as well (task 19.2).
 */
export function inboxParams(input: { status: string; q: string; cursor?: string | undefined }): URLSearchParams {
  const searching = input.q.length >= INBOX_MIN_SEARCH;
  return new URLSearchParams({
    limit: '25',
    ...(!searching && input.status ? { status: input.status } : {}),
    ...(searching ? { q: input.q } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
  });
}
