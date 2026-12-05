import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CATALOGUE_PERMISSIONS as P } from '../../../src/modules/catalogue/manifest';
import { IMAGE_PROCESSOR, type ImageProcessor } from '../../../src/platform/media/image-processor';
import { MEDIA_HEADERS } from '../../../src/platform/media/media-headers';
import { PRIVATE_MEDIA_STORE, type MediaStore } from '../../../src/platform/media/media-storage';
import { STATE_HEADERS, type TestApp, WEB_ORIGIN } from '../../support/auth';
import { closeCatalogue } from '../../support/catalogue';
import * as fx from '../../support/media';
import { type MediaClient, filesUnder, mediaApp, mediaClient, newRace } from '../../support/race-media';

// Task 15.2a (plan docs/plans/15.2-race-media.md, section 9, tests 1-14, 16, 21-24): the upload route. Failure paths first.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let t: TestApp;
let dirs: { files: string; pub: string };
let owner: MediaClient;
let race: { id: string };
beforeAll(async () => {
  ({ t, dirs } = await mediaApp());
  owner = await mediaClient(t);
  race = await newRace(owner);
});
afterAll(async () => {
  await closeCatalogue(t);
});

const assetsOf = (raceId: string) => t.prisma.imageAsset.findMany({ where: { ownerId: raceId } });
const filesOf = (id: string) => [...filesUnder(dirs.files), ...filesUnder(dirs.pub)].filter((f) => f.includes(id));

describe('refused types (tests 1 and 3)', () => {
  it.each([
    ['SVG as SVG', () => fx.svg, 'image/svg+xml', 'media_type_unsupported'],
    ['SVG declared as PNG', () => fx.svg, 'image/png', 'media_type_unsupported'],
    ['GIF', fx.gif, 'image/gif', 'media_type_unsupported'],
    ['GIF declared as PNG', fx.gif, 'image/png', 'media_type_unsupported'],
    ['HEIC', () => fx.heic, 'image/heic', 'media_type_unsupported'],
    ['HEIC declared as JPEG', () => fx.heic, 'image/jpeg', 'media_type_unsupported'],
    ['PDF', () => fx.pdf, 'application/pdf', 'media_type_unsupported'],
    ['HTML declared as JPEG', () => fx.html, 'image/jpeg', 'media_type_unsupported'],
    ['TIFF declared as JPEG', fx.tiff, 'image/jpeg', 'media_type_unsupported'],
    ['PNG declared as JPEG', () => fx.png(), 'image/jpeg', 'media_type_mismatch'],
    ['JPEG declared as WebP', () => fx.jpeg(), 'image/webp', 'media_type_mismatch'],
  ] as const)('%s: 415, nothing stored', async (_n, make, type, codeExpected) => {
    const res = await owner.upload(race.id, await make(), type);
    expect(res.status).toBe(415);
    expect(res.body.code).toBe(codeExpected);
    expect(await assetsOf(race.id)).toHaveLength(0);
  });

  it('HEIC carries a hint so the panel can say "export as JPEG"', async () => {
    const res = await owner.upload(race.id, fx.heic, 'image/jpeg');
    expect(res.body).toMatchObject({ code: 'media_type_unsupported', hint: 'heic' });
  });
});

describe('sizes and unreadable files (tests 4-8)', () => {
  it('zero bytes is 400 and one byte over the limit is 413, before anything is processed', async () => {
    const zero = await owner.upload(race.id, Buffer.alloc(0));
    expect([zero.status, zero.body.code]).toEqual([400, 'media_empty']);
    const over = await owner.upload(race.id, Buffer.alloc(t.config.MEDIA_MAX_BYTES + 1, 0xff));
    expect([over.status, over.body.code]).toEqual([413, 'media_too_large']);
    expect(await assetsOf(race.id)).toHaveLength(0);
  });

  it.each([
    ['truncated JPEG', async () => (await fx.jpeg()).subarray(0, 2000), 'image/jpeg', 'media_unreadable'],
    ['decompression bomb (60 000 x 60 000 PNG)', fx.pngBomb, 'image/png', 'media_dimensions_too_large'],
    ['animated WebP', fx.animatedWebp, 'image/webp', 'media_animated'],
    ['too small (700 x 500)', () => fx.jpeg(700, 500), 'image/jpeg', 'media_too_small'],
  ] as const)('%s: 422, nothing stored', async (_n, make, type, codeExpected) => {
    const res = await owner.upload(race.id, await make(), type);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(codeExpected);
    expect(await assetsOf(race.id)).toHaveLength(0);
    expect(filesUnder(dirs.files).filter((f) => f.startsWith('media/'))).toEqual([]);
  });
});

