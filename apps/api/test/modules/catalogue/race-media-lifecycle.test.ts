import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RaceMediaService, isMediaRace } from '../../../src/modules/catalogue/race-media.service';
import { VIDEO_EMBEDS_FLAG } from '../../../src/modules/catalogue/manifest';
import { ImageAssetService, derivativesOf } from '../../../src/platform/media/image-asset.service';
import { PRIVATE_MEDIA_STORE, PUBLIC_MEDIA_STORE, type MediaStore } from '../../../src/platform/media/media-storage';
import { FeatureFlagService } from '../../../src/platform/flags/flags.service';
import { IMAGE_PROCESSOR, type ImageProcessor } from '../../../src/platform/media/image-processor';
import { AuditService } from '../../../src/platform/audit/audit.service';
import { runCli } from '../../../src/cli';
import type { TestApp } from '../../support/auth';
import { anonymous, closeCatalogue } from '../../support/catalogue';
import * as fx from '../../support/media';
import { type MediaClient, approvedImage, filesUnder, mediaApp, mediaClient, newRace, publishedRace, raceVersion } from '../../support/race-media';

// Task 15.2a (plan docs/plans/15.2-race-media.md, section 9, tests 15, 17-20, 25-27 and the public API of section 6).
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let dirs: { files: string; pub: string };
let owner: MediaClient;
let assets: ImageAssetService;
const ownerDb = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
beforeAll(async () => {
  ({ t, dirs } = await mediaApp());
  owner = await mediaClient(t);
  assets = t.app.get(ImageAssetService);
});
afterAll(async () => {
  await t.prisma.featureFlag.updateMany({ where: { key: VIDEO_EMBEDS_FLAG }, data: { enabled: false } });
  await ownerDb.end();
  await closeCatalogue(t);
});

const base = (raceId: string) => `/admin/catalogue/races/${raceId}`;
const setMain = async (raceId: string, imageId: string | null, imageVersion?: number) =>
  owner.put(`${base(raceId)}/main-image`, imageId ? { imageId, imageVersion, version: await raceVersion(t, raceId) } : { imageId: null, version: await raceVersion(t, raceId) });
const pubFiles = (id: string) => filesUnder(dirs.pub).filter((f) => f.includes(id));
const privFiles = (id: string) => filesUnder(dirs.files).filter((f) => f.includes(id));
const assetRow = (id: string) => t.prisma.imageAsset.findUniqueOrThrow({ where: { id } });
const video = (raceId: string, n = 0) => owner.post(`${base(raceId)}/gallery/videos`, { url: `https://vimeo.com/${100000 + n}`, title: { 'en-AU': `Course preview ${n}` } });
const HOUR = 3_600_000;

describe('approval rule (test 17) and licence rules (section 8)', () => {
  it('an image is used only when ready, with rights confirmed and alt text; a main image is never decorative', async () => {
    const r = await newRace(owner);
    const up = await owner.upload(r.id, await fx.jpeg(1600, 900, '#101010'));
    const noRights = await setMain(r.id, up.body.id, up.body.version);
    expect([noRights.status, noRights.body.code]).toEqual([422, 'media_not_approved']);
    const rightsOnly = await owner.patch(`${base(r.id)}/media/images/${up.body.id}`, { version: up.body.version, licence: 'own', rightsConfirmed: true });
    expect(rightsOnly.status).toBe(200);
    expect((await setMain(r.id, up.body.id, rightsOnly.body.version)).body.code).toBe('media_not_approved'); // no alt text
    const decorative = await owner.patch(`${base(r.id)}/media/images/${up.body.id}`, { version: rightsOnly.body.version, decorative: true });
    expect((await setMain(r.id, up.body.id, decorative.body.version)).body.code).toBe('media_not_approved');
    // Decorative is fine in the gallery.
    const added = await owner.post(`${base(r.id)}/gallery/images`, { imageId: up.body.id, imageVersion: decorative.body.version });
    expect(added.status).toBe(201);
    expect(await t.prisma.auditLog.count({ where: { entityId: up.body.id, action: 'catalogue.media.rights_confirmed' } })).toBe(1);
  });

  it('a main image must be at least 1200 x 630', async () => {
    const r = await newRace(owner);
    const small = await approvedImage(owner, r.id, await fx.jpeg(1000, 700, '#202020'));
    const res = await setMain(r.id, small.id, small.version);
    expect([res.status, res.body.code]).toEqual([422, 'media_too_small']);
  });

  it.each([
    [{ licence: 'creative_commons', credit: 'A. Photographer' }, 'media_licence_incomplete'],
    [{ licence: 'creative_commons', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' }, 'media_licence_incomplete'],
    [{ licence: 'permission' }, 'media_credit_required'],
    [{ licence: 'other' }, 'media_credit_required'],
    [{ rightsConfirmed: true }, 'media_licence_required'],
  ])('%o is refused with %s', async (details, codeExpected) => {
    const r = await newRace(owner);
    const up = await owner.upload(r.id, await fx.jpeg(1600, 900, '#303030'));
    const res = await owner.patch(`${base(r.id)}/media/images/${up.body.id}`, { version: up.body.version, ...details });
    expect([res.status, res.body.code]).toEqual([422, codeExpected]);
  });

  it('an image in use keeps its approval: alt text cannot be emptied and rights cannot be withdrawn', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    const v = (await assetRow(img.id)).version;
    expect((await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: v, altText: '' })).body.code).toBe('media_main_needs_alt');
    expect((await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: v, rightsConfirmed: false })).body.code).toBe('media_in_use_needs_approval');
    // The database says the same whatever code path writes.
    await expect(t.prisma.imageAsset.update({ where: { id: img.id }, data: { rightsConfirmedAt: null, rightsConfirmedById: null } })).rejects.toThrow();
    await expect(t.prisma.imageAsset.update({ where: { id: img.id }, data: { status: 'retired', retiredAt: new Date() } })).rejects.toThrow();
  });

  it('the database refuses a main image of another race or one not approved', async () => {
    const a = await newRace(owner);
    const b = await newRace(owner);
    const img = await approvedImage(owner, a.id);
    await expect(t.prisma.race.update({ where: { id: b.id }, data: { mainImageId: img.id } })).rejects.toThrow();
    const raw = await owner.upload(a.id, await fx.jpeg(1600, 900, '#404040'));
    await expect(t.prisma.race.update({ where: { id: a.id }, data: { mainImageId: raw.body.id } })).rejects.toThrow();
  });
});

