import { makesUnapprovedClaim as uses, textsOf, claimTextRefused, claimWordIn, withoutClaims as without, type AllowedClaims } from '../../platform/claims';
import { raceClaimsAllowed } from './claims';

/**
 * Task 15.2a: captions, credits, alt text and video titles belong to a race, so "guaranteed" is never theirs to say,
 * whatever they are given. The vocabulary and the matching are the shared rule (platform/claims, task 22.5).
 */
export const enabledMediaClaims = (claims: ReadonlyArray<{ kind: string }>): AllowedClaims => raceClaimsAllowed(claims);
const raceLevel = (enabled: AllowedClaims): AllowedClaims => new Set([...enabled].filter((k) => k !== 'guaranteed_entry'));
export const makesUnapprovedClaim = (text: string, enabled: AllowedClaims): boolean => uses(text, raceLevel(enabled));
export const withoutClaims = (v: unknown, enabled: AllowedClaims): Record<string, string> => without(v, raceLevel(enabled));
export function assertNoClaimText(enabled: AllowedClaims, ...texts: unknown[]): void {
  const word = claimWordIn(texts.flatMap(textsOf), raceLevel(enabled));
  if (word) throw claimTextRefused('RaceMediaItem.caption', word, 'media_claim_text');
}
