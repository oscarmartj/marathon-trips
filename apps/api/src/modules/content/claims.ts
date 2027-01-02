import { NO_CLAIMS, assertClaimFree, isLegalAddress, type ClaimModel } from '../../platform/claims';
import { raceAllowed } from '../catalogue';
import type { KindSpec } from './kinds';
import type { Tx } from './support';

const MODELS: Record<KindSpec['model'], ClaimModel> = {
  contentPage: 'ContentPage', contentGuide: 'ContentGuide', contentFaq: 'ContentFaq', contentBanner: 'ContentBanner', contentMenuItem: 'ContentMenuItem', mediaAsset: 'MediaAsset',
};

/**
 * Task 22.5: claim words in content. A race guide follows its race's claims; everything else belongs to no race. A page on
 * a legal address is what a customer accepts: it is never refused (the report lists it). With `previous`, `content` holds
 * the changes and only what changes is checked, unless the page is leaving a legal address.
 */
export async function assertContentClaims(tx: Tx, spec: KindSpec, content: Record<string, unknown>, previous?: Record<string, unknown>): Promise<void> {
  const next = { ...previous, ...content };
  const page = spec.model === 'contentPage';
  if (page && isLegalAddress(next.slug)) return;
  const leavingLegal = page && previous !== undefined && isLegalAddress(previous.slug);
  const allowed = spec.model === 'contentGuide' ? await raceAllowed(tx, next.raceId as string) : NO_CLAIMS;
  assertClaimFree(MODELS[spec.model], leavingLegal ? next : content, allowed, { previous: leavingLegal ? null : previous });
}
