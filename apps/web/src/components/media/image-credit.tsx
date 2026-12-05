import type { PublicImage } from '@mt/shared';
import { t } from '@/lib/i18n';

/** "Photo: {credit}" and the licence link, when the API gives them (credit is empty when it would make a claim). */
export function ImageCredit({ image }: { image: PublicImage }) {
  if (!image.credit && !image.licenceUrl) return null;
  return (
    <small className="media-credit">
      {image.credit ? t('races.media.photoCredit', { credit: image.credit }) : null}
      {image.credit && image.licenceUrl ? ' · ' : null}
      {image.licenceUrl ? (
        <a href={image.licenceUrl} rel="noopener noreferrer license">
          {t('races.media.licence')}
        </a>
      ) : null}
    </small>
  );
}