describe('main image on the public site (section 6)', () => {
  it('is published to /media, listed in search, featured and detail, with sizes; no file is public before', async () => {
    const r = await publishedRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2400, 1350, '#506070'), { credit: 'Jo Citizen' });
    expect(pubFiles(img.id)).toEqual([]);
    const set = await setMain(r.id, img.id, img.version);
    expect(set.status).toBe(200);
    expect(await t.prisma.auditLog.count({ where: { entityId: img.id, action: 'catalogue.media.attached' } })).toBe(1);
    const detail = await anonymous(t).get(`/catalogue/races/${r.slug}`);
    const main = detail.body.mainImage;
    expect(main).toMatchObject({ alt: 'Runners on a riverside path at dawn', credit: 'Jo Citizen', width: 2400, height: 1350, licenceUrl: null });
    expect(main.sources.og).toMatchObject({ width: 1200, height: 630 });
    expect(main.sources.og.url).toMatch(new RegExp(`^/media/${img.id}/[0-9a-f]{32}-og-1200\\.jpg$`));
    expect(main.sources.hero.map((s: { width: number }) => s.width)).toEqual([960, 1600, 2400]);
    expect(main.sources.card.map((s: { width: number; height: number }) => [s.width, s.height])).toEqual([[480, 360], [960, 720]]);
    for (const src of [...main.sources.card, ...main.sources.hero, ...main.sources.full, main.sources.og]) {
      const file = await t.http().get(src.url.replace(/^\/media\//, '/public/media/'));
      expect(file.status).toBe(200);
    }
    const list = await anonymous(t).get(`/catalogue/races?q=${r.slug}`);
    expect(list.body.items[0].mainImage.sources.card).toHaveLength(2);
    // A race without an image says so (the website shows a placeholder).
    const other = await publishedRace(owner);
    expect((await anonymous(t).get(`/catalogue/races/${other.slug}`)).body.mainImage).toBeNull();
    // Removing the main image: the race shows none; the files stay until the image is retired.
    expect((await setMain(r.id, null)).status).toBe(200);
    expect((await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.mainImage).toBeNull();
  });
});

describe('versions, cap and order (test 18)', () => {
  it('stale versions are 409; the 25th item is 422; a reorder with a changed set is 409', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    expect((await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: img.version - 1, altText: 'x' })).status).toBe(409);
    expect((await setMain(r.id, img.id, img.version - 1)).status).toBe(409);
    expect((await owner.put(`${base(r.id)}/main-image`, { imageId: img.id, imageVersion: img.version, version: 999 })).status).toBe(409);
    const items = [];
    for (let i = 0; i < 24; i++) {
      const res = await video(r.id, i);
      expect(res.status).toBe(201);
      items.push(res.body);
    }
    const full = await owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: img.version });
    expect([full.status, full.body.code]).toEqual([422, 'gallery_full']);
    const reversed = [...items].reverse().map((i) => ({ id: i.id, version: i.version }));
    const ok = await owner.put(`${base(r.id)}/gallery/order`, { items: reversed });
    expect(ok.status).toBe(200);
    expect(ok.body.map((i: { id: string }) => i.id)).toEqual(reversed.map((i) => i.id));
    expect(ok.body.map((i: { position: number }) => i.position)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect((await owner.put(`${base(r.id)}/gallery/order`, { items: reversed })).status).toBe(409); // versions moved on
    expect((await owner.put(`${base(r.id)}/gallery/order`, { items: reversed.slice(1) })).body.code).toBe('gallery_set_changed');
    // Removing an item closes the gap.
    const first = ok.body[0];
    expect((await owner.delete(`${base(r.id)}/gallery/${first.id}?version=${first.version}`)).status).toBe(204);
    const left = await t.prisma.raceMediaItem.findMany({ where: { raceId: r.id }, orderBy: { position: 'asc' } });
    expect(left.map((i) => i.position)).toEqual(Array.from({ length: 23 }, (_, i) => i + 1));
  });
});

