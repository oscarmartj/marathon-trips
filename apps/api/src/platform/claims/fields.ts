/**
 * Every free-text column that reaches a public page or a customer email (task 22.5). The write check, the publish check and
 * the report read this list; test/conventions/public-text-fields.test.ts fails for a text column that is neither here nor
 * declared there as not public. Which claims a row may use:
 *  - race: its race's official partner and accredited agent claims (never "guaranteed": there is no race badge for it);
 *  - package: those of its race, plus guaranteed entry where the package's badge shows;
 *  - none: the text belongs to no race, so no claim is ever allowed (legal pages: see claim-text.ts).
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
