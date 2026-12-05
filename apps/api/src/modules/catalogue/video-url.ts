import { unprocessable } from '../../platform/http/api-error';

/**
 * Task 15.2a (plan 15.2, section 5): a pasted YouTube or Vimeo link becomes provider + id (+ Vimeo's unlisted code). Only
 * those are stored, never the URL or any HTML; the website builds the embed address from them. Anything that is not
 * exactly one of the listed forms is refused (422 video_url_unsupported).
 */
export interface ParsedVideo {
  provider: 'youtube' | 'vimeo';
  videoId: string;
  unlistedCode: string | null;
}

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com']);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{6,12}$/;
const VIMEO_HASH = /^[0-9a-f]{10}$/;

const refuse = () => unprocessable('video_url_unsupported', 'Paste a YouTube or Vimeo video link');

export function parseVideoUrl(raw: string): ParsedVideo {
  const input = raw.trim();
  // The authority as typed: no user name, no password and no port, even the default one (URL would hide :443).
  const authority = /^https:\/\/([^/?#]*)/i.exec(input)?.[1];
  if (authority === undefined || authority.includes('@') || authority.includes(':')) throw refuse();
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw refuse();
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw refuse();
  // URL lower-cases the host and turns lookalike letters into punycode (xn--), which matches nothing below.
  const host = url.hostname;
  const parts = url.pathname.split('/').slice(1);
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop(); // one trailing slash
  const youtube = (id: string | undefined | null): ParsedVideo => {
    if (!id || !YOUTUBE_ID.test(id)) throw refuse();
    return { provider: 'youtube', videoId: id, unlistedCode: null };
  };
  if (host === 'youtu.be') {
    if (parts.length !== 1) throw refuse();
    return youtube(parts[0]);
  }
  if (YOUTUBE_HOSTS.has(host)) {
    const nocookie = host.endsWith('youtube-nocookie.com');
    if (!nocookie && parts.length === 1 && parts[0] === 'watch') return youtube(url.searchParams.get('v'));
    if (parts.length === 2 && (parts[0] === 'embed' || (!nocookie && (parts[0] === 'shorts' || parts[0] === 'live')))) return youtube(parts[1]);
    throw refuse();
  }
  const vimeo = (id: string | undefined, hash: string | null | undefined): ParsedVideo => {
    if (!id || !VIMEO_ID.test(id)) throw refuse();
    if (hash !== null && hash !== undefined && !VIMEO_HASH.test(hash)) throw refuse();
    return { provider: 'vimeo', videoId: id, unlistedCode: hash ?? null };
  };
  if (VIMEO_HOSTS.has(host)) {
    if (parts.length === 1) return vimeo(parts[0], null);
    if (parts.length === 2) return vimeo(parts[0], parts[1]);
    throw refuse();
  }
  if (host === 'player.vimeo.com') {
    if (parts.length !== 2 || parts[0] !== 'video') throw refuse();
    return vimeo(parts[1], url.searchParams.get('h'));
  }
  throw refuse();
}

/** The embed address the website uses (15.2c): built from stored parts only. */
export function embedUrl(v: ParsedVideo): string {
  if (v.provider === 'youtube') return `https://www.youtube-nocookie.com/embed/${v.videoId}?rel=0`;
  return `https://player.vimeo.com/video/${v.videoId}?dnt=1${v.unlistedCode ? `&h=${v.unlistedCode}` : ''}`;
}
