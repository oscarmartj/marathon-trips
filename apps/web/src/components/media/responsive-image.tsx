import type { PublicImageSource } from '@mt/shared';
import { fallbackSource, srcSet } from '@/lib/race-media';

/**
 * Task 15.2c (plan 15.2, section 3): a plain <img srcset sizes width height>. The files are already sized and encoded by
 * the API, so next/image would only add work. A server component: no client JavaScript. `width` and `height` come from
 * the fallback source, so the browser reserves the right box before the file arrives (no layout shift); the frame's
 * brand-coloured background shows if a file is ever missing, never a broken-image icon. `alt` is the API's text: empty
 * for a decorative image, or where the context already names it (cards).
 */
export function ResponsiveImage({
  sources, sizes, alt, eager = false, className,
}: { sources: readonly PublicImageSource[]; sizes: string; alt: string; eager?: boolean; className?: string }) {
  const src = fallbackSource(sources);
  if (!src) return null;
  return (
    <img
      className={['media-image', className].filter(Boolean).join(' ')}
      src={src.url}
      srcSet={srcSet(sources)}
      sizes={sizes}
      width={src.width}
      height={src.height}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      {...(eager ? { fetchPriority: 'high' as const } : {})}
      decoding="async"
    />
  );
}
