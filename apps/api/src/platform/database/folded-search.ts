import { Prisma } from '../../generated/prisma/client';

// Accent- and case-insensitive matching for the panel's searches (task 19.3): "Fernandez" finds "Fernández". Both sides go
// through public.mt_fold (lower case, unaccent; migration 0052). Columns are fixed SQL fragments chosen by the caller; the
// words are always bound parameters.
//
// Task 19.fix-4: a plain substring test (strpos), not LIKE. unaccent turns the full-width ％ ＿ ＼ into % _ \, so a pattern
// escaped before folding could become a wildcard after it; strpos has no wildcards at all.

/** The most words of a search box that are used: every word costs one more condition per row. */
export const MAX_SEARCH_WORDS = 6;

/** Words of the panel search: letters, digits and the characters of an email address or a reference. */
export function searchWords(q: string): string[] {
  return (q.match(/[\p{L}\p{N}@._+'-]+/gu) ?? []).slice(0, MAX_SEARCH_WORDS);
}

/**
 * Words of a list's search box (Customers, Bookings): split on spaces, as those lists always have. A word with no letter or
 * digit is dropped (task 19.fix-5): one made only of combining marks folds to '' and would match every row.
 */
export function listWords(q: string): string[] {
  return q.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, MAX_SEARCH_WORDS);
}

/** The folded column holds the folded text somewhere. A text that folds to nothing matches nothing (strpos(x, '') is 1). */
export const foldedContains = (column: Prisma.Sql, text: string): Prisma.Sql => Prisma.sql`(public.mt_fold(${text}) <> '' AND strpos(public.mt_fold(${column}), public.mt_fold(${text})) > 0)`;

/** The column holds the text somewhere, ignoring case only (references). */
export const upperContains = (column: Prisma.Sql, text: string): Prisma.Sql => Prisma.sql`strpos(upper(${column}), upper(${text})) > 0`;

/** Every word must be found in one of the columns, compared folded. No words: matches nothing. */
export function foldedWordsMatch(words: readonly string[], columns: readonly Prisma.Sql[]): Prisma.Sql {
  if (words.length === 0 || columns.length === 0) return Prisma.sql`FALSE`;
  return Prisma.join(words.map((w) => Prisma.sql`(${Prisma.join(columns.map((c) => foldedContains(c, w)), ' OR ')})`), ' AND ');
}
