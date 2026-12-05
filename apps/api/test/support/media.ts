import sharp from 'sharp';

// Task 15.2a: test images are made here, in code. No photo is downloaded or committed.

const solid = (width: number, height: number, background = '#3366aa', channels: 3 | 4 = 3) => ({ create: { width, height, channels, background } });

export const jpeg = (width = 1600, height = 900, background = '#3366aa') => sharp(solid(width, height, background)).jpeg({ quality: 80 }).toBuffer();
export const png = (width = 1600, height = 900, background = '#22aa66') => sharp(solid(width, height, background)).png().toBuffer();
export const webp = (width = 1600, height = 900) => sharp(solid(width, height, '#aa2266')).webp().toBuffer();
export const avif = (width = 1600, height = 900) => sharp(solid(width, height, '#6622aa')).avif().toBuffer();
export const gif = () => sharp(solid(900, 900, '#ff0000')).gif().toBuffer();
export const tiff = () => sharp(solid(900, 900, '#ff0000')).tiff().toBuffer();

/** A fully transparent PNG: must come out white, never black. */
export const transparentPng = (width = 1600, height = 900) => sharp(solid(width, height, { r: 0, g: 0, b: 0, alpha: 0 } as never, 4)).png().toBuffer();

/** A JPEG with GPS position, a maker, XMP and EXIF orientation 6 (rotate 90° clockwise to display). */
export const jpegWithGps = (width = 1600, height = 1200) =>
  sharp(solid(width, height, '#336699'))
    .jpeg()
    .withExif({
      IFD0: { Make: 'SecretCameraMake', Model: 'SecretModel' },
      IFD2: { MakerNote: 'SECRET-MAKER-NOTE', UserComment: 'SECRET-COMMENT' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '27/1 28/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '153/1 1/1 0/1' },
    })
    .withMetadata({ orientation: 6 })
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description>XMP-SECRET-LOCATION</rdf:Description></rdf:RDF></x:xmpmeta>')
    .toBuffer();

/** Two frames: an animated WebP. */
export async function animatedWebp(): Promise<Buffer> {
  const a = await sharp(solid(900, 900, '#ff0000')).png().toBuffer();
  const b = await sharp(solid(900, 900, '#0000ff')).png().toBuffer();
  return sharp([a, b], { join: { animated: true } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
}

/** A tiny PNG whose header claims 60 000 x 60 000 pixels: a decompression bomb, refused from the header. */
export async function pngBomb(): Promise<Buffer> {
  const p = Buffer.from(await png(900, 900));
  p.writeUInt32BE(60_000, 16);
  p.writeUInt32BE(60_000, 20);
  return p;
}

export const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><script>alert(1)</script></svg>');
export const html = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
export const pdf = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
/** The start of a HEIC file (ftyp box, brand heic). */
export const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic'), Buffer.alloc(64)]);

/** A real JPEG followed by an HTML/JS tail: only re-encoded pixels may come out. */
export const polyglot = async () => Buffer.concat([await jpeg(1200, 800), Buffer.from('<html><script>alert("polyglot")</script></html>')]);

/** Metadata segments found in a JPEG (APP1 Exif or XMP, APP13 IPTC) or a WebP (EXIF, XMP chunks). Empty means clean. */
export function metadataSegments(buf: Buffer): string[] {
  const found: string[] = [];
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= buf.length && buf[at] === 0xff) {
      const marker = buf[at + 1]!;
      if (marker === 0xda || marker === 0xd9) break; // start of scan / end
      const len = buf.readUInt16BE(at + 2);
      const body = buf.subarray(at + 4, at + 2 + len);
      if (marker === 0xe1) found.push(body.subarray(0, 4).toString('latin1') === 'Exif' ? 'exif' : 'xmp');
      if (marker === 0xed) found.push('iptc');
      at += 2 + len;
    }
    return found;
  }
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF') {
    let at = 12;
    while (at + 8 <= buf.length) {
      const id = buf.subarray(at, at + 4).toString('latin1');
      const len = buf.readUInt32LE(at + 4);
      if (id === 'EXIF') found.push('exif');
      if (id === 'XMP ') found.push('xmp');
      at += 8 + len + (len % 2);
    }
    return found;
  }
  throw new Error('not a JPEG or WebP');
}