describe('what is stored (tests 2, 9 and 14)', () => {
  it('a JPEG with GPS, maker and XMP: every stored file is re-encoded without metadata and upright; the original is not kept', async () => {
    const r = await newRace(owner);
    const input = await fx.jpegWithGps(1600, 1200);
    const res = await owner.upload(r.id, input);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'ready', width: 1200, height: 1600, duplicate: false, approved: false });
    expect(res.body.masterKey).toBeUndefined();
    const stored = filesOf(res.body.id);
    expect(stored.length).toBeGreaterThan(5);
    for (const f of stored) {
      const bytes = readFileSync(join(dirs.files, f));
      expect(bytes.equals(input)).toBe(false);
      expect(fx.metadataSegments(bytes)).toEqual([]);
      for (const secret of ['SecretCameraMake', 'XMP-SECRET-LOCATION', 'SECRET-COMMENT']) expect(bytes.includes(secret)).toBe(false);
    }
    // Nothing is public before the image is approved and used.
    expect(filesUnder(dirs.pub).filter((f) => f.includes(res.body.id))).toEqual([]);
    const row = await t.prisma.imageAsset.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(row)).not.toContain('originalName'); // no client file name ever reaches the server
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: res.body.id, action: 'catalogue.media.uploaded' } });
    expect(JSON.stringify(audit)).toContain(row.checksumSha256);
  });

  it('a polyglot (JPEG with an HTML/JS tail) is accepted only as re-encoded pixels', async () => {
    const r = await newRace(owner);
    const res = await owner.upload(r.id, await fx.polyglot());
    expect(res.status).toBe(201);
    for (const f of filesOf(res.body.id)) {
      const bytes = readFileSync(join(dirs.files, f));
      expect(bytes.includes('<script')).toBe(false);
      expect(bytes.includes('<html')).toBe(false);
    }
  });

  it('PNG, WebP and AVIF are accepted', async () => {
    const r = await newRace(owner);
    for (const [buf, type] of [[await fx.png(), 'image/png'], [await fx.webp(), 'image/webp'], [await fx.avif(), 'image/avif'], [await fx.transparentPng(1200, 900), 'image/png']] as const) {
      const res = await owner.upload(r.id, buf, type);
      expect(res.status, type).toBe(201);
    }
  });

  it('the same file again returns the same asset and writes nothing; a stale "processing" duplicate is retired and the upload succeeds', async () => {
    const r = await newRace(owner);
    const body = await fx.jpeg(1600, 900, '#123456');
    const first = await owner.upload(r.id, body);
    expect(first.status).toBe(201);
    const filesBefore = filesUnder(dirs.files);
    const again = await owner.upload(r.id, body);
    expect([again.status, again.body.id, again.body.duplicate]).toEqual([200, first.body.id, true]);
    expect(filesUnder(dirs.files)).toEqual(filesBefore);
    expect(await t.prisma.auditLog.count({ where: { entityId: first.body.id, action: 'catalogue.media.uploaded' } })).toBe(1);
    // A crash left the same file "processing" for 11 minutes.
    await t.prisma.$executeRaw`UPDATE image_assets SET status = 'processing', "createdAt" = now() - interval '11 minutes' WHERE id = ${first.body.id}::uuid`;
    const retry = await owner.upload(r.id, body);
    expect(retry.status).toBe(201);
    expect(retry.body.id).not.toBe(first.body.id);
    expect((await t.prisma.imageAsset.findUniqueOrThrow({ where: { id: first.body.id } })).status).toBe('retired');
    expect(await t.prisma.mediaPurgeEntry.count({ where: { assetId: first.body.id, reason: 'stale_processing' } })).toBeGreaterThan(0);
  });
});

