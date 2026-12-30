import type { Locale } from './locales';

// Kept apart from `form-not-sent.ts` so the proxy, which runs on every request, loads no message catalogue.

/** Where the proxy sends a form the browser submitted by itself (`src/app/form-not-sent/[locale]/route.ts`). */
export const formNotSentPath = (locale: Locale): string => `/form-not-sent/${locale}`;

/** The types a browser gives a submitted form. Our scripts never use them on a page's address, only under /api. */
const FORM_TYPES = new Set(['application/x-www-form-urlencoded', 'multipart/form-data']);

/** A form the browser submitted by itself (task 23.10): every form that is not a GET form is `method="post"`. */
export const isFormPost = (request: { method: string; headers: Headers }): boolean =>
  request.method === 'POST' && FORM_TYPES.has((request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase());
