import { randomBytes } from 'node:crypto';
import type { FileStorage } from '../storage/file-storage';
import type { DerivativeKind, MediaAreaName } from './derivatives';

/** A storage area that can also list its files (the orphan sweep). The filesystem adapter does; an S3 adapter can too. */
export interface MediaStore extends FileStorage {
  list(prefix: string): Promise<Array<{ key: string; modifiedAt: Date }>>;
}

/**
 * Task 15.2a (plan 15.2, section 1): two areas behind the FileStorage interface. Private (the `filedata` volume, backed
 * up): masters and every derivative. Public (the `publicmedia` volume, served read-only by Caddy at /media): only
 * approved derivatives, which can always be rebuilt from the masters.
 */
export const PRIVATE_MEDIA_STORE = Symbol('PRIVATE_MEDIA_STORE');
export const PUBLIC_MEDIA_STORE = Symbol('PUBLIC_MEDIA_STORE');

export const MEDIA_PREFIX = 'media';

const token = (): string => randomBytes(16).toString('hex');

/** Keys never contain anything from the request: the asset id, 16 random bytes, the kind and the width (section 2.7). */
export function derivativeKey(assetId: string, kind: DerivativeKind, width: number, format: 'webp' | 'jpeg'): string {
  return `${MEDIA_PREFIX}/${assetId}/${token()}-${kind}-${width}.${format === 'jpeg' ? 'jpg' : 'webp'}`;
}

export function masterKey(assetId: string, width: number): string {
  return `${MEDIA_PREFIX}/${assetId}/${token()}-master-${width}.jpg`;
}

/** The public address of a public key: the base (default /media) and the key without its `media/` folder. */
export function publicMediaUrl(base: string, key: string): string {
  return `${base.replace(/\/$/, '')}/${key.slice(MEDIA_PREFIX.length + 1)}`;
}

export type { MediaAreaName };

/** A uuid v7 (time-ordered, like the database defaults), made before the row so file keys can carry the asset id. */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
