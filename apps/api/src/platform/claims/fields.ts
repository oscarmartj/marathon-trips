import { LEGAL_PAGE_SLUGS } from '@mt/shared';
/**
 * Every free-text column that reaches a public page or a customer email (task 22.5). The write check, the publish check and
 * the report read this list; test/conventions/public-text-fields.test.ts fails for a text column that is neither here nor
 * declared there as not public. Which claims a row may use:
 *  - race: its race's official partner and accredited agent claims (never "guaranteed": there is no race badge for it);
 *  - package: those of its race, plus guaranteed entry where the package's badge shows;
 *  - none: the text belongs to no race, so no claim is ever allowed.
 * Texts the customer accepts (cancellation policy, legal pages) are only reported: never refused, changed or left out.
 */
export const CLAIM_TEXT_FIELDS = {
  Race: ['slug', 'name', 'city', 'summary', 'seo', 'customFields', 'challengeFacts', 'knowBeforeYouGo'],
  RaceDistance: ['name'],
  RaceEdition: ['notes', 'itinerary'],
  Package: ['slug', 'name', 'includes', 'excludes', 'seo', 'customFields'],
  Hotel: ['name', 'address', 'city', 'description'],
  RoomOption: ['name'],
  RaceExtra: ['name', 'description'],
  Extra: ['name', 'description', 'schedule'],
  RaceMediaItem: ['videoTitle', 'caption'],
  ImageAsset: ['altText', 'credit'],
  RaceCollection: ['slug', 'name', 'description'],
  ContentPage: ['slug', 'title', 'intro', 'body', 'seoTitle', 'seoDescription'],
  ContentGuide: ['course', 'climate', 'entry', 'travelTips', 'seoTitle', 'seoDescription'],
  ContentFaq: ['category', 'question', 'answer'],
  ContentBanner: ['message', 'linkLabel'],
  ContentMenuItem: ['label'],
  MediaAsset: ['altText', 'credit'],
  MessageTemplate: ['subject', 'body'],
  CancellationPolicy: ['description'],
  PaymentMethodConfig: ['instructions'],
  CustomFieldDefinition: ['label', 'options'],
} as const;

export type ClaimModel = keyof typeof CLAIM_TEXT_FIELDS;

const RACE_SCOPE = new Set<string>(['Race', 'RaceDistance', 'RaceEdition', 'RaceExtra', 'Extra', 'RaceMediaItem', 'ImageAsset', 'ContentGuide']);
const PACKAGE_SCOPE = new Set<string>(['Package', 'RoomOption', 'Extra.schedule']);

/** The claim that would allow a word of this kind in `Model.field`, or undefined when no flag can. */
export function claimOffered(field: string, kind: string): string | undefined {
  const model = field.split('.')[0]!;
  if (PACKAGE_SCOPE.has(field) || PACKAGE_SCOPE.has(model)) return kind;
  return RACE_SCOPE.has(model) && kind !== 'guaranteed_entry' ? kind : undefined;
}

/** A content page is legal by its address, decided here: the `kind` its writer chose is not enough. */
export const isLegalAddress = (slug: unknown): boolean => (LEGAL_PAGE_SLUGS as readonly unknown[]).includes(slug);
