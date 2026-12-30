import { isDeepStrictEqual } from 'node:util';
import { isSiteLocale } from '@mt/shared';
import { unprocessable } from '../http/api-error';
import { CLAIM_TEXT_FIELDS, type ClaimModel } from './fields';

/**
 * The one rule about claim words in public text (task 22.5, plan docs/plans/22.5-catalogue-claims.md). A text may only say
 * "official", "accredited" or "guaranteed" (or the Spanish words) when the claim behind it is switched on for what it
 * describes. The words are refused outright: no sentence is interpreted. Matching runs on a normalised copy; the stored
 * text is never changed.
 */
export type AllowedClaims = ReadonlySet<string>;
export const NO_CLAIMS: AllowedClaims = new Set<string>();

/** `legal`: legal pages, where the statutory "consumer guarantee" is needed and only a guarantee about an entry is refused. */
export interface ClaimOptions { legal?: boolean }

/** The claim each family of words needs, and the fixed word an error names (never a value from the request). */
const WORDS: ReadonlyArray<{ kind: string; word: string; stem: string }> = [
  { kind: 'official_partner', word: 'official', stem: 'official' },
  { kind: 'official_partner', word: 'oficial', stem: 'oficial' },
  { kind: 'accredited_agent', word: 'accredited', stem: 'accredit' },
  { kind: 'accredited_agent', word: 'acreditado', stem: 'acredit' },
  { kind: 'guaranteed_entry', word: 'guaranteed', stem: 'guarant(?:ee|y|i)' },
  { kind: 'guaranteed_entry', word: 'garantizado', stem: 'garant(?:iz|ic|ia)' },
];

const ENTRY = '(?:entry|entries|place|places|spot|spots|start|bib|bibs|entrada|entradas|dorsal|dorsales|plaza|plazas|inscripcion|inscripciones)';
const GUARANTEE = '(?:guarant|garant)[a-z]*';
const BETWEEN = '(?:[^a-z.!?;]+[a-z]+){0,2}[^a-z.!?;]+';
/** A guarantee about a place in the race, either way round: "guaranteed entry", "your entry is guaranteed". */
const ENTRY_GUARANTEE = new RegExp(`${GUARANTEE}${BETWEEN}${ENTRY}(?![a-z])|(?<![a-z])${ENTRY}${BETWEEN}${GUARANTEE}`, 'u');

// Letters of other scripts and variants that read as Latin ones. A short list of the likely ones, not all of Unicode.
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ғ: 'f', г: 'r', һ: 'h', і: 'i', ј: 'j', ӏ: 'l', о: 'o', р: 'p', ԛ: 'q', ѕ: 's', т: 't', у: 'y', х: 'x',
  α: 'a', ε: 'e', ι: 'i', ο: 'o', ρ: 'p', τ: 't', υ: 'u', ν: 'v', γ: 'y', ϲ: 'c',
  ո: 'n', ս: 'u', ց: 'g', օ: 'o',
  ı: 'i', ɪ: 'i', ɩ: 'i', ɑ: 'a', ɡ: 'g', ᴀ: 'a', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ꜰ: 'f', ɢ: 'g', ʟ: 'l', ɴ: 'n', ᴏ: 'o', ʀ: 'r', ᴛ: 't', ᴜ: 'u', ᴢ: 'z', ø: 'o', ł: 'l', đ: 'd', ƒ: 'f',
  '0': 'o', '1': 'i',
};

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '\u00ad', zwj: '\u200d', zwnj: '\u200c' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e: string) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all;
    const code = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** Without HTML tags and Markdown marks: a block tag separates words, anything else inside a word does not. */