describe('permission, CSRF and rate limit (tests 11-13)', () => {
  it('no session 401; staff without catalogue.media.manage 403; nothing stored', async () => {
    const body = await fx.jpeg();
    const anon = await t.http().post(`/admin/catalogue/races/${race.id}/media/images`).set(STATE_HEADERS).set('Content-Type', 'image/jpeg').send(body);
    expect(anon.status).toBe(401);
    const editor = await mediaClient(t, { permissions: [P.raceRead, P.raceManage] });
    const res = await editor.upload(race.id, body);
    expect(res.status).toBe(403);
    expect(await assetsOf(race.id)).toHaveLength(0);
    // Every change route needs the permission; reading needs catalogue.race.read only.
    expect((await editor.get(`/admin/catalogue/races/${race.id}/media`)).status).toBe(200);
    expect((await editor.put(`/admin/catalogue/races/${race.id}/main-image`, { imageId: null, version: 0 })).status).toBe(403);
    expect((await editor.post('/admin/catalogue/media/video-url', { url: 'https://youtu.be/dQw4w9WgXcQ' })).status).toBe(403);
  });

  it('only owners hold catalogue.media.manage by default, and an API key can never be given it', async () => {
    const def = await t.prisma.permission.findUniqueOrThrow({ where: { key: P.mediaManage } });
    expect(def).toMatchObject({ module: 'catalogue', requiresStepUp: false });
    const holders = await t.prisma.rolePermission.findMany({ where: { permissionKey: P.mediaManage }, include: { role: true } });
    expect(holders.filter((h) => !/^t[0-9a-f]{12}$/.test(h.role.key))).toEqual([]); // only roles the tests made
    const manager = await mediaClient(t, { permissions: [P.raceRead, P.raceManage, 'integrations.apiKey.read', 'integrations.apiKey.manage'] });
    await t.prisma.featureFlag.update({ where: { key: 'module.integrations' }, data: { enabled: true } });
    const key = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', manager.cookie).send({ name: 'Images', scopes: [P.mediaManage] });
    expect([key.status, key.body.code]).toEqual([422, 'scope_not_scopable']);
    const good = await t.http().post('/admin/integrations/api-keys').set(STATE_HEADERS).set('Cookie', manager.cookie).send({ name: 'Races', scopes: [P.raceRead, P.raceManage] });
    expect(good.status).toBe(201);
    const viaKey = await t.http().post(`/admin/catalogue/races/${race.id}/media/images`).set('Authorization', `Bearer ${good.body.token}`).set('Content-Type', 'image/jpeg').send(await fx.jpeg());
    expect(viaKey.status).toBe(403);
  });

  it('CSRF: no X-MT-CSRF or a foreign Origin is 403', async () => {
    const body = await fx.jpeg();
    const path = `/admin/catalogue/races/${race.id}/media/images`;
    const noHeader = await t.http().post(path).set('Origin', WEB_ORIGIN).set('Cookie', owner.cookie).set('Content-Type', 'image/jpeg').send(body);
    const foreign = await t.http().post(path).set({ Origin: 'https://evil.example', 'X-MT-CSRF': '1' }).set('Cookie', owner.cookie).set('Content-Type', 'image/jpeg').send(body);
    expect([noHeader.status, noHeader.body.code, foreign.status, foreign.body.code]).toEqual([403, 'csrf_rejected', 403, 'csrf_rejected']);
    expect(await assetsOf(race.id)).toHaveLength(0);
  });

  it('a missing or deleted race is 404 before the body is read; a malformed id too', async () => {
    expect((await owner.upload('00000000-0000-4000-8000-000000000000', await fx.jpeg())).status).toBe(404);
    expect((await owner.upload('not-a-uuid', await fx.jpeg())).status).toBe(404);
    const r = await newRace(owner);
    expect((await owner.delete(`/admin/catalogue/races/${r.id}`)).status).toBe(204);
    expect((await owner.upload(r.id, await fx.jpeg())).status).toBe(404);
  });
});

/** Sends `total` bytes as an upload with Content-Length, pushing until the server answers; returns status and bytes sent. */
async function rawUpload(headers: Record<string, string>, total: number, path: string): Promise<{ status: number; sent: number }> {
  const server = t.app.getHttpServer();
  if (!server.listening) await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    let sent = 0;
    let answered = false;
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(total), ...headers } }, (res) => {
      answered = true;
      res.resume();
      res.on('end', () => {
        req.destroy();
        resolve({ status: res.statusCode ?? 0, sent });
      });
    });
    req.on('error', (e) => (answered ? undefined : reject(e)));
    const chunk = Buffer.alloc(64 * 1024, 0xab);
    const pump = () => {
      while (!answered && sent < total) {
        sent += chunk.length;
        if (!req.write(chunk)) return void req.once('drain', pump);
      }
    };
    pump();
  });
}

