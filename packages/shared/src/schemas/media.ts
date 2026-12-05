import { z } from 'zod';
import { localisedTextSchema, optionalLocalisedTextSchema, versionSchema } from './catalogue';
import { isSiteLocale } from '../locales';

// Task 15.2a (plan docs/plans/15.2-race-media.md): race images and videos. Request bodies for the panel, and the shapes the
// public API returns for 15.2c.

/** Section 2.2: the largest image upload (bytes). The API, the web proxy and Caddy (21 MB, with headers) use the same. */
export const MEDIA_MAX_BYTES = 20 * 1024 * 1024;
export const MEDIA_ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const;
/** Section 4: gallery items per race. */
export const MAX_GALLERY_ITEMS = 24;
export const IMAGE_LICENCES = ['own', 'permission', 'creative_commons', 'other'] as const;
export const VIDEO_PROVIDERS = ['youtube', 'vimeo'] as const;
export type VideoProviderName = (typeof VIDEO_PROVIDERS)[number];

/**
 * Task 15.2c (15.2a review): captions and video titles take only the site's languages (SITE_LOCALES). The claim check
 * knows English and Spanish words only, so text in another language could slip a claim past it.
 */
const siteLocalesOnly = (v: Record<string, string>) => Object.keys(v).every(isSiteLocale);
const SITE_LOCALES_ONLY = { message: 'Only the site languages are accepted' };
const mediaText = (max: number) => localisedTextSchema(max).refine(siteLocalesOnly, SITE_LOCALES_ONLY);
const optionalMediaText = (max: number) => optionalLocalisedTextSchema(max).refine(siteLocalesOnly, SITE_LOCALES_ONLY);

const isControl = (c: string) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f;
const noControl = (max: number) => z.string().max(max).refine((s) => ![...s].some(isControl), { message: 'No control characters' });
const httpsUrl = z.string().trim().max(500).url().refine((s) => s.startsWith('https://'), { message: 'Must be an https:// address' });

/** The panel's details form (section 7): what the image shows, who owns it, and the rights confirmation. */
export const updateImageDetailsSchema = z.strictObject({
  version: versionSchema,
  altText: noControl(500).optional(),
  decorative: z.boolean().optional(),
  credit: noControl(200).optional(),
  licence: z.enum(IMAGE_LICENCES).nullable().optional(),
  licenceUrl: httpsUrl.nullable().optional(),
  rightsConfirmed: z.boolean().optional(),
});

export const imageFocusSchema = z.strictObject({
  version: versionSchema,
  focusXBp: z.number().int().min(0).max(10_000),
  focusYBp: z.number().int().min(0).max(10_000),
});

/** Main image: an approved image of the race (with its version), or null to remove it. `version` is the race's. */
export const setMainImageSchema = z.union([
  z.strictObject({ imageId: z.uuid(), imageVersion: versionSchema, version: versionSchema }),
  z.strictObject({ imageId: z.null(), version: versionSchema }),
]);

export const addGalleryImageSchema = z.strictObject({ imageId: z.uuid(), imageVersion: versionSchema, caption: optionalMediaText(300).optional() });

export const addGalleryVideoSchema = z.strictObject({
  url: z.string().trim().min(1).max(500),
  title: mediaText(200),
  hasCaptions: z.boolean().default(false),
  transcriptUrl: httpsUrl.nullable().optional(),
  posterImageId: z.uuid().nullable().optional(),
  caption: optionalMediaText(300).optional(),
});

export const updateGalleryItemSchema = z.strictObject({
  version: versionSchema,
  caption: optionalMediaText(300).optional(),
  title: mediaText(200).optional(),
  hasCaptions: z.boolean().optional(),
  transcriptUrl: httpsUrl.nullable().optional(),
  posterImageId: z.uuid().nullable().optional(),
});

export const reorderGallerySchema = z.strictObject({
  items: z.array(z.strictObject({ id: z.uuid(), version: versionSchema })).min(1).max(MAX_GALLERY_ITEMS),
});

export const videoUrlSchema = z.strictObject({ url: z.string().trim().min(1).max(500) });

export const takedownSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });

// ---- Public shapes (section 6) ----

export interface PublicImageSource {
  url: string;
  width: number;
  height: number;
}

/** An approved image as the website receives it: addresses are paths built from PUBLIC_MEDIA_BASE_URL (keys only are stored). */
export interface PublicImage {
  alt: string;
  width: number;
  height: number;
  /** Empty when none, or when it would make a claim the race does not have switched on. */
  credit: string;
  licenceUrl: string | null;
  sources: { card: PublicImageSource[]; hero: PublicImageSource[]; full: PublicImageSource[]; og: PublicImageSource };
}

export interface PublicImageItem {
  kind: 'image';
  id: string;
  image: PublicImage;
  caption: Record<string, string>;
}

export interface PublicVideoItem {
  kind: 'video';
  id: string;
  provider: VideoProviderName;
  videoId: string;
  /** Vimeo only: the code of an unlisted video, part of its embed address. */
  unlistedCode: string | null;
  title: Record<string, string>;
  hasCaptions: boolean;
  transcriptUrl: string | null;
  poster: PublicImage | null;
  caption: Record<string, string>;
}

export type PublicGalleryItem = PublicImageItem | PublicVideoItem;
