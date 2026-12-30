import { NO_CLAIMS, assertClaimFree, type ClaimModel } from '../../platform/claims';
import { raceAllowed } from '../catalogue';
import type { KindSpec } from './kinds';
import type { Tx } from './support';

const MODELS: Record<KindSpec['model'], ClaimModel> = {
  contentPage: 'ContentPage', contentGuide: 'ContentGuide', contentFaq: 'ContentFaq', contentBanner: 'ContentBanner', contentMenuItem: 'ContentMenuItem', mediaAsset: 'MediaAsset',
};

/**
 * Task 22.5: claim words in content. A race guide follows its race's claims; everything else belongs to no race. A legal
 * page is what a customer accepts: it is never refused (the report lists it). With `previous`, only what changes is checked.
 */
export async function assertContentClaims(tx: Tx, spec: KindSpec, data: Record<string, unknown>, previous?: Record<string, unknown>): Promise<void> {
  const row = previous ?? data;
  if (row.kind === 'legal') return;
  const allowed = spec.model === 'contentGuide' ? await raceAllowed(tx, row.raceId as string) : NO_CLAIMS;
  assertClaimFree(MODELS[spec.model], data, allowed, { previous: data === previous ? null : previous });
}
