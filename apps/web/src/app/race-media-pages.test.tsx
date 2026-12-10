import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicGalleryItem, PublicImage, PublicVideoItem } from '@mt/shared';
import Races from './[locale]/races/page';
import RacePage, { generateMetadata as raceMetadata } from './[locale]/races/[slug]/page';
import Home from './[locale]/page';
import sitemap from './sitemap';
import { RaceGallery } from '@/components/media/race-gallery';
import { VideoFacade } from '@/components/media/video-facade';
import { contentSecurityPolicy, usesNonce, usesRaceVideos } from '@/lib/csp';
import { absoluteMediaUrl, structuredImagesOf, videoEmbedUrl, videoWatchUrl } from '@/lib/race-media';
import { proxy } from '@/proxy';
import { detail, SLUG, stubCatalogue, summary } from '@/test/catalogue-fixtures';

// Task 15.2c (plan docs/plans/15.2c-public-media.md): race images and the video facade on the public pages.
// Failure paths first: no image, decorative image, claim text the API already removed, flag off, bad video values.

afterEach(() => vi.unstubAllGlobals());

const src = (kind: string, w: number, h: number) => ({ url: `/media/0190a0b0-0000-7000-8000-000000000001/${kind}-${w}.webp`, width: w, height: h });
const image = (over: Partial<PublicImage> = {}): PublicImage => ({
  alt: 'Runners crossing the lake bridge at sunrise', width: 2400, height: 1600, credit: 'Jo Citizen', licenceUrl: null,
  sources: {
    card: [src('card', 480, 360), src('card', 960, 720)],
    hero: [src('hero', 960, 540), src('hero', 1600, 900), src('hero', 2400, 1350)],
    full: [src('full', 480, 320), src('full', 960, 640), src('full', 1600, 1067)],
    og: { url: '/media/0190a0b0-0000-7000-8000-000000000001/og-1200.jpg', width: 1200, height: 630 },
  },
  ...over,
});
const video = (over: Partial<PublicVideoItem> = {}): PublicVideoItem => ({
  kind: 'video', id: 'v1', provider: 'youtube', videoId: 'dQw4w9WgXcQ', unlistedCode: null, title: { 'en-AU': 'The course in two minutes' },
  hasCaptions: true, transcriptUrl: 'https://example.org/transcript', poster: null, caption: {}, ...over,
});
const THIRD_PARTY = /youtube|vimeo|ytimg|googlevideo/i;

const race = async () => renderToStaticMarkup(await RacePage({ params: Promise.resolve({ slug: SLUG }) }));
const imgTags = (html: string) => html.match(/<img [^>]*>/g) ?? [];

describe('main image on cards (15.2c-1)', () => {
  it('a race without an image shows the brand placeholder, hidden from assistive technology, and no <img>', async () => {
    stubCatalogue({ search: { items: [summary()], page: 1, pageSize: 12, total: 1 } });
    const html = renderToStaticMarkup(await Races({ searchParams: Promise.resolve({}) }));
    const card = html.slice(html.indexOf('race-tile'));
    expect(card).toMatch(/<svg class="art"[^>]*aria-hidden="true"/);
    expect(imgTags(card)).toEqual([]);
  });

  it('a race with an image shows the card crop, decorative in the card, with width, height, srcset and sizes', async () => {
    stubCatalogue({ search: { items: [summary({ mainImage: image() }), summary({ slug: 'two', mainImage: image() }), summary({ slug: 'three', mainImage: image() })], page: 1, pageSize: 12, total: 3 } });
    const html = renderToStaticMarkup(await Races({ searchParams: Promise.resolve({}) }));
    const tags = imgTags(html).filter((t) => t.includes('/card-'));
    expect(tags).toHaveLength(3);
    for (const tag of tags) {
      expect(tag).toContain('alt=""');
      expect(tag).toMatch(/width="960" height="720"/);
      expect(tag).toContain('srcSet="/media/0190a0b0-0000-7000-8000-000000000001/card-480.webp 480w, /media/0190a0b0-0000-7000-8000-000000000001/card-960.webp 960w"');
      expect(tag).toMatch(/sizes="\(min-width: 64rem\) 33vw, \(min-width: 48rem\) 50vw, 100vw"/);
      expect(tag).toContain('decoding="async"');
    }
    // The first two results load at once, the rest lazily.
    expect(tags.map((t) => /loading="(\w+)"/.exec(t)?.[1])).toEqual(['eager', 'eager', 'lazy']);
  });

  it('the home page uses the hero crop for the first slide (eager) and the card crop for the tiles (below the fold, lazy)', async () => {
    stubCatalogue({ featured: [summary({ mainImage: image() }), summary({ slug: 'two', mainImage: image() })] });
    const html = renderToStaticMarkup(await Home());
    const hero = imgTags(html).filter((t) => t.includes('/hero-'));
    expect(hero.map((t) => /loading="(\w+)"/.exec(t)?.[1])).toEqual(['eager', 'lazy']);
    expect(hero[0]).toMatch(/sizes="100vw"/);
    const tiles = imgTags(html).filter((t) => t.includes('/card-'));
    expect(tiles.map((t) => /loading="(\w+)"/.exec(t)?.[1])).toEqual(['lazy', 'lazy']);
    expect(tiles[0]).toMatch(/sizes="\(min-width: 75rem\) 25vw, \(min-width: 48rem\) 33vw, 100vw"/);
    for (const tag of [...hero, ...tiles]) expect(tag).toContain('alt=""');
  });
});