describe('videos (section 5)', () => {
  it('stores provider and id only; the public site shows videos only with catalogue.video_embeds on', async () => {
    const r = await publishedRace(owner);
    const parsed = await owner.post('/admin/catalogue/media/video-url', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10' });
    expect(parsed.body).toEqual({ provider: 'youtube', videoId: 'dQw4w9WgXcQ', unlistedCode: null });
    const bad = await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ', title: { 'en-AU': 'x' } });
    expect([bad.status, bad.body.code]).toEqual([422, 'video_url_unsupported']);
    const noTitle = await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://youtu.be/dQw4w9WgXcQ', title: {} });
    expect(noTitle.status).toBe(422);
    const poster = await approvedImage(owner, r.id);
    const v = await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://player.vimeo.com/video/76979871?h=abcdef0123', title: { 'en-AU': 'The course in two minutes' }, hasCaptions: true, transcriptUrl: 'https://example.com/transcript', posterImageId: poster.id });
    expect(v.status).toBe(201);
    const row = await t.prisma.raceMediaItem.findUniqueOrThrow({ where: { id: v.body.id } });
    expect(row).toMatchObject({ videoProvider: 'vimeo', videoId: '76979871', videoUnlistedCode: 'abcdef0123' });
    expect(JSON.stringify(row)).not.toContain('player.vimeo.com');
    const img = await approvedImage(owner, r.id);
    expect((await owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: img.version, caption: { 'en-AU': 'The start line' } })).status).toBe(201);

    expect(await t.app.get(FeatureFlagService).isEnabled(VIDEO_EMBEDS_FLAG)).toBe(false);
    const off = (await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery;
    expect(off.map((g: { kind: string }) => g.kind)).toEqual(['image']);
    expect(off[0].caption).toEqual({ 'en-AU': 'The start line' });
    await t.app.get(FeatureFlagService).ensure(VIDEO_EMBEDS_FLAG, false);
    await t.prisma.featureFlag.update({ where: { key: VIDEO_EMBEDS_FLAG }, data: { enabled: true } });
    try {
      const on = (await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery;
      expect(on.map((g: { kind: string }) => g.kind)).toEqual(['video', 'image']);
      expect(on[0]).toMatchObject({ provider: 'vimeo', videoId: '76979871', unlistedCode: 'abcdef0123', hasCaptions: true, transcriptUrl: 'https://example.com/transcript', title: { 'en-AU': 'The course in two minutes' } });
      expect(on[0].poster.sources.og.url).toMatch(/^\/media\//);
    } finally {
      await t.prisma.featureFlag.update({ where: { key: VIDEO_EMBEDS_FLAG }, data: { enabled: false } });
    }
  });
});

describe('claim text (test 19)', () => {
  it('is refused on write unless the claim is on; when the claim is switched off later, the public API leaves it out', async () => {
    const r = await publishedRace(owner);
    const img = await approvedImage(owner, r.id);
    const claim = await owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: img.version, caption: { 'en-AU': 'Official partner of the marathon' } });
    expect([claim.status, claim.body.code]).toEqual([422, 'media_claim_text']);
    expect((await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: img.version, credit: 'Accredited agent photo' })).body.code).toBe('media_claim_text');
    expect((await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://youtu.be/dQw4w9WgXcQ', title: { 'en-AU': 'Guaranteed entry for everyone' } })).body.code).toBe('media_claim_text');
    // The claim is switched on (evidence recorded elsewhere): the same texts are accepted.
    await t.prisma.raceClaim.create({ data: { raceId: r.id, kind: 'official_partner', enabled: true, enabledAt: new Date(), enabledById: owner.staffId, evidenceNote: 'Signed agreement on file' } });
    const ok = await owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: img.version, caption: { 'en-AU': 'Official partner of the marathon' } });
    expect(ok.status).toBe(201);
    const alt = await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: (await assetRow(img.id)).version, altText: 'Official partner tent at the finish', credit: 'Official partner media team' });
    expect(alt.status).toBe(200);
    const shown = (await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery[0];
    expect(shown.caption).toEqual({ 'en-AU': 'Official partner of the marathon' });
    // Switched off later: caption and credit are omitted, alt text falls back to the race name, the image stays.
    await t.prisma.raceClaim.updateMany({ where: { raceId: r.id }, data: { enabled: false } });
    const later = (await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery[0];
    expect(later.caption).toEqual({});
    expect(later.image.credit).toBe('');
    expect(later.image.alt).toBe('Test Marathon');
  });
});

describe('delete, purge queue and orphan sweep (test 15)', () => {
  it('an image in use cannot be deleted; a deleted image keeps its files 24 h, then they go', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    const inUse = await owner.delete(`${base(r.id)}/media/images/${img.id}?version=${(await assetRow(img.id)).version}`);
    expect([inUse.status, inUse.body.code, inUse.body.uses]).toEqual([409, 'media_in_use', ['main_image']]);
    expect((await setMain(r.id, null)).status).toBe(200);
    const now = new Date();
    expect((await owner.delete(`${base(r.id)}/media/images/${img.id}?version=${(await assetRow(img.id)).version}`)).status).toBe(204);
    expect((await assetRow(img.id)).status).toBe('retired');
    const queued = await t.prisma.mediaPurgeEntry.findMany({ where: { assetId: img.id } });
    expect(queued.length).toBe(privFiles(img.id).length + pubFiles(img.id).length);
    for (const q of queued) expect(Math.abs(q.dueAt.getTime() - now.getTime() - 24 * HOUR)).toBeLessThan(60_000);
    await assets.runDue(new Date(now.getTime() + 23 * HOUR));
    expect(privFiles(img.id).length).toBeGreaterThan(0);
    expect(pubFiles(img.id).length).toBeGreaterThan(0);
    await assets.runDue(new Date(now.getTime() + 25 * HOUR));
    expect([privFiles(img.id), pubFiles(img.id)]).toEqual([[], []]);
    expect(await t.prisma.mediaPurgeEntry.count({ where: { assetId: img.id, doneAt: null } })).toBe(0);
    // Idempotent: running again with the files gone is fine.
    await assets.runDue(new Date(now.getTime() + 26 * HOUR));
  });

  it('the orphan sweep deletes only old files that no asset and no pending purge refers to', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    const old = new Date(Date.now() - 48 * HOUR);
    const put = (area: string, rel: string, when: Date) => {
      const p = join(area, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, 'x');
      utimesSync(p, when, when);
      return p;
    };
    const stray = put(dirs.pub, 'media/00000000-0000-7000-8000-000000000001/0123456789abcdef0123456789abcdef-card-480.webp', old);
    const young = put(dirs.files, 'media/00000000-0000-7000-8000-000000000002/0123456789abcdef0123456789abcdef-card-480.webp', new Date());
    const tmp = put(dirs.files, `media/${img.id}/x.webp.0b8f4c1e-1111-4222-8333-444455556666.tmp`, old);
    const queuedKey = 'media/00000000-0000-7000-8000-000000000003/0123456789abcdef0123456789abcdef-hero-960.webp';
    const queued = put(dirs.files, queuedKey, old);
    await t.prisma.mediaPurgeEntry.create({ data: { key: queuedKey, area: 'private', reason: 'replaced', dueAt: new Date(Date.now() + 10 * HOUR) } });
    // A referenced file, even an old one, is never touched.
    const referenced = join(dirs.files, (await assetRow(img.id)).masterKey);
    utimesSync(referenced, old, old);
    await assets.sweepOrphans(new Date());
    expect([existsSync(stray), existsSync(tmp), existsSync(young), existsSync(queued), existsSync(referenced)]).toEqual([false, false, true, true, true]);
  });
});

