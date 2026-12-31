import { cardReturn, cardReturnRef } from '@/lib/card-return';
import { isUploadRoute, proxyUpload } from '@/lib/upload-proxy';
import { BodyTooLarge, apiBase, apiUrl, forwardHeaders, forwardsLocation, proxyError, readCappedBody, responseHeaders, trustedHops } from '@/lib/api-proxy';

export const dynamic = 'force-dynamic';

async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  // Task 24.14: the customer's browser, back from the bank: always answered with a page of this site (src/lib/card-return.ts).
  const cardRef = cardReturnRef(path);
  if (cardRef !== null) return cardReturn(req, cardRef);
  const url = apiUrl(apiBase(), path, new URL(req.url).search);
  if (!url) return proxyError(404, 'not_found', 'Not found');
  // Task 15.2a: an image upload is checked before reading and streamed, never buffered (src/lib/upload-proxy.ts).
  if (isUploadRoute(req.method, path)) return proxyUpload(req, url);
  let body: ArrayBuffer | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readCappedBody(req);
    } catch (err) {
      if (err instanceof BodyTooLarge) return proxyError(413, 'payload_too_large', 'The request is too large');
      return proxyError(400, 'bad_request', 'The request could not be read');
    }
  }
  let res: Response;
  try {
    res = await fetch(url, { method: req.method, headers: forwardHeaders(req.headers, trustedHops()), body, redirect: 'manual', cache: 'no-store' });
  } catch {
    // Task 8.5 (S-09): an unreachable API is a fixed 502, not an unhandled error page.
    return proxyError(502, 'api_unavailable', 'The service is not available right now. Try again soon.');
  }
  return new Response(res.body, { status: res.status, headers: responseHeaders(res, { location: forwardsLocation(req.method, path) }) });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
