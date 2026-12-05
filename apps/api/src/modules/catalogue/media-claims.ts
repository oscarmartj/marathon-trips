import type { ClaimKind } from '@mt/shared';
import { unprocessable } from '../../platform/http/api-error';

/**
 * Task 15.2a (plan 15.2, section 8): captions, credits, alt text and video titles must not claim a partnership,
 * accreditation or guaranteed entry unless that claim is switched on for the race. The same vocabulary the web and legal
 * text tests forbid. Checked on write (422 media_claim_text) and again on read, because a claim can be switched off later.
 */
const CLAIM_PATTERNS: ReadonlyArray<[ClaimKind, RegExp]> = [
  ['accredited_agent', /accredit/i],
  ['official_partner', /official\s+(tour\s+)?(operator|partner|agent|travel)/i],
  ['guaranteed_entry', /guarantee(d|s)?\s+(an?\s+)?(race\s+)?(entry|entries|place|places|start|bib)/i],
];

/** Whether `text` makes a claim the race does not have switched on. */
export function makesUnapprovedClaim(text: string, enabled: ReadonlySet<string>): boolean {
  return CLAIM_PATTERNS.some(([kind, re]) => re.test(text) && !enabled.has(kind));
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

/** The localised text without any language whose text fails the check (read side). */
export function withoutClaims(v: unknown, enabled: ReadonlySet<string>): Record<string, string> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && !makesUnapprovedClaim(e[1], enabled)));
}
