import type { PublicGalleryItem, PublicImage, PublicVideoItem } from '@mt/shared';
import { localisedText } from '@/lib/catalogue';
import { t } from '@/lib/i18n';
import { videoEmbedUrl, videoWatchUrl } from '@/lib/race-media';
import { ImageCredit } from './image-credit';
import { MediaPlaceholder } from './media-placeholder';
import { ResponsiveImage } from './responsive-image';
import { VideoFacade } from './video-facade';

const GALLERY_SIZES = '(min-width: 48rem) 50vw, 100vw';

/**
 * Task 15.2c (plan 15.2, sections 5, 6 and 8): the race page gallery, exactly as the public API returns it. Captions,
 * credits and titles were checked for claims by the API on read; videos are present only while catalogue.video_embeds is
 * on. Images carry their stored alt text (empty when decorative). Nothing is rendered without items.
 */
export function RaceGallery({ items }: { items: readonly PublicGalleryItem[] }) {
  const shown = items.flatMap((it) => (it.kind === 'image' ? [<GalleryImage key={it.id} image={it.image} caption={localisedText(it.caption)} />] : videoItem(it)));
  if (shown.length === 0) return null;
  return (
    <section className="container stack section" aria-labelledby="gallery-heading">
      <h2 id="gallery-heading">{t('races.media.galleryHeading')}</h2>
      <ul className="gallery" role="list">
        {shown.map((node) => (
          <li key={node.key}>{node}</li>
        ))}
      </ul>
    </section>
  );
}

function GalleryImage({ image, caption }: { image: PublicImage; caption: string }) {
  return (
    <figure className="gallery__item stack">
      <div className="media-frame media-frame--full">
        <ResponsiveImage sources={image.sources.full} sizes={GALLERY_SIZES} alt={image.alt} />
      </div>
      {caption || image.credit || image.licenceUrl ? (
        <figcaption>
          {caption ? <span>{caption}</span> : null} <ImageCredit image={image} />
        </figcaption>
      ) : null}
    </figure>
  );
}

function videoItem(v: PublicVideoItem) {
  const embedUrl = videoEmbedUrl(v);
  const watchUrl = videoWatchUrl(v);
  const title = localisedText(v.title);
  // Defence in depth: a provider, id or code the page cannot rebuild an address from shows nothing at all.
  if (!embedUrl || !watchUrl || !title) return [];
  const provider = t(`races.media.providers.${v.provider}`);
  const caption = localisedText(v.caption);
  const poster = v.poster ? (
    <div className="media-frame media-frame--video">
      <ResponsiveImage sources={v.poster.sources.hero} sizes={GALLERY_SIZES} alt="" />
    </div>
  ) : (
    <div className="media-frame media-frame--video">
      <MediaPlaceholder ratio="16:9" />
    </div>
  );
  return [
    <figure key={v.id} className="gallery__item stack">
      <VideoFacade
        embedUrl={embedUrl}
        watchUrl={watchUrl}
        title={title}
        playLabel={t('races.media.playVideo', { title, provider })}
        watchLabel={t('races.media.watchOn', { title, provider })}
        poster={poster}
      />
      <figcaption className="stack">
        <span>{title}</span>
        {caption ? <span>{caption}</span> : null}
        <small>{t('races.media.videoNotice', { provider })}</small>
        {v.hasCaptions || v.transcriptUrl ? (
          <small>
            {v.hasCaptions ? t('races.media.captionsAvailable') : null}
            {v.hasCaptions && v.transcriptUrl ? ' · ' : null}
            {v.transcriptUrl ? (
              <a href={v.transcriptUrl} rel="noopener noreferrer">
                {t('races.media.transcript')}
              </a>
            ) : null}
          </small>
        ) : null}
      </figcaption>
    </figure>,
  ];
}
