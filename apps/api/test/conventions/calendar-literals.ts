// Task 23.3: finds date literals in test files that the calendar is about to overtake.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

export const REPO_ROOT = join(__dirname, '../../../..');

/** Where test files live: the folder, and which of its files are tests. */
const ROOTS: Array<[string, RegExp]> = [
  ['apps/api/test', /\.tsx?$/],
  ['apps/api/src', /\.test\.tsx?$/],
  ['apps/web/src', /\.test\.tsx?$/],
  ['apps/web/e2e', /\.tsx?$/],
  ['packages/shared/src', /\.test\.tsx?$/],
];

export const testFiles = (): string[] =>
  ROOTS.flatMap(([root, name]) =>
    readdirSync(join(REPO_ROOT, root), { recursive: true, encoding: 'utf8' })
      .filter((f) => name.test(f) && !f.includes('node_modules'))
      .map((f) => relative(REPO_ROOT, join(REPO_ROOT, root, f)).replaceAll('\\', '/')),
  ).sort();

export const readTestFile = (file: string): string => readFileSync(join(REPO_ROOT, file), 'utf8');

export interface DateLiteral {
  line: number;
  text: string;
  year: number;
  /** YYYY-MM-DD, or null when the literal only names a year. */
  date: string | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)';
const iso = (y: string, m: number, d: string): string => `${y}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`;
const monthOf = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

const PATTERNS: Array<[RegExp, (m: RegExpMatchArray) => { year: string; date: string | null }]> = [
  [/(?<!\d)(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?!\d)/g, (m) => ({ year: m[1]!, date: `${m[1]}-${m[2]}-${m[3]}` })],
  [/(?<!\d)([0-3]?\d)\/(0?[1-9]|1[0-2])\/(20\d\d)(?!\d)/g, (m) => ({ year: m[3]!, date: iso(m[3]!, Number(m[2]), m[1]!) })],
  [new RegExp(`(?<!\\d)([0-3]?\\d) ${MONTH},? (20\\d\\d)(?!\\d)`, 'g'), (m) => ({ year: m[3]!, date: iso(m[3]!, monthOf(m[2]!), m[1]!) })],
  [new RegExp(`\\b${MONTH} ([0-3]?\\d), (20\\d\\d)(?!\\d)`, 'g'), (m) => ({ year: m[3]!, date: iso(m[3]!, monthOf(m[1]!), m[2]!) })],
  [new RegExp(`\\b${MONTH} (20\\d\\d)(?!\\d)`, 'g'), (m) => ({ year: m[2]!, date: null })],
  [/(?:new Date|Date\.UTC)\(\s*(20\d\d)\s*,/g, (m) => ({ year: m[1]!, date: null })],
  [/\b(?:year|Year)(?::\s*|=\{?)['"]?(20\d\d)(?!\d)/g, (m) => ({ year: m[1]!, date: null })],
  [/\/(20\d\d)(?=[/'"`?])/g, (m) => ({ year: m[1]!, date: null })],
];

/** The date literals of a source file. Lines that are only a comment do not count: they cannot make a test fail. */
export function dateLiterals(source: string): DateLiteral[] {
  return source.split('\n').flatMap((text, i) => {
    if (/^\s*(\/\/|\/\*|\*)/.test(text)) return [];
    return PATTERNS.flatMap(([pattern, read]) =>
      [...text.matchAll(pattern)].map((m) => {
        const { year, date } = read(m);
        return { line: i + 1, text: m[0], year: Number(year), date };
      }),
    );
  });
}

/**
 * The literals the calendar is about to overtake on the given day (YYYY-MM-DD): a date within the next 18 months, or any
 * date literal of the current or the next year.
 */
export function atRisk(literals: DateLiteral[], today: string): DateLiteral[] {
  const now = Number(today.slice(0, 4));
  const until = new Date(`${today}T00:00:00Z`);
  until.setUTCMonth(until.getUTCMonth() + 18);
  const limit = until.toISOString().slice(0, 10);
  return literals.filter((l) => l.year === now || l.year === now + 1 || (l.date !== null && l.date >= today && l.date <= limit));
}
