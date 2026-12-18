import { Prisma } from '../../generated/prisma/client';

// Accent- and case-insensitive matching for the panel's searches (task 19.3): "Fernandez" finds "Fernández". Both sides go
// through public.mt_fold (lower case, unaccent; migration 0052). Columns are fixed SQL fragments chosen by the caller; the
// words are always bound parameters.

/**
 * The most rows a list search pre-selects before its other filters and paging apply (customers and bookings lists): far
 * above what one agency has for any name fragment; a longer word narrows it.
 */
export const MATCH_CAP = 2000;

/** Words of a search box: letters, digits and the characters of an email address or a reference. At most six. */
export function searchWords(q: string): string[] {
  return (q.match(/[\p{L}\p{N}@._+'-]+/gu) ?? []).slice(0, 6);
}

/** A LIKE pattern that matches the text anywhere; `%`, `_` and `\` in it are literal. */
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Every word must be found in one of the columns, compared folded. No words: matches nothing. */
export function foldedWordsMatch(words: readonly string[], columns: readonly Prisma.Sql[]): Prisma.Sql {
  if (words.length === 0 || columns.length === 0) return Prisma.sql`FALSE`;
  return Prisma.join(
    words.map((w) => Prisma.sql`(${Prisma.join(columns.map((c) => Prisma.sql`public.mt_fold(${c}) LIKE public.mt_fold(${containsPattern(w)})`), ' OR ')})`),
    ' AND ',
  );
}
