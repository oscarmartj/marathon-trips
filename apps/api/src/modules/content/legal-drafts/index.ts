import { business } from '@mt/shared';
import { complaintsDraft } from './complaints';
import { privacyDraft } from './privacy';
import type { LegalDraft } from './support';
import { termsDraft } from './terms';

export { complaintsDraft, privacyDraft, termsDraft };
export { MARKERS, formatEffectiveDate, pendingMarkers, toConfirm, type LegalDraft } from './support';
export { LegalDraftError, createLegalDrafts, type LegalDraftOutcome } from './create-drafts';

/** The three legal drafts (tasks 12.3 and 12.5), built from the single set of business details and the date they take effect. */
export const legalDrafts = (effectiveDate: string): LegalDraft[] => [termsDraft(business, effectiveDate), privacyDraft(business, effectiveDate), complaintsDraft(business, effectiveDate)];