describe('no body is read before session, CSRF and permission pass (test 23)', () => {
  const total = 20 * 1024 * 1024;
  const before = () => process.memoryUsage().arrayBuffers;

  it('anonymous: 401 with almost nothing of a 20 MB body received, and no memory growth', async () => {
    const mem = before();
    const r = await rawUpload({ Origin: WEB_ORIGIN, 'X-MT-CSRF': '1' }, total, `/admin/catalogue/races/${race.id}/media/images`);
    expect(r.status).toBe(401);
    expect(r.sent).toBeLessThan(6 * 1024 * 1024);
    expect(before() - mem).toBeLessThan(8 * 1024 * 1024);
  });

  it('no CSRF header: 403, same', async () => {
    const r = await rawUpload({ Origin: WEB_ORIGIN, Cookie: owner.cookie }, total, `/admin/catalogue/races/${race.id}/media/images`);
    expect(r.status).toBe(403);
    expect(r.sent).toBeLessThan(6 * 1024 * 1024);
  });

  it('staff without the permission: 403, same', async () => {
    const editor = await mediaClient(t, { permissions: [P.raceRead] });
    const r = await rawUpload({ ...STATE_HEADERS, Cookie: editor.cookie }, total, `/admin/catalogue/races/${race.id}/media/images`);
    expect(r.status).toBe(403);
    expect(r.sent).toBeLessThan(6 * 1024 * 1024);
  });

  it('a chunked body without Content-Length is 411, before anything is read', async () => {
    const server = t.app.getHttpServer();
    if (!server.listening) await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: `/admin/catalogue/races/${race.id}/media/images`, headers: { ...STATE_HEADERS, Cookie: owner.cookie, 'Content-Type': 'image/jpeg', 'Transfer-Encoding': 'chunked' } }, (r) => {
        let body = '';
        r.on('data', (c: Buffer) => (body += c.toString()));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.write(Buffer.alloc(1024, 0xff));
      req.end();
    });
    expect(res.status).toBe(411);
    expect(JSON.parse(res.body).code).toBe('length_required');
  });
});

