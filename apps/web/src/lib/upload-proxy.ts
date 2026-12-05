import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { MEDIA_MAX_BYTES } from '@mt/shared';
import { FORWARD_RESPONSE_HEADERS, forwardHeaders, proxyError, trustedHops } from './api-proxy';
import { siteUrl } from './site';

/**
 * Task 15.2a (plan docs/plans/15.2-race-media.md, section 2.2): the one route the web proxy streams instead of buffering,
 * an image upload to one race. Before a single byte of the body is read it requires a numeric Content-Length within the
 * limit (no chunked bodies), the site's Origin, X-MT-CSRF: 1 and a staff session cookie, and it allows at most two
 * uploads in flight per web process. Then it streams the body to the API, counting bytes and aborting past the declared
 * length. The API checks the session, permission and race again before it reads anything.
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UPLOAD_PATH = new RegExp(`^admin/catalogue/races/${UUID}/media/images$`);
export const MAX_UPLOADS_IN_FLIGHT = 2;
const STAFF_COOKIES = ['mt_staff_session', '__Host-mt_staff_session'];

let inFlight = 0;
/** For tests. */
export const uploadsInFlight = (): number => inFlight;

export function isUploadRoute(method: string, segments: readonly string[]): boolean {
  return method === 'POST' && UPLOAD_PATH.test(segments.join('/'));
}

const hasStaffSession = (cookie: string | null): boolean =>
  !!cookie && cookie.split(';').some((part) => {
    const [name, ...value] = part.trim().split('=');
    return STAFF_COOKIES.includes(name ?? '') && value.join('=').length > 0;
  });

/** Counts bytes on their way through and fails past `max`. */
class ByteCounter extends Transform {
  count = 0;
  constructor(private readonly max: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.count += chunk.length;
    if (this.count > this.max) return done(new Error('body_too_long'));
    done(null, chunk);
  }
}

export interface UploadProxyDeps {
  /** Same signature as node:http request; tests point it at a local server. */
  request?: typeof httpRequest;
}

export async function proxyUpload(req: Request, url: URL, deps: UploadProxyDeps = {}): Promise<Response> {
  // 1. Cheap checks, nothing read.
  const declared = req.headers.get('content-length');
  if (declared === null) return proxyError(411, 'length_required', 'The upload must say its size (Content-Length)');
  if (!/^\d+$/.test(declared)) return proxyError(400, 'bad_request', 'The request could not be read');
  const length = Number(declared);
  if (length === 0) return proxyError(400, 'media_empty', 'The file is empty');
  if (length > MEDIA_MAX_BYTES) return proxyError(413, 'media_too_large', 'The file is larger than the limit');
  if (req.headers.get('origin') !== siteUrl() || req.headers.get('x-mt-csrf') !== '1') return proxyError(403, 'csrf_rejected', 'The request was refused');
  if (!hasStaffSession(req.headers.get('cookie'))) return proxyError(401, 'unauthenticated', 'Sign in to continue');
  if (inFlight >= MAX_UPLOADS_IN_FLIGHT) {
    const busy = proxyError(503, 'media_busy', 'Images are being processed. Try again in a moment.');
    busy.headers.set('retry-after', '5');
    return busy;
  }
  if (!req.body) return proxyError(400, 'media_empty', 'The file is empty');

  // 2. Stream it.
  inFlight++;
  try {
    const headers = Object.fromEntries(forwardHeaders(req.headers, trustedHops()).entries());
    headers['content-length'] = String(length);
    const send = deps.request ?? (url.protocol === 'https:' ? (httpsRequest as unknown as typeof httpRequest) : httpRequest);
    const source = Readable.fromWeb(req.body as never);
    const counter = new ByteCounter(length);
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const out = send(url, { method: 'POST', headers }, resolve);
      out.on('error', reject);
      const fail = (err: Error) => {
        source.destroy();
        out.destroy(err);
        reject(err);
      };
      source.on('error', fail);
      counter.on('error', fail);
      source.pipe(counter).pipe(out);
    });
    // The API has answered: whatever it did not read (a refusal) is not read from the browser either.
    if (!source.readableEnded) source.destroy();
    // The API's answer is small JSON: read it whole, then answer with the allowed headers only.
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    const back = new Headers();
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const v = res.headers[name];
      if (typeof v === 'string') back.set(name, v);
    }
    return new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502, headers: back });
  } catch (err) {
    if ((err as Error)?.message === 'body_too_long') return proxyError(400, 'media_length_mismatch', 'The upload was not received in full');
    return proxyError(502, 'api_unavailable', 'The service is not available right now. Try again soon.');
  } finally {
    inFlight--;
  }
}
