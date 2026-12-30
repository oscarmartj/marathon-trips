import { isDeepStrictEqual } from 'node:util';
import { isSiteLocale } from '@mt/shared';
import { unprocessable } from '../http/api-error';
import { CLAIM_TEXT_FIELDS, claimOffered, type ClaimModel } from './fields';

/**
 * The one rule about claim words in public text (task 22.5, plan docs/plans/22.5-catalogue-claims.md). A text may only say
 * "official", "accredited" or "guaranteed" (or the Spanish words) when the claim behind it is switched on for what it
 * describes. The words are refused outright: no sentence is interpreted. Matching runs on a normalised copy; the stored
 * text is never changed.
 */
export type AllowedClaims = ReadonlySet<string>;
export const NO_CLAIMS: AllowedClaims = new Set<string>();

/**
 * `legal`: a text the customer accepts (legal pages, cancellation policy). It is never refused or left out; the option is
 * for the report, where the statutory "consumer guarantee" is not listed and only a guarantee about an entry is.
 */
export interface ClaimOptions { legal?: boolean }

/** The claim a word needs, and the fixed word an error names (never a value from the request). */
interface Word { kind: string; word: string; stem?: string; near?: readonly string[] }

/** The expressions are built once, when the module loads. */
const compile = (words: readonly Word[]) => words.map(({ kind, word, stem, near }) => ({
  kind, word,
  near: near?.map((source) => new RegExp(source, 'u')),
  plain: stem ? new RegExp(stem, 'u') : null,
  joined: stem ? new RegExp(`(?<!\\p{L})(?:un)?${stem}`, 'u') : null,
}));

const ENTRY = '(?:entry|entries|place|places|spot|spots|start|bib|bibs|entrada|entradas|dorsal|dorsales|plaza|plazas|inscripcion|inscripciones)';
const GUARANTEE = '(?:guarant|garant)[a-z]*';
const BETWEEN = '(?:[^a-z.!?;]+[a-z]+){0,2}[^a-z.!?;]+';
/** A guarantee about a place in the race, either way round: "guaranteed entry", "your entry is guaranteed". */
const ENTRY_GUARANTEE = new RegExp(`${GUARANTEE}${BETWEEN}${ENTRY}(?![a-z])|(?<![a-z])${ENTRY}${BETWEEN}${GUARANTEE}`, 'u');

