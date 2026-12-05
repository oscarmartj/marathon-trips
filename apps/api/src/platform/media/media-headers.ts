/**
 * Task 15.2a (plan 15.2, section 1): the response headers of every public media file. One table, used by the API's
 * development route and checked against deploy/Caddyfile by a test, so both servers answer the same way.
 */
export const MEDIA_CONTENT_TYPES: Readonly<Record<string, string>> = { webp: 'image/webp', jpg: 'image/jpeg' };

export const MEDIA_HEADERS: Readonly<Record<string, string>> = {
  // Keys are never reused (a new upload or focal point writes new keys), so a file never changes.
  'Cache-Control': 'public, max-age=31536000, immutable',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-site',
};

/** A public media path, `media/<asset uuid>/<32 hex>-<kind>-<width>.<webp|jpg>`; anything else is not a media file. */
export const PUBLIC_MEDIA_KEY = /^media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{32}-(full|hero|card|og)-[0-9]{1,5}\.(webp|jpg)$/;