describe('race page header, gallery and credits (15.2c-1, 15.2c-3)', () => {
  it('without a main image or gallery: the brand artwork (hidden from assistive technology), no <img>, no gallery section, no image in JSON-LD', async () => {
    stubCatalogue();
    const html = await race();
    expect(html).toMatch(/<svg class="art"[^>]*aria-hidden="true"/);
    expect(imgTags(html)).toEqual([]);
    expect(html).not.toContain('gallery-heading');
    expect(html).not.toContain('"image"');
  });

  it('the header uses the hero crop with the stored alt text, loads first, and credits the photo', async () => {
    stubCatalogue({ race: detail({ mainImage: image() }) });
    const html = await race();
    const hero = imgTags(html).find((t) => t.includes('/hero-'))!;
    expect(hero).toContain('alt="Runners crossing the lake bridge at sunrise"');
    expect(hero).toContain('loading="eager"');
    expect(hero).toContain('fetchPriority="high"');
    expect(hero).toMatch(/width="960" height="540"/);
    expect(html).toContain('Photo: Jo Citizen');
    expect(html).not.toContain('class="art"');
  });

  it('a decorative main image has an empty alt; an empty credit shows no "Photo:" line', async () => {
    stubCatalogue({ race: detail({ mainImage: image({ alt: '', credit: '' }) }) });
    const html = await race();
    expect(imgTags(html).find((t) => t.includes('/hero-'))).toContain('alt=""');
    expect(html).not.toContain('Photo:');
  });

  it('gallery images show their alt text, caption in the page language, credit and licence link', async () => {
    const items: PublicGalleryItem[] = [
      { kind: 'image', id: 'i1', image: image({ licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' }), caption: { 'en-AU': 'The start line', 'es-ES': 'La salida' } },
      { kind: 'image', id: 'i2', image: image({ alt: '', credit: '' }), caption: {} },
    ];
    const html = renderToStaticMarkup(<RaceGallery items={items} />);
    expect(html).toContain('<h2 id="gallery-heading">Photos and video</h2>');
    const tags = imgTags(html);
    expect(tags[0]).toContain('alt="Runners crossing the lake bridge at sunrise"');
    expect(tags[1]).toContain('alt=""');
    expect(tags.every((t) => t.includes('loading="lazy"') && /width="\d+" height="\d+"/.test(t))).toBe(true);
    expect(html).toContain('The start line');
    expect(html).toContain('Photo: Jo Citizen');
    expect(html).toMatch(/<a href="https:\/\/creativecommons.org\/licenses\/by\/4.0\/" rel="noopener noreferrer license">Licence<\/a>/);
  });

  it('shows only what the API returns: a caption or credit the API removed for a claim is not rebuilt, and no claim is added', async () => {
    // The API dropped the claim-bearing caption and credit on read (15.2a, plan section 8); the page adds nothing back.
    const d = detail({ mainImage: image({ credit: '' }), gallery: [{ kind: 'image', id: 'i1', image: image({ credit: '' }), caption: {} }] });
    stubCatalogue({ race: d });
    const html = await race();
    expect(html).not.toMatch(/official|accredit|guarantee/i);
    expect(html).not.toContain('<figcaption>');
  });

  it('an empty gallery renders nothing', () => {
    expect(renderToStaticMarkup(<RaceGallery items={[]} />)).toBe('');
  });
});

describe('video facade (15.2c-4)', () => {
  it('flag off: the API returns no video, so the page has no player, no facade and no provider address', async () => {
    stubCatalogue({ race: detail({ gallery: [{ kind: 'image', id: 'i1', image: image(), caption: {} }] }) });
    const html = await race();
    expect(html).not.toMatch(THIRD_PARTY);
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('video-facade');
  });

  it.each([
    ['an unknown provider', { provider: 'dailymotion' as never }],
    ['a YouTube id of the wrong length', { videoId: 'dQw4w9WgXcQx' }],
    ['a YouTube id with a slash', { videoId: 'dQw4w9/gXcQ' }],
    ['a YouTube id with a quote', { videoId: 'dQw4w9"gXcQ' }],
    ['a YouTube video with a Vimeo code', { unlistedCode: 'abcdef0123' }],
    ['a Vimeo id that is not digits', { provider: 'vimeo' as const, videoId: '76979871a' }],
    ['a Vimeo id too short', { provider: 'vimeo' as const, videoId: '12345' }],
    ['a Vimeo code with capitals', { provider: 'vimeo' as const, videoId: '76979871', unlistedCode: 'ABCDEF0123' }],
    ['a Vimeo code with a query', { provider: 'vimeo' as const, videoId: '76979871', unlistedCode: 'abc&x=1' }],
    ['no title', { title: {} }],
  ])('%s renders nothing at all (no address is built)', (_n, over) => {
    const v = video(over);
    if (_n !== 'no title') {
      expect(videoEmbedUrl(v)).toBeNull();
      expect(videoWatchUrl(v)).toBeNull();
    }
    expect(renderToStaticMarkup(<RaceGallery items={[v]} />)).toBe('');
  });

  it('builds the player address only on the two allowed hosts, from provider and id', () => {
    expect(videoEmbedUrl(video())).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&autoplay=1');
    expect(videoEmbedUrl(video({ provider: 'vimeo', videoId: '76979871', unlistedCode: null }))).toBe('https://player.vimeo.com/video/76979871?dnt=1&autoplay=1');
    expect(videoEmbedUrl(video({ provider: 'vimeo', videoId: '76979871', unlistedCode: 'abcdef0123' }))).toBe('https://player.vimeo.com/video/76979871?dnt=1&h=abcdef0123&autoplay=1');
    expect(videoWatchUrl(video())).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(videoWatchUrl(video({ provider: 'vimeo', videoId: '76979871', unlistedCode: 'abcdef0123' }))).toBe('https://vimeo.com/76979871/abcdef0123');
  });

  it('server HTML (and the page without JavaScript): our poster, a plain link to the provider, no iframe, no request to the provider', () => {
    const html = renderToStaticMarkup(<RaceGallery items={[video()]} />);
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<button');
    expect(html).toContain('<a class="btn video-facade__play" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Watch on YouTube: The course in two minutes</a>');
    // Nothing that loads by itself points at a third party: no img, iframe, script, link or source with such an address.
    expect(html).not.toMatch(/<(img|iframe|script|link|source)[^>]*(src|href|srcSet)="[^"]*(youtube|vimeo|ytimg)/i);
    expect(html).toMatch(/<svg class="media-placeholder"/);
    expect(html).toContain('Captions available');
    expect(html).toContain('href="https://example.org/transcript"');
    expect(html).toContain('Pressing play loads this video from YouTube');
  });

  it('a poster is our own uploaded image, decorative next to the play control', () => {
    const html = renderToStaticMarkup(<RaceGallery items={[video({ poster: image() })]} />);
    const tag = imgTags(html)[0]!;
    expect(tag).toContain('src="/media/');
    expect(tag).toContain('alt=""');
    expect(tag).not.toMatch(THIRD_PARTY);
  });

  it('the facade component itself starts as a link and never as a player', () => {
    const html = renderToStaticMarkup(<VideoFacade embedUrl="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&autoplay=1" watchUrl="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="T" playLabel="Play" watchLabel="Watch" poster={null} />);
    expect(html).toBe('<div class="video-facade"><a class="btn video-facade__play" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Watch</a></div>');
  });
});

describe('page policy: frame-src only on a race page, only the two players (15.2c-5)', () => {
  const request = (path: string) => ({ headers: new Headers(), method: 'GET', nextUrl: new URL(`http://localhost:3000${path}`), url: `http://localhost:3000${path}`, cookies: { get: () => undefined } });
  const frameSrc = (csp: string) => /frame-src ([^;]*)/.exec(csp)?.[1];

  it.each([
    ['/races/sample-marathon', true], ['/races/sample-marathon/', true], ['/races/a', true],
    ['/races', false], ['/races/', false], ['/races/sample-marathon/build', false], ['/races/sample-marathon/request', false],
    ['/races/Sample', false], ['/races/sample_marathon', false], ['/races/x/y', false], ['/', false], ['/admin/races/x', false], ['/pay/card/x', false],
  ] as const)('%s → race page: %s', (path, yes) => expect(usesRaceVideos(path)).toBe(yes));

  it('the race page policy frames exactly the two players; every other part of the policy is unchanged', () => {
    const race = contentSecurityPolicy({ dev: false, raceVideos: true });
    expect(frameSrc(race)).toBe('https://www.youtube-nocookie.com https://player.vimeo.com');
    expect(race.replace(/frame-src [^;]*/, '')).toBe(contentSecurityPolicy({ dev: false }).replace(/frame-src [^;]*/, ''));
    expect(frameSrc(contentSecurityPolicy({ dev: false }))).toBe("'none'");
    expect(race).not.toMatch(/www\.youtube\.com|\*\.|youtube\.com[^-]/);
  });

  it.each(['/races/sample-marathon', '/es-ES/races/sample-marathon'])('the proxy sends it on %s (static policy, no nonce)', async (path) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
    const csp = (await proxy(request(path) as never)).headers.get('content-security-policy')!;
    expect(frameSrc(csp)).toBe('https://www.youtube-nocookie.com https://player.vimeo.com');
    expect(csp).not.toContain('nonce-');
  });

  it.each(['/', '/races', '/races/sample-marathon/build', '/races/sample-marathon/request', '/faq', '/account', '/admin', '/es-ES/races'])('every other page keeps frame-src none: %s', async (path) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
    const csp = (await proxy(request(path) as never)).headers.get('content-security-policy')!;
    expect(frameSrc(csp)).toBe("'none'");
  });

  it('a race page is still a static page (no nonce policy)', () => expect(usesNonce('/races/sample-marathon')).toBe(false));
});

describe('share image, structured data and sitemap (15.2c-2)', () => {
  it('without a main image: no images in the metadata (the drawn opengraph-image stays), none in the sitemap', async () => {
    stubCatalogue();
    const meta = await raceMetadata({ params: Promise.resolve({ slug: SLUG }) });
    expect(meta.openGraph).not.toHaveProperty('images');
    expect(meta.twitter).not.toHaveProperty('images');
    stubCatalogue({ search: { items: [summary()], page: 1, pageSize: 50, total: 1 } });
    expect((await sitemap()).filter((e) => e.url.includes('/races/')).every((e) => !('images' in e))).toBe(true);
  });

  it('with a main image: Open Graph and Twitter use the og crop as an absolute address, with size and alt text', async () => {
    stubCatalogue({ race: detail({ mainImage: image() }) });
    const meta = await raceMetadata({ params: Promise.resolve({ slug: SLUG }) });
    expect(meta.openGraph?.images).toEqual([{ url: 'http://localhost:3000/media/0190a0b0-0000-7000-8000-000000000001/og-1200.jpg', width: 1200, height: 630, alt: 'Runners crossing the lake bridge at sunrise' }]);
    expect(meta.twitter?.images).toEqual([{ url: 'http://localhost:3000/media/0190a0b0-0000-7000-8000-000000000001/og-1200.jpg', alt: 'Runners crossing the lake bridge at sunrise' }]);
  });

  it('a decorative main image still gets alt text for the share card: the race name', async () => {
    stubCatalogue({ race: detail({ mainImage: image({ alt: '' }) }) });
    const meta = await raceMetadata({ params: Promise.resolve({ slug: SLUG }) });
    expect((meta.openGraph?.images as Array<{ alt: string }>)[0]!.alt).toBe('Sample Marathon');
  });

  it('JSON-LD lists the og image and the 1600 hero, absolute', async () => {
    stubCatalogue({ race: detail({ mainImage: image() }) });
    const html = await race();
    expect(html).toContain('"image":["http://localhost:3000/media/0190a0b0-0000-7000-8000-000000000001/og-1200.jpg","http://localhost:3000/media/0190a0b0-0000-7000-8000-000000000001/hero-1600.webp"]');
  });

  it('the sitemap adds the race image to each of its entries', async () => {
    stubCatalogue({ search: { items: [summary({ mainImage: image() })], page: 1, pageSize: 50, total: 1 } });
    const entry = (await sitemap()).find((e) => e.url.endsWith(`/races/${SLUG}`))!;
    expect(entry.images).toEqual(['http://localhost:3000/media/0190a0b0-0000-7000-8000-000000000001/og-1200.jpg']);
  });

  it.each([
    ['/media/a/og.jpg', 'http://localhost:3000/media/a/og.jpg'],
    ['https://media.example.org/a/og.jpg', 'https://media.example.org/a/og.jpg'],
    ['//evil.example/a.jpg', null],
    ['http://media.example.org/a.jpg', null],
    ['javascript:alert(1)', null],
  ])('absolute address of %s → %s', (input, out) => expect(absoluteMediaUrl(input)).toBe(out));

  it('no image → no structured images', () => expect(structuredImagesOf(null)).toEqual([]));
});
