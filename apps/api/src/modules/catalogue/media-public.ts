import type { PublicGalleryItem, PublicImage, PublicImageSource } from '@mt/shared';
import type { ImageAsset, RaceMediaItem } from '../../generated/prisma/client';
import { derivativesOf } from '../../platform/media/image-asset.service';
import { publicMediaUrl } from '../../platform/media/media-storage';
import { makesUnapprovedClaim, withoutClaims } from '../../platform/claims';

/** An asset may be shown publicly: ready, rights confirmed, alt text or decorative, and its files in the public area. */
export function isApprovedForPublic(a: ImageAsset | null | undefined): a is ImageAsset {
  return !!a && a.status === 'ready' && a.rightsConfirmedAt !== null && (a.altText.trim().length > 0 || a.decorative);
}

/**
 * Task 15.2a (plan 15.2, section 6): the public form of an approved image. Addresses are built at read time from
 * PUBLIC_MEDIA_BASE_URL and the stored keys. Credit failing the claim check is omitted; alt text failing it falls back to
 * the race name (section 8).
 */
export function publicImage(a: ImageAsset | null | undefined, base: string, raceName: string, enabledClaims: ReadonlySet<string>): PublicImage | null {
  if (!isApprovedForPublic(a)) return null;
  const pub = derivativesOf(a).filter((d) => d.area === 'public');
  const of = (kind: string): PublicImageSource[] => pub.filter((d) => d.kind === kind).sort((x, y) => x.width - y.width).map((d) => ({ url: publicMediaUrl(base, d.key), width: d.width, height: d.height }));
  const og = of('og')[0];
  if (!og) return null;
  const alt = a.decorative && !a.altText.trim() ? '' : makesUnapprovedClaim(a.altText, enabledClaims) ? raceName : a.altText;
  return {
    alt, width: a.width, height: a.height,
    credit: makesUnapprovedClaim(a.credit, enabledClaims) ? '' : a.credit,
    licenceUrl: a.licenceUrl,
    sources: { card: of('card'), hero: of('hero'), full: of('full'), og },
  };
}

type GalleryRow = RaceMediaItem & { image: ImageAsset | null; posterImage: ImageAsset | null };

/** The public gallery in order. Videos only when `videos` (the catalogue.video_embeds flag) is on; never a URL from staff. */
export function publicGallery(items: GalleryRow[], base: string, raceName: string, enabledClaims: ReadonlySet<string>, videos: boolean): PublicGalleryItem[] {
  const out: PublicGalleryItem[] = [];
  for (const it of [...items].sort((x, y) => x.position - y.position)) {
    const caption = withoutClaims(it.caption, enabledClaims);
    if (it.kind === 'image') {
      const image = publicImage(it.image, base, raceName, enabledClaims);
      if (image) out.push({ kind: 'image', id: it.id, image, caption });
      continue;
    }
    if (!videos || !it.videoProvider || !it.videoId) continue;
    const title = withoutClaims(it.videoTitle, enabledClaims);
    // A video needs its title (accessibility); one that would make a claim is left out rather than shown untitled.
    if (!title['en-AU']) continue;
    out.push({
      kind: 'video', id: it.id, provider: it.videoProvider, videoId: it.videoId, unlistedCode: it.videoUnlistedCode, title,
      hasCaptions: it.hasCaptions, transcriptUrl: it.transcriptUrl, poster: publicImage(it.posterImage, base, raceName, enabledClaims), caption,
    });
  }
  return out;
}
