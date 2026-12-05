// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MEDIA_MAX_BYTES } from '@mt/shared';
import { MAX_UPLOADS_IN_FLIGHT, isUploadRoute, proxyUpload, uploadsInFlight } from './upload-proxy';

// Task 15.2a (plan docs/plans/15.2-race-media.md, tests 4, 23 and 24): the web proxy's image upload route. A fake API
// records what reaches it; the browser body is a stream that records how much was pulled from it.
const ORIGIN = 'http://localhost:3000';
const RACE = '0190a0b0-0000-7000-8000-000000000001';
const PATH = ['admin', 'catalogue', 'races', RACE, 'media', 'images'];

let server: Server;
let apiUrl: URL;
let received: { bytes: number; headers: Record<string, unknown>; firstByteAt: number | null }[] = [];
let holdApi: Promise<void> | null = null;
beforeAll(async () => {
  server = createServer((req, res) => {
    const rec = { bytes: 0, headers: req.headers, firstByteAt: null as number | null };
    received.push(rec);
    req.on('data', (c: Buffer) => {
      rec.firstByteAt ??= Date.now();
      rec.bytes += c.length;
    });
    req.on('end', async () => {
      if (holdApi) await holdApi;
      res.writeHead(201, { 'content-type': 'application/json', 'x-secret': 'no', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ id: 'x', bytes: rec.bytes }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  apiUrl = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/catalogue/races/${RACE}/media/images`);
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  delete process.env.WEB_ORIGIN;
  received = [];
  holdApi = null;
});

/** A browser body of `total` bytes in 64 kB chunks, produced only when pulled; `pulled` counts what was taken. */
function body(total: number, opts: { delayMs?: number; extra?: number } = {}) {
  const state = { pulled: 0, lastChunkAt: 0 };
  const all = total + (opts.extra ?? 0);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (state.pulled >= all) return controller.close();
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const n = Math.min(64 * 1024, all - state.pulled);
      state.pulled += n;
      state.lastChunkAt = Date.now();
      controller.enqueue(new Uint8Array(n).fill(0xab));
    },
  }, { highWaterMark: 0 });
  return { stream, state };
}

const upload = (headers: Record<string, string>, stream: ReadableStream<Uint8Array> | null) =>
  new Request(`${ORIGIN}/api/${PATH.join('/')}`, { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit);
const good = (length: number) => ({ origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc', 'content-type': 'image/jpeg', 'content-length': String(length) });

describe('which requests are uploads', () => {
  it('only POST to one race\'s images', () => {
    expect(isUploadRoute('POST', PATH)).toBe(true);
    expect(isUploadRoute('GET', PATH)).toBe(false);
    expect(isUploadRoute('POST', ['admin', 'catalogue', 'races', 'not-a-uuid', 'media', 'images'])).toBe(false);
    expect(isUploadRoute('POST', ['admin', 'catalogue', 'races', RACE, 'media', 'images', 'x'])).toBe(false);
    expect(isUploadRoute('POST', ['admin', 'catalogue', 'races'])).toBe(false);
  });
});

describe('nothing is read before the cheap checks pass (test 23)', () => {
  const twenty = MEDIA_MAX_BYTES;
  it.each([
    ['anonymous (no cookie)', { origin: ORIGIN, 'x-mt-csrf': '1', 'content-length': String(twenty) }, 401, 'unauthenticated'],
    ['a customer cookie only', { origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_customer_session=abc', 'content-length': String(twenty) }, 401, 'unauthenticated'],
    ['no CSRF header', { origin: ORIGIN, cookie: 'mt_staff_session=abc', 'content-length': String(twenty) }, 403, 'csrf_rejected'],
    ['a foreign Origin', { origin: 'https://evil.example', 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc', 'content-length': String(twenty) }, 403, 'csrf_rejected'],
    ['no Content-Length (chunked)', { origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc' }, 411, 'length_required'],
    ['one byte over the limit (test 4)', { ...good(twenty + 1) }, 413, 'media_too_large'],
    ['zero bytes', { ...good(0) }, 400, 'media_empty'],
  ])('%s: refused without pulling a byte or calling the API', async (_n, headers, status, code) => {
    const b = body(1024 * 1024);
    const req = upload(headers as Record<string, string>, b.stream);
    // A Request without an explicit Content-Length header gets none: simulate exactly what the browser sent.
    if (!('content-length' in headers)) req.headers.delete('content-length');
    const res = await proxyUpload(req, apiUrl);
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(b.state.pulled).toBe(0);
    expect(received).toHaveLength(0);
  });
});

describe('streaming to the API', () => {
  it('passes the body through as it arrives (never buffered) with its length, and returns only allowed headers', async () => {
    const total = 2 * 1024 * 1024 + 17;
    const b = body(total, { delayMs: 2 });
    const res = await proxyUpload(upload(good(total), b.stream), apiUrl);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'x', bytes: total });
    expect(received[0]!.bytes).toBe(total);
    expect(received[0]!.headers['content-length']).toBe(String(total));
    expect(received[0]!.headers).toMatchObject({ origin: ORIGIN, 'x-mt-csrf': '1', cookie: 'mt_staff_session=abc', 'content-type': 'image/jpeg' });
    // The API had the first bytes long before the browser sent the last ones: streamed, not collected first.
    expect(received[0]!.firstByteAt!).toBeLessThan(b.state.lastChunkAt - 20);
    expect(res.headers.get('x-secret')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(uploadsInFlight()).toBe(0);
  });

  it('a body longer than its Content-Length is cut off: the API never gets more than declared', async () => {
    const declared = 256 * 1024;
    const b = body(declared, { extra: 512 * 1024 });
    const res = await proxyUpload(upload(good(declared), b.stream), apiUrl);
    expect([res.status, (await res.json()).code]).toEqual([400, 'media_length_mismatch']);
    for (const r of received) expect(r.bytes).toBeLessThanOrEqual(declared);
    expect(uploadsInFlight()).toBe(0);
  });

  it(`at most ${MAX_UPLOADS_IN_FLIGHT} uploads in flight per web process: the next one is 503 media_busy without being read (test 24)`, async () => {
    let release!: () => void;
    holdApi = new Promise<void>((r) => (release = r));
    const size = 64 * 1024;
    const running = [proxyUpload(upload(good(size), body(size).stream), apiUrl), proxyUpload(upload(good(size), body(size).stream), apiUrl)];
    await expect.poll(() => uploadsInFlight()).toBe(2);
    const third = body(size);
    const res = await proxyUpload(upload(good(size), third.stream), apiUrl);
    expect([res.status, (await res.json()).code, res.headers.get('retry-after')]).toEqual([503, 'media_busy', '5']);
    expect(third.state.pulled).toBe(0);
    release();
    expect((await Promise.all(running)).map((r) => r.status)).toEqual([201, 201]);
    expect(uploadsInFlight()).toBe(0);
  });

  it('an API that is down is a fixed 502', async () => {
    const res = await proxyUpload(upload(good(1024), body(1024).stream), new URL('http://127.0.0.1:1/x'));
    expect([res.status, (await res.json()).code]).toEqual([502, 'api_unavailable']);
    expect(uploadsInFlight()).toBe(0);
  });
});