describe('focal point (section 3, test 16)', () => {
  it('regenerates the crops under new keys and queues the old ones; a failed write changes nothing', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#607080'));
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    const before = await assetRow(img.id);
    const res = await owner.put(`${base(r.id)}/media/images/${img.id}/focus`, { version: before.version, focusXBp: 1000, focusYBp: 9000 });
    expect(res.status).toBe(200);
    const after = await assetRow(img.id);
    const keys = (a: typeof after, kind: string) => derivativesOf(a).filter((d) => d.kind === kind).map((d) => d.key);
    for (const kind of ['hero', 'card', 'og']) expect(keys(after, kind).some((k) => keys(before, kind).includes(k))).toBe(false);
    expect(keys(after, 'full')).toEqual(keys(before, 'full'));
    for (const d of derivativesOf(after)) expect(existsSync(join(dirs.pub, d.key))).toBe(true);
    expect(await t.prisma.mediaPurgeEntry.count({ where: { assetId: img.id, reason: 'replaced' } })).toBeGreaterThan(0);

    const store = t.app.get<MediaStore>(PRIVATE_MEDIA_STORE);
    const real = store.put.bind(store);
    let n = 0;
    const spy = vi.spyOn(store, 'put').mockImplementation(async (k, d, m) => {
      if (++n === 5) throw new Error('disk full');
      return real(k, d, m);
    });
    const filesBefore = [filesUnder(dirs.files), filesUnder(dirs.pub)];
    try {
      const failed = await owner.put(`${base(r.id)}/media/images/${img.id}/focus`, { version: after.version, focusXBp: 9000, focusYBp: 1000 });
      expect([failed.status, failed.body.code]).toEqual([503, 'media_store_failed']);
    } finally {
      spy.mockRestore();
    }
    expect(await assetRow(img.id)).toEqual(after);
    expect([filesUnder(dirs.files), filesUnder(dirs.pub)]).toEqual(filesBefore);
  });
});

describe('concurrency, two real transactions (test 25)', () => {
  it('retire against assign: one wins and the race never points at a retired image', async () => {
    for (let round = 0; round < 4; round++) {
      const r = await newRace(owner);
      const img = await approvedImage(owner, r.id);
      const v = await raceVersion(t, r.id);
      const [del, set] = await Promise.all([
        owner.delete(`${base(r.id)}/media/images/${img.id}?version=${img.version}`),
        owner.put(`${base(r.id)}/main-image`, { imageId: img.id, imageVersion: img.version, version: v }),
      ]);
      expect([del.status, set.status].sort()).not.toContain(500);
      const race = await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } });
      const a = await assetRow(img.id);
      if (race.mainImageId) {
        expect(set.status).toBe(200);
        expect(a.status).toBe('ready');
        expect(del.status).toBe(409);
      } else {
        expect(del.status).toBe(204);
        expect(a.status).toBe('retired');
        expect([409, 404, 422]).toContain(set.status);
      }
    }
  });

  it('two adds at item 24: one succeeds, the other is 422; many at once never give a 500 or a repeated position', async () => {
    const r = await newRace(owner);
    for (let i = 0; i < 23; i++) expect((await video(r.id, i)).status).toBe(201);
    const both = await Promise.all([video(r.id, 100), video(r.id, 101)]);
    expect(both.map((b) => b.status).sort()).toEqual([201, 422]);
    const r2 = await newRace(owner);
    const many = await Promise.all(Array.from({ length: 8 }, (_, i) => video(r2.id, 200 + i)));
    expect(many.every((m) => m.status === 201 || m.status === 409)).toBe(true);
    const positions = (await t.prisma.raceMediaItem.findMany({ where: { raceId: r2.id } })).map((i) => i.position).sort((x, y) => x - y);
    expect(new Set(positions).size).toBe(positions.length);
  });

  it('a deferred-unique violation at commit is recognised as a conflict (409 media_conflict, never 500)', async () => {
    const r = await newRace(owner);
    let caught: unknown;
    try {
      await t.prisma.$transaction(async (tx) => {
        for (const n of [1, 2]) await tx.raceMediaItem.create({ data: { raceId: r.id, position: 1, kind: 'video', videoProvider: 'youtube', videoId: `dQw4w9WgXc${n}`, videoTitle: { 'en-AU': 't' } } });
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(isMediaRace(caught)).toBe(true);
  });
});

describe('takedown and restore (test 26)', () => {
  it('removes public files at once, detaches, audits, keeps the master 30 days; a restore cannot bring it back', async () => {
    const r = await publishedRace(owner);
    const img = await approvedImage(owner, r.id);
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    const v2 = (await assetRow(img.id)).version;
    expect((await owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: v2 })).status).toBe(201);
    expect(pubFiles(img.id).length).toBeGreaterThan(0);
    const noReason = await owner.post(`${base(r.id)}/media/images/${img.id}/takedown`, {});
    expect(noReason.status).toBe(422);
    const res = await owner.post(`${base(r.id)}/media/images/${img.id}/takedown`, { reason: 'Photographer asked us to remove it' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ filesRemoved: true, note: 'browsers_and_crawlers_may_keep_cached_copies' });
    expect(res.body.detached.sort()).toEqual(['gallery_image', 'main_image']);
    expect(pubFiles(img.id)).toEqual([]);
    const row = await assetRow(img.id);
    expect(row.status).toBe('retired');
    expect(existsSync(join(dirs.files, row.masterKey))).toBe(true);
    const masterPurge = await t.prisma.mediaPurgeEntry.findFirstOrThrow({ where: { key: row.masterKey } });
    expect(masterPurge.dueAt.getTime() - Date.now()).toBeGreaterThan(29 * 24 * HOUR);
    const race = await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } });
    expect(race.mainImageId).toBeNull();
    expect(await t.prisma.raceMediaItem.count({ where: { raceId: r.id } })).toBe(0);
    // Audited, with the reason (stored as the staff member's reason, like every audited reason).
    expect(await t.prisma.auditLog.count({ where: { entityId: img.id, action: 'catalogue.media.taken_down' } })).toBe(1);
    expect((await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.mainImage).toBeNull();

    // A restore from before the takedown: the row is live and in use again (simulated as the table owner).
    const list = await assets.retirementsList();
    expect(list.find((x) => x.id === img.id)).toMatchObject({ checksumSha256: row.checksumSha256 });
    const c = await ownerDb.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE image_assets DISABLE TRIGGER image_assets_in_use');
      await c.query(`UPDATE image_assets SET status = 'ready', "retiredAt" = NULL WHERE id = $1`, [img.id]);
      await c.query('ALTER TABLE image_assets ENABLE TRIGGER image_assets_in_use');
      await c.query(`UPDATE races SET "mainImageId" = $1 WHERE id = $2`, [img.id, r.id]);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
    const media = t.app.get(RaceMediaService);
    const out = await assets.retirementsReapply(list.filter((x) => x.id === img.id), (tx, a, reason) => media.auditReapplied(tx, a, { type: 'system', id: null }, reason));
    expect(out).toEqual([{ id: img.id, result: 'retired_again' }]);
    expect((await assetRow(img.id)).status).toBe('retired');
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } })).mainImageId).toBeNull();
    // ... and a rebuild does not publish it again.
    await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id });
    expect(pubFiles(img.id)).toEqual([]);
    expect(await assets.retirementsReapply([{ id: img.id, checksumSha256: 'f'.repeat(64) }], async () => undefined)).toEqual([{ id: img.id, result: 'checksum_differs' }]);
  });
});

