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
  /** Only printed when the business details lack an email or a phone number. */
  contact: 'contact email address and phone number',
  processors: 'names and locations of the service providers that host our website, send our emails, process payments and store our backups',
  retention: 'how long financial and booking records must be kept under tax and other laws (ask the accountant)',
  customFields: 'which extra questions we ask in bookings and customer records, and what our staff notes may contain',
  draftNotice: 'draft pending legal review: delete this note once the text has been reviewed and confirmed',
  responseTimes: 'response times: confirm them, and keep them equal to the complaint deadlines set in the panel',
} as const;

/**
 * How to reach the business: email and phone when the business details have them (a missing one prints the contact
 * marker instead of both), and the postal address always.
 */
export function contactSentence(b: BusinessDetails): string {
  if (!b.contactEmail || !b.contactPhone) return `You can contact us by email or phone ${toConfirm(MARKERS.contact)}, or by post at ${businessAddress(b)}.`;
  return `You can contact us by email at ${b.contactEmail}, by phone on ${b.contactPhone}, or by post at ${businessAddress(b)}.`;
}

/**
 * The date a document takes effect, in the long Australian form, such as "3 December 2026", in Brisbane time. The
 * drafts never read the clock: the command passes this in, and tests pass a fixed date.
 */
export function formatEffectiveDate(now: Date): string {
  return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Brisbane' }).format(now);
}

/** The business identity line every document opens with. */
export function identitySentence(b: BusinessDetails): string {
  return `${b.tradingName} is the trading name of ${b.legalName}, a ${b.structure} based in Queensland, Australia (ABN ${b.abn}), of ${businessAddress(b)}. In this document, "${b.tradingName}", "we", "us" and "our" mean that business.`;
}

export const joinParagraphs = (paragraphs: readonly string[]): string => paragraphs.join('\n\n');
