import { afterEach, describe, expect, it, vi } from 'vitest';

// Task 15.2a: the purge route revalidates race pages, the race list, the featured list and the home page; /media reaches
// the API's development route when there is no Caddy in front.
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('next/cache', () => cache);

afterEach(() => {
  vi.unstubAllGlobals();
  cache.revalidatePath.mockReset();
  cache.revalidateTag.mockReset();
});

describe('POST /admin/races/media/refresh (route)', () => {
  it('purges the race pages, the race list, the featured list and the home page for a member of staff with the permission', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ isOwner: false, permissions: ['catalogue.media.manage'] })));
    const { POST } = await import('@/app/admin/(panel)/races/media/refresh/route');
    const res = await POST(new Request('http://localhost:3000/admin/races/media/refresh', { method: 'POST', headers: { origin: 'http://localhost:3000', 'x-mt-csrf': '1', cookie: 'mt_staff_session=a' } }));
    expect(res.status).toBe(200);
    expect(cache.revalidatePath.mock.calls).toEqual([['/[locale]/races/[slug]', 'page'], ['/[locale]/races', 'page'], ['/[locale]', 'page']]);
    expect(cache.revalidateTag.mock.calls).toEqual([['featured-races', { expire: 0 }]]);
  });

  it('purges nothing without the permission', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ isOwner: false, permissions: ['catalogue.race.manage'] })));
    const { POST } = await import('@/app/admin/(panel)/races/media/refresh/route');
    const res = await POST(new Request('http://localhost:3000/admin/races/media/refresh', { method: 'POST', headers: { origin: 'http://localhost:3000', 'x-mt-csrf': '1', cookie: 'mt_staff_session=a' } }));
    expect(res.status).toBe(403);
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('/media without Caddy', () => {
  it('is rewritten to the API development route, keeping the file path', async () => {
    const { mediaRewrites } = await import('../../next.config.mjs' as string);
    expect(mediaRewrites('http://api:4000/')).toEqual([{ source: '/media/:path*', destination: 'http://api:4000/public/media/:path*' }]);
    expect(mediaRewrites('http://localhost:4000')[0].destination).toBe('http://localhost:4000/public/media/:path*');
  });
});