describe('rebuild (test 20)', () => {
  it('regenerates every public file under the same keys, skips retired images, reports a missing master and continues', async () => {
    const r = await publishedRace(owner);
    const a = await approvedImage(owner, r.id);
    const b = await approvedImage(owner, r.id);
    expect((await setMain(r.id, a.id, a.version)).status).toBe(200);
    expect((await owner.post(`${base(r.id)}/gallery/images`, { imageId: b.id, imageVersion: b.version })).status).toBe(201);
    const retired = await approvedImage(owner, r.id);
    expect((await owner.delete(`${base(r.id)}/media/images/${retired.id}?version=${retired.version}`)).status).toBe(204);
    const expected = [...pubFiles(a.id), ...pubFiles(b.id)];
    const before = Object.fromEntries(expected.map((f) => [f, readFileSync(join(dirs.pub, f)).length]));
    rmSync(join(dirs.pub, 'media'), { recursive: true, force: true });
    const missingMaster = (await assetRow(b.id)).masterKey;
    const masterBytes = readFileSync(join(dirs.files, missingMaster));
    rmSync(join(dirs.files, missingMaster));
    const res = await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id });
    expect(res.missing).toEqual([b.id]);
    expect(pubFiles(a.id).sort()).toEqual(expected.filter((f) => f.includes(a.id)).sort());
    for (const f of pubFiles(a.id)) expect(readFileSync(join(dirs.pub, f)).length).toBe(before[f]);
    expect(pubFiles(retired.id)).toEqual([]);
    writeFileSync(join(dirs.files, missingMaster), masterBytes);
    expect((await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id })).missing).toEqual([]);
    expect(pubFiles(b.id).sort()).toEqual(expected.filter((f) => f.includes(b.id)).sort());
  });
});

describe('deleted races (test 27) and maintenance', () => {
  it('deleting a race removes its public files at once; restoring and rebuilding brings them back', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    expect(pubFiles(img.id).length).toBeGreaterThan(0);
    expect((await owner.delete(`/admin/catalogue/races/${r.id}`)).status).toBe(204);
    expect(pubFiles(img.id)).toEqual([]);
    expect(privFiles(img.id).length).toBeGreaterThan(0);
    expect((await owner.get(`${base(r.id)}/media`)).status).toBe(404);
    // A rebuild while the race is deleted keeps the files private.
    await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id });
    expect(pubFiles(img.id)).toEqual([]);
    await t.prisma.$executeRaw`UPDATE races SET "deletedAt" = NULL, "deletedById" = NULL WHERE id = ${r.id}::uuid`;
    await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id });
    expect(pubFiles(img.id).length).toBeGreaterThan(0);
    await assets.runDue(new Date(Date.now() + HOUR));
    expect(pubFiles(img.id).length).toBeGreaterThan(0); // the deletion's purge was cancelled
  });

  it('the maintenance job retires stuck uploads and the images of races deleted 90 days ago', async () => {
    const r = await newRace(owner);
    const stuck = await owner.upload(r.id, await fx.jpeg(1600, 900, '#7a7a7a'));
    await t.prisma.$executeRaw`UPDATE image_assets SET status = 'processing', "createdAt" = now() - interval '11 minutes' WHERE id = ${stuck.body.id}::uuid`;
    const gone = await newRace(owner);
    const img = await approvedImage(owner, gone.id);
    expect((await setMain(gone.id, img.id, img.version)).status).toBe(200);
    await t.prisma.$executeRaw`UPDATE races SET "deletedAt" = now() - interval '91 days' WHERE id = ${gone.id}::uuid`;
    const out = await assets.runMaintenance(new Date());
    expect(out.stale).toBeGreaterThanOrEqual(1);
    expect((await assetRow(stuck.body.id)).status).toBe('retired');
    expect(privFiles(stuck.body.id)).toEqual([]);
    expect((await assetRow(img.id)).status).toBe('retired');
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: gone.id } })).mainImageId).toBeNull();
  });
});