const stripMarkup = (s: string): string => s
  .replace(/<\/?(?:p|br|div|li|ul|ol|h[1-6]|tr|td|table|section|article|blockquote)\b[^<>]*>/gi, ' ')
  .replace(/<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*_~`\\[\]]/g, '');

const fold = (s: string): string => [...s.normalize('NFKD').replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').toLowerCase()].map((c) => LOOK_ALIKES[c] ?? c).join('');

/** The forms of a text that are matched. `joined` ones only match at the start of a word ("Visa-credit" is no claim). */
function formsOf(text: string): { plain: string[]; joined: string[] } {
  const decoded = decodeEntities(text);
  const plain = [...new Set([fold(decoded), fold(stripMarkup(decoded))])];
  const joined = plain.map((s) => s
    // off-icial, offi-<newline>cial
    .replace(/(?<=\p{L})[\p{Pd}\u00b7\u2022\u2212_]+\s*(?=\p{L})/gu, '')
    // o f f i c i a l
    .replace(/(?<!\p{L})(?:\p{L}[\s.\p{Pd}_·]+){3,}\p{L}(?!\p{L})/gu, (run) => run.replace(/[^\p{L}]/gu, '')));
  return { plain, joined };
}

/** The claim word `text` uses without the claim being allowed, or null. */
export function findClaimWord(text: string, allowed: AllowedClaims, opts: ClaimOptions = {}): string | null {
  const { plain, joined } = formsOf(text);
  for (const { kind, word, stem } of WORDS) {
    if (allowed.has(kind)) continue;
    const anywhere = new RegExp(stem, 'u');
    const atStart = new RegExp(`(?<!\\p{L})(?:un)?${stem}`, 'u');
    if (!plain.some((s) => anywhere.test(s)) && !joined.some((s) => atStart.test(s))) continue;
    if (opts.legal && kind === 'guaranteed_entry' && ![...plain, ...joined].some((s) => ENTRY_GUARANTEE.test(s))) continue;
    return word;
  }
  return null;
}

export const makesUnapprovedClaim = (text: string, allowed: AllowedClaims, opts: ClaimOptions = {}): boolean => findClaimWord(text, allowed, opts) !== null;

/** Every text inside a stored value: a string, a localised object, a list of days, facts or options. */
export function textsOf(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).flatMap(textsOf);
  return [];
}

export function claimWordIn(value: unknown, allowed: AllowedClaims, opts: ClaimOptions = {}): string | null {
  for (const s of textsOf(value)) {
    const word = findClaimWord(s, allowed, opts);
    if (word) return word;
  }
  return null;
}

/** The registered fields of one record that use a word they may not (publish checks and the report). */
export function claimsIn(model: ClaimModel, row: Record<string, unknown>, allowed: AllowedClaims, opts: ClaimOptions = {}): Array<{ field: string; word: string }> {
  return CLAIM_TEXT_FIELDS[model].flatMap((field) => {
    const word = claimWordIn(row[field], allowed, opts);
    return word ? [{ field: `${model}.${field}`, word }] : [];
  });
}

export const claimTextRefused = (field: string, word: string, code = 'claim_text') =>
  unprocessable(code, 'This text uses a claim word that is not switched on here. Remove it, or switch the claim on for the race.', { field, word });

/**
 * Throws 422 naming the field and the word when a registered field of `data` uses a claim that is not allowed. With
 * `previous`, only the values that change are checked, so an older record can be corrected field by field.
 */
export function assertClaimFree(
  model: ClaimModel, data: object, allowed: AllowedClaims,
  opts: ClaimOptions & { previous?: object | null; code?: string } = {},
): void {
  const next = data as Record<string, unknown>;
  const before = opts.previous as Record<string, unknown> | null | undefined;
  for (const field of CLAIM_TEXT_FIELDS[model]) {
    if (next[field] === undefined || (before && isDeepStrictEqual(before[field], next[field]))) continue;
    const word = claimWordIn(next[field], allowed, opts);
    if (word) throw claimTextRefused(`${model}.${field}`, word, opts.code);
  }
}

/**
 * The localised text for a public answer: only the site's languages (the vocabulary is English and Spanish), and none that
 * uses a claim that is not allowed.
 */
export function withoutClaims(v: unknown, allowed: AllowedClaims): Record<string, string> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => isSiteLocale(e[0]) && typeof e[1] === 'string' && !makesUnapprovedClaim(e[1], allowed)));
}

/** A name a page cannot do without: the neutral `fallback` stands in when the English one had to be left out. */
export function publicName(v: unknown, allowed: AllowedClaims, fallback: string): Record<string, string> {
  const out = withoutClaims(v, allowed);
  return out['en-AU'] ? out : { ...out, 'en-AU': fallback };
}

/** A plain string for a public answer, or `fallback` when it uses a claim that is not allowed. */
export const publicString = (s: string, allowed: AllowedClaims, fallback = '', opts: ClaimOptions = {}): string => (makesUnapprovedClaim(s, allowed, opts) ? fallback : s);

export const FALLBACK_NAMES = { race: 'Race', package: 'Travel package', hotel: 'Hotel', room: 'Room', extra: 'Extra', distance: 'Race distance' } as const;