describe('one pipeline at a time over HTTP (test 24)', () => {
  it('while one upload is decoding and one waits, a third gets 503 media_busy with Retry-After', async () => {
    const processor = t.app.get<ImageProcessor>(IMAGE_PROCESSOR);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let calls = 0;
    const real = processor.master.bind(processor);
    const spy = vi.spyOn(processor, 'master').mockImplementation(async (buf, type) => {
      calls++;
      if (calls === 1) await hold;
      return real(buf, type);
    });
    try {
      const r = await newRace(owner);
      const a = owner.upload(r.id, await fx.jpeg(1600, 900, '#010101')).then((x) => x);
      await vi.waitFor(() => expect(calls).toBe(1));
      const b = owner.upload(r.id, await fx.jpeg(1600, 900, '#020202')).then((x) => x);
      await vi.waitFor(async () => expect(t.app.get((await import('../../../src/platform/media/image-asset.service')).ImageAssetService).gate.waiting).toBe(1));
      const c = await owner.upload(r.id, await fx.jpeg(1600, 900, '#030303'));
      expect([c.status, c.body.code, c.headers['retry-after']]).toEqual([503, 'media_busy', '5']);
      release();
      expect((await a).status).toBe(201);
      expect((await b).status).toBe(201);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a failed write leaves no half state (test 16)', () => {
  it('storage failing on the 5th write: 503, no leftover files, the asset is retired', async () => {
    const store = t.app.get<MediaStore>(PRIVATE_MEDIA_STORE);
    const real = store.put.bind(store);
    let n = 0;
    const spy = vi.spyOn(store, 'put').mockImplementation(async (key, data, meta) => {
      if (++n === 5) throw new Error('disk full');
      return real(key, data, meta);
    });
    try {
      const r = await newRace(owner);
      const res = await owner.upload(r.id, await fx.jpeg(1600, 900, '#0a0b0c'));
      expect([res.status, res.body.code]).toEqual([503, 'media_store_failed']);
      const rows = await assetsOf(r.id);
      expect(rows.map((a) => a.status)).toEqual(['retired']);
      expect(filesOf(rows[0]!.id)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the public area without Caddy (tests 10 and 22)', () => {
  it.each([
    '/public/media/../../package.json',
    '/public/media/%2e%2e/%2e%2e/package.json',
    '/public/media/x/..%2F..%2Fpackage.json',
    '/public/media/00000000-0000-4000-8000-000000000000/..%2f..%2f.env',
    '/public/media/00000000-0000-4000-8000-000000000000/0123456789abcdef0123456789abcdef-master-2560.jpg',
    '/public/media/00000000-0000-4000-8000-000000000000/0123456789abcdef0123456789abcdef-card-480.svg',
    '/public/media/00000000-0000-4000-8000-000000000000/0123456789abcdef0123456789abcdef-card-480.webp',
  ])('%s is 404', async (path) => {
    expect((await t.http().get(path)).status).toBe(404);
  });

  it('a public file has exactly the header table (the Caddyfile test checks the same table)', async () => {
    const r = await newRace(owner);
    const { approvedImage } = await import('../../support/race-media');
    const img = await approvedImage(owner, r.id);
    const set = await owner.put(`/admin/catalogue/races/${r.id}/main-image`, { imageId: img.id, imageVersion: img.version, version: (await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } })).version });
    expect(set.status).toBe(200);
    const file = filesUnder(dirs.pub).find((f) => f.includes(img.id) && f.endsWith('.webp'))!;
    const res = await t.http().get(`/public/media/${file.slice('media/'.length)}`);
    expect(res.status).toBe(200);
    for (const [k, v] of Object.entries(MEDIA_HEADERS)) expect(res.headers[k.toLowerCase()]).toBe(v);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('staging and production have no such route (Caddy serves /media)', async () => {
    const config = t.config as { APP_ENV: string };
    const saved = config.APP_ENV;
    config.APP_ENV = 'production';
    try {
      const file = filesUnder(dirs.pub).find((f) => f.endsWith('.webp'))!;
      expect((await t.http().get(`/public/media/${file.slice('media/'.length)}`)).status).toBe(404);
    } finally {
      config.APP_ENV = saved;
    }
  });

  it('the panel preview of a file that is not public: session and permission, never cached', async () => {
    const r = await newRace(owner);
    const up = await owner.upload(r.id, await fx.jpeg(1600, 900, '#445566'));
    const res = await owner.get(`/admin/catalogue/races/${r.id}/media/images/${up.body.id}/preview/card`);
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({ 'content-type': 'image/webp', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    expect((await t.http().get(`/admin/catalogue/races/${r.id}/media/images/${up.body.id}/preview/card`)).status).toBe(401);
    expect((await owner.get(`/admin/catalogue/races/${r.id}/media/images/${up.body.id}/preview/master`)).status).toBe(404);
    const other = await newRace(owner);
    expect((await owner.get(`/admin/catalogue/races/${other.id}/media/images/${up.body.id}/preview/card`)).status).toBe(404);
  });
});

describe('uploads switched off and rate limit (tests 13 and 21)', () => {
  let t2: TestApp;
  let dirs2: { files: string; pub: string };
  beforeAll(async () => {
    ({ t: t2, dirs: dirs2 } = await mediaApp({ MEDIA_PROCESSING: 'off', MEDIA_UPLOADS_PER_10_MIN: '2' }));
  });
  afterAll(async () => {
    await t2.close();
  });

  it('processing unavailable: the status says why, uploads are 503 and nothing is stored; the 3rd upload in 10 minutes is 429', async () => {
    const c = await mediaClient(t2);
    const r = await newRace(c);
    const status = await c.get('/admin/catalogue/media/status');
    expect(status.body).toMatchObject({ uploadsEnabled: false, reason: 'switched_off' });
    for (let i = 0; i < 2; i++) {
      const res = await c.upload(r.id, await fx.jpeg());
      expect([res.status, res.body.code]).toEqual([503, 'media_processing_unavailable']);
    }
    const limited = await c.upload(r.id, await fx.jpeg());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(await t2.prisma.imageAsset.count({ where: { ownerId: r.id } })).toBe(0);
    expect(filesUnder(dirs2.files)).toEqual([]);
    expect(filesUnder(dirs2.pub)).toEqual([]);
  });
});
