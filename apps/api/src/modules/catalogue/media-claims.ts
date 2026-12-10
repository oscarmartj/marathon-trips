import { isSiteLocale, type ClaimKind } from '@mt/shared';
import { unprocessable } from '../../platform/http/api-error';

/**
 * Task 15.2a (plan 15.2, section 8): captions, credits, alt text and video titles must not claim a partnership,
 * accreditation or guaranteed entry unless that claim is switched on for the race. The same vocabulary the web and legal
 * text tests forbid. Checked on write (422 media_claim_text) and again on read, because a claim can be switched off later.
 */
// The vocabulary of the web tests (apps/web/src/lib/i18n-parity.test.ts, card-page.test.ts), English and Spanish:
// /official|accredit|guarantee/i and /oficial|acreditad|garantiz|garantía/i. Every language value of every text is checked.
// "official/oficial…" is allowed only with official_partner on; "accredit/acredit…" only with accredited_agent on;
// "guarantee/garantiz/garantía…" never, because guaranteed_entry is not a race-level claim (it depends on confirmed stock
// and is reported per package).
const CLAIM_PATTERNS: ReadonlyArray<[ClaimKind | null, RegExp]> = [
  ['official_partner', /official|oficial/i],
  ['accredited_agent', /accredit|acredit/i],
  [null, /guarantee|garantiz|garant[íi]a/i],
];

/** The race's switched-on claims that media text may repeat (never guaranteed_entry). */
export function enabledMediaClaims(claims: ReadonlyArray<{ kind: string }>): Set<string> {
  return new Set(claims.map((c) => c.kind).filter((k) => k !== 'guaranteed_entry'));
}

/** Whether `text` makes a claim the race does not have switched on. */
export function makesUnapprovedClaim(text: string, enabled: ReadonlySet<string>): boolean {
  // Task 15.2c (15.2a review): one Unicode form before matching, so a decomposed "garantía" (i + U+0301) is caught too.
  const nfc = text.normalize('NFC');
  return CLAIM_PATTERNS.some(([kind, re]) => re.test(nfc) && (kind === null || !enabled.has(kind)));
}

const valuesOf = (v: unknown): string[] => {
  if (typeof v === 'string') return [v];
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).filter((x): x is string => typeof x === 'string');
  return [];
};

/** Throws 422 media_claim_text when any of the given texts (strings or localised objects) makes an unapproved claim. */
export function assertNoClaimText(enabled: ReadonlySet<string>, ...texts: unknown[]): void {
  for (const t of texts) {
    if (valuesOf(t).some((s) => makesUnapprovedClaim(s, enabled))) {
      throw unprocessable('media_claim_text', 'Captions, credits, alt text and video titles cannot claim a partnership, accreditation or guaranteed entry that this race does not have switched on');
    }
  }
}

/**
 * The localised text without any language whose text fails the check (read side). Task 15.2c (15.2a review): only the
 * site's languages (SITE_LOCALES) are kept, because the vocabulary above is English and Spanish only; text stored in any
 * other language (written before the write-side rule, or by hand) never reaches the public JSON.
 */
export function withoutClaims(v: unknown, enabled: ReadonlySet<string>): Record<string, string> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => isSiteLocale(e[0]) && typeof e[1] === 'string' && !makesUnapprovedClaim(e[1], enabled)));
}

/**
 * Task 17.2: the same check for the race story (challenge facts, "know before you go", itinerary), with its own code so the
 * panel can say which texts are meant. Throws 422 story_claim_text.
 */
export function assertNoStoryClaimText(enabled: ReadonlySet<string>, ...texts: unknown[]): void {
  for (const t of texts) {
    if (valuesOf(t).some((s) => makesUnapprovedClaim(s, enabled))) {
      throw unprocessable('story_claim_text', 'The race story cannot claim a partnership, accreditation or guaranteed entry that this race does not have switched on');
    }
  }
}

/**
 * Task 17.3: the same check for the names and descriptions of race collections. A collection belongs to no race, so no claim
 * is ever switched on for it: words such as official, accredited and guaranteed are refused. Throws 422 collection_claim_text.
 */
export function assertNoCollectionClaimText(...texts: unknown[]): void {
  const none: ReadonlySet<string> = new Set();
  for (const t of texts) {
    if (valuesOf(t).some((s) => makesUnapprovedClaim(s, none))) {
      throw unprocessable('collection_claim_text', 'A collection name or description cannot claim a partnership, accreditation or guaranteed entry');
    }
  }
}
