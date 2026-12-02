import { type BusinessDetails, businessAddress } from '@mt/shared';

/**
 * Shared pieces of the legal drafts (task 12.3, plan docs/plans/12.3-legal-pages.md). The drafts are plain text: one
 * paragraph per entry, joined by a blank line, because the web renders each paragraph as a <p> and nothing as HTML or
 * Markdown. Headings are short numbered paragraphs.
 */
export interface LegalDraft {
  slug: 'terms' | 'privacy' | 'complaints';
  title: string;
  intro: string;
  body: string;
  seoTitle: string;
  seoDescription: string;
}

/** A gap the text cannot fill: visible in the draft, never invented. Oscar replaces each one before publishing. */
export const toConfirm = (what: string): string => `[TO CONFIRM: ${what}]`;

/** Every marker left in a text, in order, without repeats. */
export function pendingMarkers(text: string): string[] {
  return [...new Set([...text.matchAll(/\[TO CONFIRM: ([^\]]+)\]/g)].map((m) => m[1]!))];
}

export const MARKERS = {
  contact: 'contact email address and phone number',
  effectiveDate: 'date this document takes effect (set it when you publish)',
  processors: 'names and locations of the service providers that host our website, send our emails, process payments and store our backups',
  retention: 'how long financial and booking records must be kept under tax and other laws (ask the accountant)',
  customFields: 'which extra questions we ask in bookings and customer records, and what our staff notes may contain',
  draftNotice: 'draft pending legal review: delete this note once the text has been reviewed and confirmed',
  responseTimes: 'response times: confirm them, and keep them equal to the complaint deadlines set in the panel',
} as const;

/** How to reach the business: the address always, the email when Oscar has given one. */
export function contactSentence(b: BusinessDetails): string {
  const email = b.contactEmail ? `by email at ${b.contactEmail}` : `by email or phone ${toConfirm(MARKERS.contact)}`;
  return `You can contact us ${email}, or by post at ${businessAddress(b)}.`;
}

/** The business identity line every document opens with. */
export function identitySentence(b: BusinessDetails): string {
  return `${b.tradingName} is the trading name of ${b.legalName}, a ${b.structure} based in Queensland, Australia (ABN ${b.abn}), of ${businessAddress(b)}. In this document, "${b.tradingName}", "we", "us" and "our" mean that business.`;
}

export const joinParagraphs = (paragraphs: readonly string[]): string => paragraphs.join('\n\n');