const GAP = '[^\\p{L}.!?;]+';
const whole = (group: string) => `(?<!\\p{L})(?:${group})(?!\\p{L})`;
// Softer words for a guarantee count only beside an entry ("start" is left out: "confirmed start time").
const PLACE = whole('entry|entries|place|places|spot|spots|bib|bibs|entrada|entradas|dorsal|dorsales|plaza|plazas|inscripcion|inscripciones');
const LINK = `(?:(?:is|are|has|have|been|was|your|the|a|an|race|marathon|esta|queda|tu|su|la|el)${GAP}){0,3}`;
const besidePlace = (adjective: string): string[] => [`${whole(adjective)}${GAP}${LINK}${PLACE}`, `${PLACE}${GAP}${LINK}${whole(adjective)}`];
// Words of authority count only beside a seller or partner ("certified course" says nothing about the agency).
const SELLER = whole('operator|operators|agent|agents|agency|agencies|partner|partners|reseller|seller|operador|operadora|operadores|agente|agentes|agencia|agencias|socio|socios|distribuidor');
const OPERATOR = whole('operator|operators');
const FEW = `${GAP}(?:\\p{L}+${GAP}){0,2}`;
const besideSeller = (adjective: string, seller = SELLER): string[] => [`${whole(adjective)}${FEW}${seller}`, `${seller}${FEW}${whole(adjective)}`];
const BY_THE_RACE = `${whole('endorsed')}${GAP}by${GAP}(?:the${GAP})?${whole('race|organiser|organisers|organizer|organizers|event|marathon')}`;
const POR_LA_CARRERA = `${whole('avalad[oa]s?')}${GAP}por${GAP}(?:(?:la|el|los|las)${GAP})?${whole('carrera|organizacion|organizador|organizadores|evento|maraton')}`;
// Spaces or hyphens only: the adjective and the noun stand side by side.
const NEXT = '[\\s\\p{Pd}]+';
// "confirmed" is normal agency wording ("your place is confirmed once we..."): only the noun phrase is a claim. Only these
// words about the race may sit inside it ("confirmed 2027 race entry"); anything else ("confirmed if places remain") is a
// sentence about something else. A year is matched as folded text, where 0 reads as o and 1 as i.
const RACE_WORD = whole('race|marathon|half|ultra|trail|run|event|[0-9oi]{4}|carrera|maraton|media|medio|prueba');
const RACE_WORDS = `(?:${RACE_WORD}${NEXT})`;
const before = (adjective: string): string => `${whole(adjective)}${NEXT}${RACE_WORDS}{0,4}${PLACE}(?!${NEXT}lists?(?!\\p{L}))`;
const CONFIRMED_PLACE = before('confirmed');
const CONFIRMADA_PLAZA = before('confirmad[oa]s?');
// Spanish puts the race after the noun: "plaza de maratón confirmada".
const OF_THE_RACE = `(?:(?:de|del)${NEXT}(?:(?:la|el)${NEXT})?${RACE_WORDS}{1,4})?`;
const PLAZA_CONFIRMADA = `${PLACE}${NEXT}${OF_THE_RACE}${whole('confirmad[oa]s?')}`;
// A secured place for bags, and a first place secured by a runner, say nothing about an entry.
const SECURED = [
  `${whole('secured')}${GAP}${LINK}${PLACE}(?!${NEXT}for${NEXT}(?:your${NEXT})?(?:bags?|luggage)(?!\\p{L}))`,
  `(?<!first${NEXT})${PLACE}${GAP}${LINK}${whole('secured')}`,
];
// "approved partner hotel" is a hotel's standing, not the agency's.
const NOT_HOTEL = `(?!${NEXT}hotels?(?!\\p{L}))`;

const WORDS = compile([
  { kind: 'official_partner', word: 'official', stem: 'official' },
  { kind: 'official_partner', word: 'oficial', stem: 'oficial' },
  { kind: 'official_partner', word: 'endorsed', near: [...besideSeller('endorsed'), BY_THE_RACE] },
  { kind: 'official_partner', word: 'avalado', near: [POR_LA_CARRERA] },
  { kind: 'accredited_agent', word: 'accredited', stem: 'accredit' },
  { kind: 'accredited_agent', word: 'acreditado', stem: 'acredit' },
  { kind: 'accredited_agent', word: 'authorised', near: besideSeller('authorised|authorized') },
  { kind: 'accredited_agent', word: 'approved', near: besideSeller('approved', `${SELLER}${NOT_HOTEL}`) },
  { kind: 'accredited_agent', word: 'certified', near: besideSeller(`certified(?!${NEXT}organic)`) },
  { kind: 'accredited_agent', word: 'licensed', near: besideSeller('licensed', OPERATOR) },
  { kind: 'accredited_agent', word: 'appointed', near: besideSeller('appointed', OPERATOR) },
  { kind: 'accredited_agent', word: 'autorizado', near: besideSeller('autorizad[oa]s?') },
  { kind: 'accredited_agent', word: 'homologado', near: besideSeller('homologad[oa]s?') },
  { kind: 'guaranteed_entry', word: 'guaranteed', stem: 'guarant(?:ee|y|i)' },
  { kind: 'guaranteed_entry', word: 'garantizado', stem: 'garant(?:iz|ic|ia)' },
  { kind: 'guaranteed_entry', word: 'assured', near: besidePlace('assured') },
  { kind: 'guaranteed_entry', word: 'secured', near: SECURED },
  { kind: 'guaranteed_entry', word: 'confirmed', near: [CONFIRMED_PLACE] },
  { kind: 'guaranteed_entry', word: 'asegurado', near: besidePlace('asegurad[oa]s?') },
  { kind: 'guaranteed_entry', word: 'confirmado', near: [PLAZA_CONFIRMADA, CONFIRMADA_PLAZA] },
]);

