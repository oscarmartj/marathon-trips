/**
 * Task 15.2a (plan 15.2, section 2.3): what an upload really is, from its first bytes. Only JPEG, PNG, WebP and AVIF are
 * accepted; the declared Content-Type must say the same thing. Everything else (SVG, GIF, HEIC, TIFF, BMP, PDF, ICO, HTML,
 * polyglots that start like something else) is refused before any decoder sees it.
 */
export type ImageType = 'jpeg' | 'png' | 'webp' | 'avif';
export type Sniffed = ImageType | 'heic' | null;

/** The declared types the upload route accepts, and the sniffed type each must match. */
export const DECLARED_TYPES: Readonly<Record<string, ImageType>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const ascii = (buf: Buffer, start: number, end: number): string => (buf.length >= end ? buf.subarray(start, end).toString('latin1') : '');
const AVIF_BRANDS = new Set(['avif', 'avis']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

export function sniffImage(buf: Buffer): Sniffed {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return 'webp';
  if (ascii(buf, 4, 8) === 'ftyp') {
    // ISO base media: the ftyp box lists a major brand and compatible brands. AVIF if any brand says so.
    const size = buf.readUInt32BE(0);
    if (size < 16 || size > 256 || size > buf.length) return null;
    const brands = [ascii(buf, 8, 12)];
    for (let at = 16; at + 4 <= size; at += 4) brands.push(ascii(buf, at, at + 4));
    if (brands.some((b) => AVIF_BRANDS.has(b))) return 'avif';
    if (brands.some((b) => HEIC_BRANDS.has(b))) return 'heic';
  }
  return null;
}
