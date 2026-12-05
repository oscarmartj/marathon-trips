import type { PublicImage, PublicImageSource, PublicVideoItem } from '@mt/shared';
import { absoluteUrl } from './site';

/**
 * Task 15.2c (plan docs/plans/15.2c-public-media.md): helpers for the race images and videos the public catalogue API
 * returns. Nothing here fetches anything; addresses come from the API (images) or are rebuilt from provider + id (videos).
 */

/** `srcset` for a list of sources of one shape, smallest first. */
export const srcSet = (sources: readonly PublicImageSource[]): string => sources.map((s) => `${s.url} ${s.width}w`).join(', ');

/** The `src` fallback: the largest source no wider than `max`, else the smallest. */
export function fallbackSource(sources: readonly PublicImageSource[], max = 960): PublicImageSource | undefined {
  const sorted = [...sources].sort((a, b) => a.width - b.width);
  return sorted.filter((s) => s.width <= max).at(-1) ?? sorted[0];
}

/**
 * An absolute address for crawlers (Open Graph, Twitter, JSON-LD, sitemap). A path on this site gets `siteUrl()`; an
 * https address (PUBLIC_MEDIA_BASE_URL on object storage later) is kept; anything else is refused.
 */
export function absoluteMediaUrl(url: string): string | null {
  if (url.startsWith('/') && !url.startsWith('//')) return absoluteUrl(url);
  if (url.startsWith('https://')) return url;
  return null;
}

/** The share image of a race with a main image: the `og` derivative, absolute. Null keeps the drawn image. */
export function shareImageOf(image: PublicImage | null | undefined, fallbackAlt: string): { url: string; width: number; height: number; alt: string } | null {
  if (!image) return null;
  const url = absoluteMediaUrl(image.sources.og.url);
  return url ? { url, width: image.sources.og.width, height: image.sources.og.height, alt: image.alt || fallbackAlt } : null;
}

/** JSON-LD `image` of a race: the `og` image and the hero at up to 1600 wide, absolute. Empty without an image. */
export function structuredImagesOf(image: PublicImage | null | undefined): string[] {
  if (!image) return [];
  const hero = fallbackSource(image.sources.hero, 1600);
  return [...new Set([image.sources.og.url, ...(hero ? [hero.url] : [])].map(absoluteMediaUrl).filter((u): u is string => !!u))];
}

// ---- Video (plan 15.2, section 5): only YouTube (no-cookie host) and Vimeo (do-not-track), only from provider + id. ----

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{6,12}$/;
const VIMEO_HASH = /^[0-9a-f]{10}$/;

/** The two hosts a race page may frame: the page policy's `frame-src` lists exactly these. */
export const VIDEO_FRAME_ORIGINS = ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'] as const;

type VideoRef = Pick<PublicVideoItem, 'provider' | 'videoId' | 'unlistedCode'>;

const valid = (v: VideoRef): boolean =>
  (v.provider === 'youtube' && YOUTUBE_ID.test(v.videoId) && v.unlistedCode === null) ||
  (v.provider === 'vimeo' && VIMEO_ID.test(v.videoId) && (v.unlistedCode === null || VIMEO_HASH.test(v.unlistedCode)));

/**
 * The player address, built here from the stored parts only (the API checked them on write; checked again so a bad value
 * can never become a frame address). `autoplay=1`: the person already pressed play on our own button.
 */
export function videoEmbedUrl(v: VideoRef): string | null {
  if (!valid(v)) return null;
  if (v.provider === 'youtube') return `https://www.youtube-nocookie.com/embed/${v.videoId}?rel=0&autoplay=1`;
  return `https://player.vimeo.com/video/${v.videoId}?dnt=1${v.unlistedCode ? `&h=${v.unlistedCode}` : ''}&autoplay=1`;
}

/** The provider's own page, for the link shown without JavaScript (a link is not a request until it is followed). */
export function videoWatchUrl(v: VideoRef): string | null {
  if (!valid(v)) return null;
  if (v.provider === 'youtube') return `https://www.youtube.com/watch?v=${v.videoId}`;
  return `https://vimeo.com/${v.videoId}${v.unlistedCode ? `/${v.unlistedCode}` : ''}`;
}
