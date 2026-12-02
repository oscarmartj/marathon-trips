import { business } from '@mt/shared';
import { complaintsDraft } from './complaints';
import { privacyDraft } from './privacy';
import type { LegalDraft } from './support';
import { termsDraft } from './terms';

export { complaintsDraft, privacyDraft, termsDraft };
export { MARKERS, pendingMarkers, toConfirm, type LegalDraft } from './support';
export { LegalDraftError, createLegalDrafts, type LegalDraftOutcome } from './create-drafts';

/** The three legal drafts (task 12.3), built from the single set of business details. */
export const legalDrafts = (): LegalDraft[] => [termsDraft(business), privacyDraft(business), complaintsDraft(business)];