/** Exact words that say nothing about the agency: "race officials" are people. */
const PEOPLE = /(?<!\p{L})officials(?!\p{L})/gu;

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

export interface ClaimHit { word: string; kind: string }

/** The first claim `text` makes without it being allowed, or null. */
export function findClaim(text: string, allowed: AllowedClaims, opts: ClaimOptions = {}): ClaimHit | null {
  const forms = formsOf(text);
  const plain = forms.plain.map((s) => s.replace(PEOPLE, ' '));
  const joined = forms.joined.map((s) => s.replace(PEOPLE, ' '));
  const all = [...plain, ...joined];
  for (const { kind, word, near, plain: inPlain, joined: inJoined } of WORDS) {
    if (allowed.has(kind)) continue;
    const found = near
      ? near.some((re) => all.some((s) => re.test(s)))
      : plain.some((s) => inPlain!.test(s)) || joined.some((s) => inJoined!.test(s));
    if (!found) continue;
    if (opts.legal && kind === 'guaranteed_entry' && !near && !all.some((s) => ENTRY_GUARANTEE.test(s))) continue;
    return { word, kind };
  }
  return null;
}

export const findClaimWord = (text: string, allowed: AllowedClaims, opts: ClaimOptions = {}): string | null => findClaim(text, allowed, opts)?.word ?? null;

export const makesUnapprovedClaim = (text: string, allowed: AllowedClaims, opts: ClaimOptions = {}): boolean => findClaim(text, allowed, opts) !== null;

/** Every text inside a stored value: a string, a localised object, a list of days, facts or options. */
export function textsOf(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).flatMap(textsOf);
  return [];
}

export function claimIn(value: unknown, allowed: AllowedClaims, opts: ClaimOptions = {}): ClaimHit | null {
  for (const s of textsOf(value)) {
    const hit = findClaim(s, allowed, opts);
    if (hit) return hit;
  }
  return null;
}

/** The registered fields of one record that use a word they may not (publish checks and the report). */
export function claimsIn(model: ClaimModel, row: Record<string, unknown>, allowed: AllowedClaims, opts: ClaimOptions = {}): Array<ClaimHit & { field: string }> {
  return CLAIM_TEXT_FIELDS[model].flatMap((field) => {
    const hit = claimIn(row[field], allowed, opts);
    return hit ? [{ field: `${model}.${field}`, ...hit }] : [];
  });
}

/** `claim` is sent only when switching that claim on would allow the word in this field. */
export function claimTextRefused(field: string, hit: ClaimHit, code = 'claim_text') {
  const claim = claimOffered(field, hit.kind);
  return unprocessable(
    code,
    claim ? 'This text uses a claim word that is not switched on for this race. Remove it, or switch the claim on.' : 'This field can never use that claim word. Remove it.',
    { field, word: hit.word, ...(claim ? { claim } : {}) },
  );
}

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
    const hit = claimIn(next[field], allowed, opts);
    if (hit) throw claimTextRefused(`${model}.${field}`, hit, opts.code);
  }
}

/**
 * Plain text without the paragraphs (split at blank lines, as the website shows them) that make a claim. `omitted` numbers
 * them from 1. Unchanged when there is nothing to leave out.
 */
export function omitClaims(text: string, allowed: AllowedClaims): { text: string; omitted: Array<{ number: number; text: string }> } {
  const all = text.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
  const omitted = all.flatMap((p, i) => (makesUnapprovedClaim(p, allowed) ? [{ number: i + 1, text: p }] : []));
  if (omitted.length === 0) return { text, omitted };
  return { text: all.filter((p) => !makesUnapprovedClaim(p, allowed)).join('\n\n'), omitted };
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
