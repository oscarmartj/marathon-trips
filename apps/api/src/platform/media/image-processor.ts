import type { Sharp, SharpOptions } from 'sharp';
import { ApiError } from '../http/api-error';
import { MASTER_MAX_EDGE, MAX_INPUT_PIXELS, MIN_LONG_EDGE, type DerivativePlan } from './derivatives';
import { mediaErrors } from './media-errors';
import type { ImageType } from './sniff';

type SharpFactory = ((input?: Buffer | SharpOptions, options?: SharpOptions) => Sharp) & {
  block(o: { operation: string[] }): void;
  unblock(o: { operation: string[] }): void;
  concurrency(n?: number): number;
  cache(o: boolean): unknown;
};

export interface ProcessorStatus {
  available: boolean;
  /** Fixed code when unavailable: switched_off, native_library_unavailable. */
  reason: string | null;
}

export interface Master {
  data: Buffer;
  width: number;
  height: number;
}

/** Decoding and encoding, behind an interface so tests can slow it down or break it (plan 15.2, tests 16, 21 and 24). */
export interface ImageProcessor {
  readonly status: ProcessorStatus;
  /** Checks, orients and re-encodes an upload into the master: JPEG q90, sRGB, at most 2560 px, no metadata. */
  master(input: Buffer, type: ImageType): Promise<Master>;
  /** One derivative of a master. */
  render(master: Buffer, plan: DerivativePlan): Promise<Buffer>;
}

export const IMAGE_PROCESSOR = Symbol('IMAGE_PROCESSOR');

// Only these libvips loaders may run, and only on buffers (plan 15.2, section 2.4). HEIF covers AVIF; HEIC never gets here
// (the sniffer refuses it, and the prebuilt libvips has no HEVC decoder).
const ALLOWED_LOADERS = ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer', 'VipsForeignLoadHeifBuffer'];

const DECODE: SharpOptions = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', sequentialRead: true, animated: false };

/**
 * Loads sharp once. If the native library cannot load (wrong platform, missing binary), uploads are switched off with a
 * reason; nothing is ever stored unprocessed.
 */
export async function loadSharp(): Promise<{ sharp: SharpFactory | null; reason: string | null }> {
  try {
    const mod = (await import('sharp')) as unknown as { default?: SharpFactory } & SharpFactory;
    const sharp = (mod.default ?? mod) as SharpFactory;
    sharp.block({ operation: ['VipsForeignLoad'] });
    sharp.unblock({ operation: ALLOWED_LOADERS });
    sharp.concurrency(1);
    sharp.cache(false);
    return { sharp, reason: null };
  } catch {
    return { sharp: null, reason: 'native_library_unavailable' };
  }
}

const FORMAT_OF: Record<ImageType, string> = { jpeg: 'jpeg', png: 'png', webp: 'webp', avif: 'heif' };

export class SharpImageProcessor implements ImageProcessor {
  readonly status: ProcessorStatus;

  constructor(private readonly sharp: SharpFactory | null, reason: string | null) {
    this.status = sharp ? { available: true, reason: null } : { available: false, reason: reason ?? 'native_library_unavailable' };
  }

  private lib(): SharpFactory {
    if (!this.sharp) throw mediaErrors.unavailable();
    return this.sharp;
  }

  async master(input: Buffer, type: ImageType): Promise<Master> {
    const sharp = this.lib();
    let meta;
    try {
      // Header only: nothing is decoded yet.
      meta = await sharp(input, DECODE).metadata();
    } catch (err) {
      // libvips checks the pixel limit on the header, so a decompression bomb stops here without decoding.
      if (/pixel limit/i.test(String((err as Error)?.message ?? ''))) throw mediaErrors.dimensionsTooLarge();
      throw mediaErrors.unreadable();
    }
    // The decoder must agree with the sniffer (an AVIF is HEIF with AV1 inside).
    if (meta.format !== FORMAT_OF[type] || (type === 'avif' && meta.compression !== 'av1')) throw mediaErrors.mismatch();
    if ((meta.pages ?? 1) > 1) throw mediaErrors.animated();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (w < 1 || h < 1) throw mediaErrors.unreadable();
    if (w * h > MAX_INPUT_PIXELS) throw mediaErrors.dimensionsTooLarge();
    if (Math.max(w, h) < MIN_LONG_EDGE) throw mediaErrors.tooSmall(MIN_LONG_EDGE, 1);
    try {
      // rotate() applies the EXIF orientation; nothing asks to keep metadata, so EXIF, GPS, XMP, IPTC and ICC are dropped.
      const { data, info } = await sharp(input, DECODE)
        .rotate()
        .resize({ width: MASTER_MAX_EDGE, height: MASTER_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .jpeg({ quality: 90 })
        .toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (/pixel limit/i.test(String((err as Error)?.message ?? ''))) throw mediaErrors.dimensionsTooLarge();
      throw mediaErrors.unreadable();
    }
  }

  async render(master: Buffer, plan: DerivativePlan): Promise<Buffer> {
    const sharp = this.lib();
    let p = sharp(master, DECODE);
    if (plan.crop) p = p.extract(plan.crop);
    p = p.resize({ width: plan.width, height: plan.height, fit: 'fill' });
    return plan.format === 'jpeg' ? p.jpeg({ quality: 85 }).toBuffer() : p.webp({ quality: 80 }).toBuffer();
  }
}

/** The processor when MEDIA_PROCESSING=off: every upload gets 503, nothing is stored. */
export const switchedOffProcessor = (): ImageProcessor => ({
  status: { available: false, reason: 'switched_off' },
  master: () => Promise.reject(mediaErrors.unavailable()),
  render: () => Promise.reject(mediaErrors.unavailable()),
});
