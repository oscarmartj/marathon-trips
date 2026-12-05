/**
 * Task 15.2a (plan 15.2, section 3): which files are made from a master. Pure functions, so sizes and crops are tested
 * without decoding anything.
 */
export const DERIVATIVE_KINDS = ['full', 'hero', 'card', 'og'] as const;
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];
export type MediaAreaName = 'public' | 'private';

/** A derivative as stored in image_assets.derivatives. */
export interface StoredDerivative {
  kind: DerivativeKind;
  width: number;
  height: number;
  key: string;
  area: MediaAreaName;
}

export interface Crop {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One file to render from the master: an optional crop, then a resize to exactly width x height. */
export interface DerivativePlan {
  kind: DerivativeKind;
  width: number;
  height: number;
  crop: Crop | null;
  format: 'webp' | 'jpeg';
}

const TABLE: Record<DerivativeKind, { aspect: number | null; widths: number[] }> = {
  full: { aspect: null, widths: [480, 960, 1600] },
  hero: { aspect: 16 / 9, widths: [960, 1600, 2400] },
  card: { aspect: 4 / 3, widths: [480, 960] },
  og: { aspect: 1200 / 630, widths: [1200] },
};

export const FOCUS_MAX = 10_000;
export const MASTER_MAX_EDGE = 2560;
/** Section 2.4: smallest image accepted at all (gallery), and smallest main image. */
export const MIN_LONG_EDGE = 800;
export const MAIN_MIN = { width: 1200, height: 630 } as const;
/** Section 2.4: largest decoded image (pixels), checked from the header before decoding. */
export const MAX_INPUT_PIXELS = 50_000_000;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** The largest box of `aspect` inside width x height, centred on the focal point and kept inside the image. */
export function cropFor(width: number, height: number, aspect: number, focusXBp: number, focusYBp: number): Crop {
  let cw = width;
  let ch = Math.round(width / aspect);
  if (ch > height) {
    ch = height;
    cw = Math.min(width, Math.round(height * aspect));
  }
  const cx = (focusXBp / FOCUS_MAX) * width;
  const cy = (focusYBp / FOCUS_MAX) * height;
  return { left: clamp(Math.round(cx - cw / 2), 0, width - cw), top: clamp(Math.round(cy - ch / 2), 0, height - ch), width: cw, height: ch };
}

/**
 * Every derivative of a master of `width` x `height`. Widths larger than the source are skipped (never upscaled), except
 * `og`, which is always 1200 x 630 (social cards need that size). A kind left with no width gets one at the source width.
 */
export function planDerivatives(width: number, height: number, focusXBp: number, focusYBp: number): DerivativePlan[] {
  const out: DerivativePlan[] = [];
  for (const kind of DERIVATIVE_KINDS) {
    const { aspect, widths } = TABLE[kind];
    const crop = aspect === null ? null : cropFor(width, height, aspect, focusXBp, focusYBp);
    const sourceWidth = crop ? crop.width : width;
    const ratio = aspect ?? width / height;
    let chosen = kind === 'og' ? widths : widths.filter((w) => w <= sourceWidth);
    if (chosen.length === 0) chosen = [sourceWidth];
    for (const w of chosen) {
      out.push({ kind, width: w, height: kind === 'og' ? 630 : Math.max(1, Math.round(w / ratio)), crop, format: kind === 'og' ? 'jpeg' : 'webp' });
    }
  }
  return out;
}

/** The kinds a focal point change regenerates (section 3): every cropped kind. */
export const CROPPED_KINDS: readonly DerivativeKind[] = ['hero', 'card', 'og'];