describe('migration 0047 constraints (test of section 4)', () => {
  const rejects = async (sql: string, params: unknown[] = []) => {
    try {
      await ownerDb.query(sql, params);
    } catch (e) {
      return (e as { code?: string }).code;
    }
    return 'accepted';
  };

  it('gallery rows: image needs an image and no video fields; video needs provider, a valid id and a title; position 1 to 24', async () => {
    const r = await newRace(owner);
    const insert = (cols: string, vals: string) => rejects(`INSERT INTO race_media_items (id, "raceId", "updatedAt", ${cols}) VALUES (gen_random_uuid(), $1, now(), ${vals})`, [r.id]);
    expect(await insert('position, kind', `1, 'image'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId"', `1, 'video', 'youtube', 'dQw4w9WgXcQ'`)).toBe('23514'); // no title
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle"', `1, 'video', 'youtube', 'javascript:x', '{"en-AU":"t"}'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle"', `1, 'video', 'vimeo', '12345', '{"en-AU":"t"}'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle", "videoUnlistedCode"', `1, 'video', 'youtube', 'dQw4w9WgXcQ', '{"en-AU":"t"}', 'abcdef0123'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle", "transcriptUrl"', `1, 'video', 'youtube', 'dQw4w9WgXcQ', '{"en-AU":"t"}', 'http://x'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle"', `25, 'video', 'youtube', 'dQw4w9WgXcQ', '{"en-AU":"t"}'`)).toBe('23514');
    expect(await insert('position, kind, "videoProvider", "videoId", "videoTitle"', `1, 'video', 'youtube', 'dQw4w9WgXcQ', '{"en-AU":"t"}'`)).toBe('accepted');
    const { rows } = await ownerDb.query(`SELECT condeferrable, condeferred FROM pg_constraint WHERE conname = 'race_media_items_position_key'`);
    expect(rows).toEqual([{ condeferrable: true, condeferred: true }]);
  });

  it('assets: focal point range, checksum and key shapes, licence rules; rows and purge entries are never deleted', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id);
    const upd = (set: string) => rejects(`UPDATE image_assets SET ${set} WHERE id = $1`, [img.id]);
    expect(await upd('"focusXBp" = 10001')).toBe('23514');
    expect(await upd(`"licence" = 'creative_commons'`)).toBe('23514');
    expect(await upd(`"licence" = 'permission', credit = ''`)).toBe('23514');
    expect(await upd(`"licenceUrl" = 'http://x'`)).toBe('23514');
    expect(await upd(`"masterKey" = 'media/../x'`)).toBe('23514');
    expect(await upd(`"ownerId" = gen_random_uuid()`)).toBe('23514');
    expect(await rejects(`DELETE FROM image_assets WHERE id = $1`, [img.id])).not.toBe('accepted');
    await expect(t.prisma.$executeRaw`DELETE FROM media_purge_queue WHERE "assetId" = ${img.id}::uuid`).rejects.toThrow();
    const priv = await ownerDb.query(`SELECT has_table_privilege('mt_app', 'image_assets', 'DELETE') d, has_table_privilege('mt_app', 'media_purge_queue', 'TRUNCATE') t`);
    expect(priv.rows[0]).toEqual({ d: false, t: false });
  });
});

describe('review round 1: races between a focal point change and other changes', () => {
  /** Holds the focal point's rendering until `release` is called; resolves `started` when it begins. */
  function holdRender() {
    const processor = t.app.get<ImageProcessor>(IMAGE_PROCESSOR);
    const real = processor.render.bind(processor);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    let first = true;
    const spy = vi.spyOn(processor, 'render').mockImplementation(async (m, p) => {
      if (first) {
        first = false;
        started();
        await hold;
      }
      return real(m, p);
    });
    return { release, begun, restore: () => spy.mockRestore() };
  }
  const pendingPublicPurges = (id: string) => t.prisma.mediaPurgeEntry.count({ where: { assetId: id, area: 'public', doneAt: null } });

  it('an image published while its crops render: the focal change is refused (409) and the public files stay, none queued', async () => {
    const r = await publishedRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#123abc'));
    const h = holdRender();
    try {
      const focus = owner.put(`${base(r.id)}/media/images/${img.id}/focus`, { version: img.version, focusXBp: 1000, focusYBp: 1000 }).then((x) => x);
      await h.begun;
      // "Use as main image" publishes the private derivatives meanwhile.
      expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
      h.release();
      const res = await focus;
      expect([res.status, res.body.code]).toEqual([409, 'version_conflict']);
    } finally {
      h.restore();
    }
    const row = await assetRow(img.id);
    const pub = derivativesOf(row).filter((d) => d.area === 'public');
    expect(pub.length).toBe(derivativesOf(row).length);
    for (const d of pub) expect(existsSync(join(dirs.pub, d.key))).toBe(true);
    expect(await pendingPublicPurges(img.id)).toBe(0);
    expect((await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.mainImage).not.toBeNull();
    // Nothing of the refused change is left behind.
    expect(filesUnder(dirs.files).filter((f) => f.includes(img.id)).length).toBe(derivativesOf(row).length + 1);
  });

  it('the crops follow the locked row: a published image gets public crops even if it was private when rendering began', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#abc123'));
    const assetsSvc = t.app.get(ImageAssetService);
    const h = holdRender();
    let focus: Promise<unknown>;
    try {
      focus = assetsSvc.setFocus({ ownerModule: 'catalogue', ownerId: r.id }, img.id, { focusXBp: 2000, focusYBp: 2000, version: img.version });
      await h.begun;
      // Published without a version bump (as an older caller would): the transaction still sees the public row.
      await t.prisma.$transaction(async (tx) => {
        const a = (await assetsSvc.lock(tx, img.id))!;
        const published = await assetsSvc.publish(tx, a);
        await tx.imageAsset.update({ where: { id: img.id }, data: { version: published.version - 1 } });
      });
      h.release();
      await focus;
    } finally {
      h.restore();
    }
    const row = await assetRow(img.id);
    for (const d of derivativesOf(row)) {
      expect(d.area).toBe('public');
      expect(existsSync(join(dirs.pub, d.key))).toBe(true);
    }
  });

  it('a race deleted while the crops render: the new crops are never written to /media, nothing fails after the commit, and a restore brings them back', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#c0ffee'));
    expect((await setMain(r.id, img.id, img.version)).status).toBe(200);
    const v = (await assetRow(img.id)).version;
    const pubStore = t.app.get<MediaStore>(PUBLIC_MEDIA_STORE);
    const h = holdRender();
    let putSpy: ReturnType<typeof vi.spyOn> | undefined;
    let dueSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const focus = owner.put(`${base(r.id)}/media/images/${img.id}/focus`, { version: v, focusXBp: 9000, focusYBp: 9000 }).then((x) => x);
      await h.begun;
      expect((await owner.delete(`/admin/catalogue/races/${r.id}`)).status).toBe(204);
      // From here: any public write, or a purge run that fails after the commit, would show up.
      putSpy = vi.spyOn(pubStore, 'put');
      dueSpy = vi.spyOn(assets, 'runDue').mockRejectedValue(new Error('purge broken'));
      h.release();
      expect((await focus).status).toBe(200);
      expect(putSpy).not.toHaveBeenCalled();
    } finally {
      h.restore();
      putSpy?.mockRestore();
      dueSpy?.mockRestore();
    }
    expect(pubFiles(img.id)).toEqual([]);
    const row = await assetRow(img.id);
    const fresh = derivativesOf(row).filter((d) => ['hero', 'card', 'og'].includes(d.kind));
    for (const d of fresh) {
      expect(d.area).toBe('public'); // as unpublishOwner leaves the other derivatives
      expect(existsSync(join(dirs.files, d.key))).toBe(true); // the committed row's private files are all there
    }
    expect(await t.prisma.mediaPurgeEntry.count({ where: { key: { in: fresh.map((d) => d.key) } } })).toBe(0);
    await t.prisma.$executeRaw`UPDATE races SET "deletedAt" = NULL, "deletedById" = NULL WHERE id = ${r.id}::uuid`;
    await assets.rebuild({ ownerModule: 'catalogue', ownerId: r.id });
    for (const d of fresh) expect(existsSync(join(dirs.pub, d.key))).toBe(true);
  });
});

describe('review round 2: the 0047 triggers through the real driver, and versions after publishing', () => {
  const run = <T>(fn: (tx: Parameters<Parameters<typeof t.prisma.$transaction>[0]>[0]) => Promise<T>) =>
    (t.app.get(RaceMediaService) as unknown as { run: (f: typeof fn) => Promise<T> }).run(fn);

  it('each approval trigger, raised by PostgreSQL through Prisma, becomes 409 media_conflict; an unrelated database error does not', async () => {
    const r = await newRace(owner);
    const used = await approvedImage(owner, r.id);
    expect((await setMain(r.id, used.id, used.version)).status).toBe(200);
    const raw = await owner.upload(r.id, await fx.jpeg(1600, 900, '#5a5a5a'));
    const codeOf = async (p: Promise<unknown>) => p.then(() => 'resolved', (e: { status?: number; code?: string }) => `${e.status ?? 'none'} ${e.code ?? e.constructor?.name}`);
    // mt_race_media_approved: a main image that is not approved.
    expect(await codeOf(run((tx) => tx.race.update({ where: { id: r.id }, data: { mainImageId: raw.body.id } })))).toBe('409 media_conflict');
    // mt_image_asset_in_use: retiring an image in use.
    expect(await codeOf(run((tx) => tx.imageAsset.update({ where: { id: used.id }, data: { status: 'retired', retiredAt: new Date() } })))).toBe('409 media_conflict');
    expect(await codeOf(run((tx) => tx.imageAsset.update({ where: { id: used.id }, data: { altText: '' } })))).toBe('409 media_conflict');
    // An unrelated CHECK violation stays an unhandled error (the filter makes it a 500).
    const other = await codeOf(run((tx) => tx.imageAsset.update({ where: { id: used.id }, data: { focusXBp: 20000 } })));
    expect(other.startsWith('409')).toBe(false);
    expect(other.startsWith('none')).toBe(true);
  });

  it('main image, gallery image and poster answer with the image version after publishing, and it is accepted by the next change', async () => {
    const r = await newRace(owner);
    const main = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#616263'));
    const set = await setMain(r.id, main.id, main.version);
    expect(set.body.imageVersion).toBe(main.version + 1);
    expect((await owner.put(`${base(r.id)}/media/images/${main.id}/focus`, { version: set.body.imageVersion, focusXBp: 3000, focusYBp: 3000 })).status).toBe(200);
    const g = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#646566'));
    const added = await owner.post(`${base(r.id)}/gallery/images`, { imageId: g.id, imageVersion: g.version });
    expect(added.body.imageVersion).toBe(g.version + 1);
    expect((await owner.put(`${base(r.id)}/media/images/${g.id}/focus`, { version: added.body.imageVersion, focusXBp: 7000, focusYBp: 7000 })).status).toBe(200);
    const p = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#676869'));
    const v = await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://youtu.be/dQw4w9WgXcQ', title: { 'en-AU': 'Course' }, posterImageId: p.id });
    expect(v.body.posterImageVersion).toBe(p.version + 1);
    expect((await owner.patch(`${base(r.id)}/media/images/${p.id}`, { version: v.body.posterImageVersion, credit: 'Jo' })).status).toBe(200);
  });
});

describe('review round 2: claim text in every language', () => {
  it('a Spanish claim in any language value is refused on write and left out on read; allowed only with the race claim on (never "garantizada")', async () => {
    const r = await publishedRace(owner);
    const img = await approvedImage(owner, r.id);
    const add = async (caption: Record<string, string>) => owner.post(`${base(r.id)}/gallery/images`, { imageId: img.id, imageVersion: (await assetRow(img.id)).version, caption });
    expect((await add({ 'en-AU': 'Start line', 'es-ES': 'Plaza garantizada con nuestro paquete' })).body.code).toBe('media_claim_text');
    expect((await add({ 'en-AU': 'Start line', 'es-ES': 'Socio oficial de la maratón' })).body.code).toBe('media_claim_text');
    expect((await owner.patch(`${base(r.id)}/media/images/${img.id}`, { version: (await assetRow(img.id)).version, credit: 'Agencia acreditada' })).body.code).toBe('media_claim_text');
    expect((await owner.post(`${base(r.id)}/gallery/videos`, { url: 'https://youtu.be/dQw4w9WgXcQ', title: { 'en-AU': 'Course', 'es-ES': 'Garantía de dorsal' } })).body.code).toBe('media_claim_text');
    await t.prisma.raceClaim.create({ data: { raceId: r.id, kind: 'official_partner', enabled: true, enabledAt: new Date(), enabledById: owner.staffId, evidenceNote: 'Signed agreement on file' } });
    await t.prisma.raceClaim.create({ data: { raceId: r.id, kind: 'guaranteed_entry', enabled: true, enabledAt: new Date(), enabledById: owner.staffId, evidenceNote: 'Allocation letter' } });
    expect((await add({ 'en-AU': 'Start line', 'es-ES': 'Plaza garantizada con nuestro paquete' })).body.code).toBe('media_claim_text');
    const ok = await add({ 'en-AU': 'Start line', 'es-ES': 'Socio oficial de la maratón' });
    expect(ok.status).toBe(201);
    // Written directly (as an older row would be): read leaves the Spanish guarantee out, keeps the rest.
    await t.prisma.raceMediaItem.update({ where: { id: ok.body.id }, data: { caption: { 'en-AU': 'Start line', 'es-ES': 'Plaza garantizada' } } });
    const shown = (await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery[0];
    expect(shown.caption).toEqual({ 'en-AU': 'Start line' });
    await t.prisma.raceMediaItem.update({ where: { id: ok.body.id }, data: { caption: { 'es-ES': 'Socio oficial de la maratón' } } });
    expect((await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery[0].caption).toEqual({ 'es-ES': 'Socio oficial de la maratón' });
    await t.prisma.raceClaim.updateMany({ where: { raceId: r.id }, data: { enabled: false } });
    expect((await anonymous(t).get(`/catalogue/races/${r.slug}`)).body.gallery[0].caption).toEqual({});
  });
});

describe('review round 1: audit in the same transaction', () => {
  it('if the audit line of an upload cannot be written, the image is not ready and no file is left', async () => {
    const r = await newRace(owner);
    const audit = t.app.get(AuditService);
    const real = audit.record.bind(audit);
    const spy = vi.spyOn(audit, 'record').mockImplementation(async (tx, input) => {
      if (input.action === 'catalogue.media.uploaded') throw new Error('audit down');
      return real(tx, input);
    });
    try {
      const res = await owner.upload(r.id, await fx.jpeg(1600, 900, '#0f0f0f'));
      expect(res.status).toBe(503);
    } finally {
      spy.mockRestore();
    }
    const rows = await t.prisma.imageAsset.findMany({ where: { ownerId: r.id } });
    expect(rows.map((a) => a.status)).toEqual(['retired']);
    expect(privFiles(rows[0]!.id)).toEqual([]);
  });

  it('if the audit line of a focal change cannot be written, the row and the files are unchanged', async () => {
    const r = await newRace(owner);
    const img = await approvedImage(owner, r.id, await fx.jpeg(2000, 1200, '#1e1e1e'));
    const before = await assetRow(img.id);
    const files = filesUnder(dirs.files);
    const audit = t.app.get(AuditService);
    const real = audit.record.bind(audit);
    const spy = vi.spyOn(audit, 'record').mockImplementation(async (tx, input) => {
      if (input.action === 'catalogue.media.updated') throw new Error('audit down');
      return real(tx, input);
    });
    try {
      expect((await owner.put(`${base(r.id)}/media/images/${img.id}/focus`, { version: img.version, focusXBp: 100, focusYBp: 100 })).status).toBe(503);
    } finally {
      spy.mockRestore();
    }
    expect(await assetRow(img.id)).toEqual(before);
    expect(filesUnder(dirs.files)).toEqual(files);
    expect(await t.prisma.auditLog.count({ where: { entityId: img.id, action: 'catalogue.media.updated' } })).toBe(1); // the details only
  });
});

describe('review round 1: takedown of a deleted race, CLI, and re-applied reasons', () => {
  it('a takedown works for an image of a deleted race, from the panel and from the command line', async () => {
    const r = await newRace(owner);
    const a = await approvedImage(owner, r.id);
    const b = await approvedImage(owner, r.id);
    expect((await setMain(r.id, a.id, a.version)).status).toBe(200);
    expect((await owner.delete(`/admin/catalogue/races/${r.id}`)).status).toBe(204);
    const res = await owner.post(`${base(r.id)}/media/images/${a.id}/takedown`, { reason: 'Privacy complaint from a runner' });
    expect(res.status).toBe(200);
    expect(res.body.detached).toEqual(['main_image']);
    expect((await assetRow(a.id)).status).toBe('retired');
    const media = t.app.get(RaceMediaService);
    const out = await media.takedownById({ type: 'system', id: null }, b.id, 'Photographer asked us to remove it');
    expect(out.id).toBe(b.id);
    expect((await assetRow(b.id)).status).toBe('retired');
    expect(await t.prisma.auditLog.count({ where: { entityId: b.id, action: 'catalogue.media.taken_down', actorType: 'system' } })).toBe(1);
    const lines: string[] = [];
    expect(await runCli(['media:takedown'], (l) => lines.push(l))).toBe(2);
    expect(await runCli(['media:takedown', '--image', b.id, '--reason', 'x'], (l) => lines.push(l))).toBe(2);
    expect(lines.join('\n')).toMatch(/Usage: media:takedown/);
  });

  it('re-applying after a restore keeps the original reason: a deletion is audited as a deletion, a takedown as a takedown', async () => {
    const r = await newRace(owner);
    const del = await approvedImage(owner, r.id);
    const down = await approvedImage(owner, r.id);
    expect((await owner.delete(`${base(r.id)}/media/images/${del.id}?version=${del.version}`)).status).toBe(204);
    expect((await owner.post(`${base(r.id)}/media/images/${down.id}/takedown`, { reason: 'Copyright complaint' })).status).toBe(200);
    const list = (await assets.retirementsList()).filter((x) => [del.id, down.id].includes(x.id));
    expect(Object.fromEntries(list.map((x) => [x.id, x.reason]))).toEqual({ [del.id]: 'retired', [down.id]: 'takedown' });
    // Simulated restore: both live again.
    const c = await ownerDb.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE image_assets DISABLE TRIGGER image_assets_in_use');
      await c.query(`UPDATE image_assets SET status = 'ready', "retiredAt" = NULL WHERE id = ANY($1::uuid[])`, [[del.id, down.id]]);
      await c.query('ALTER TABLE image_assets ENABLE TRIGGER image_assets_in_use');
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const media = t.app.get(RaceMediaService);
    await assets.retirementsReapply(list, (tx, a, reason) => media.auditReapplied(tx, a, { type: 'system', id: null }, reason));
    const actions = async (id: string) => (await t.prisma.auditLog.findMany({ where: { entityId: id, actorType: 'system' } })).map((x) => x.action);
    expect(await actions(del.id)).toEqual(['catalogue.media.deleted']);
    expect(await actions(down.id)).toEqual(['catalogue.media.taken_down']);
  });
});
