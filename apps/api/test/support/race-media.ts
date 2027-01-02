import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { STATE_HEADERS, type TestApp, createStaff, makeApp, signInStaff } from './auth';
import { raceBody } from './catalogue';
import { jpeg } from './media';
import { daysFromToday } from './trip';

/** Task 15.2a: an app whose private and public media areas are fresh temporary folders. */
export async function mediaApp(env: Record<string, string> = {}) {
  const files = mkdtempSync(join(tmpdir(), 'mt-files-'));
  const pub = mkdtempSync(join(tmpdir(), 'mt-public-media-'));
  const t = await makeApp({ FILE_STORAGE_DIR: files, PUBLIC_MEDIA_DIR: pub, MEDIA_UPLOADS_PER_10_MIN: '100000', ...env });
  return { t, dirs: { files, pub } };
}

/** Every file under a folder, relative to it ('' when the folder is missing). */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split('\\').join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

export interface MediaClient {
  cookie: string;
  staffId: string;
  get: (path: string) => ReturnType<ReturnType<TestApp['http']>['get']>;
  post: (path: string, body?: object) => ReturnType<ReturnType<TestApp['http']>['post']>;
  put: (path: string, body: object) => ReturnType<ReturnType<TestApp['http']>['put']>;
  patch: (path: string, body: object) => ReturnType<ReturnType<TestApp['http']>['patch']>;
  delete: (path: string) => ReturnType<ReturnType<TestApp['http']>['delete']>;
  upload: (raceId: string, body: Buffer, type?: string) => ReturnType<ReturnType<TestApp['http']>['post']>;
}

export async function mediaClient(t: TestApp, opts: { owner?: boolean; permissions?: string[] } = { owner: true }): Promise<MediaClient> {
  const staff = await createStaff(t, opts);
  const cookie = await signInStaff(t, staff);
  return {
    cookie, staffId: staff.id,
    get: (path) => t.http().get(path).set('Cookie', cookie),
    post: (path, body = {}) => t.http().post(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    put: (path, body) => t.http().put(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    patch: (path, body) => t.http().patch(path).set(STATE_HEADERS).set('Cookie', cookie).send(body),
    delete: (path) => t.http().delete(path).set(STATE_HEADERS).set('Cookie', cookie),
    upload: (raceId, body, type = 'image/jpeg') => t.http().post(`/admin/catalogue/races/${raceId}/media/images`).set(STATE_HEADERS).set('Cookie', cookie).set('Content-Type', type).send(body),
  };
}

export async function newRace(c: MediaClient, over: Record<string, unknown> = {}): Promise<{ id: string; slug: string; version: number }> {
  const res = await c.post('/admin/catalogue/races', raceBody(over));
  if (res.status !== 201) throw new Error(`create race failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function publishedRace(c: MediaClient) {
  const r = await newRace(c, { firstEdition: { startDate: daysFromToday(186) } });
  const res = await c.post(`/admin/catalogue/races/${r.id}/status`, { status: 'published', version: r.version });
  if (res.status !== 200) throw new Error(`publish failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; slug: string; version: number };
}

/** Uploads an image and fills the details so it can be used (alt text, own licence, rights confirmed). */
export async function approvedImage(c: MediaClient, raceId: string, body?: Buffer, details: Record<string, unknown> = {}) {
  const up = await c.upload(raceId, body ?? (await jpeg(1600, 900, `#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`)));
  if (up.status !== 201) throw new Error(`upload failed: ${up.status} ${JSON.stringify(up.body)}`);
  const res = await c.patch(`/admin/catalogue/races/${raceId}/media/images/${up.body.id}`, { version: up.body.version, altText: 'Runners on a riverside path at dawn', licence: 'own', rightsConfirmed: true, ...details });
  if (res.status !== 200) throw new Error(`details failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; version: number; width: number; height: number };
}

export const raceVersion = async (t: TestApp, raceId: string) => (await t.prisma.race.findUniqueOrThrow({ where: { id: raceId } })).version;
