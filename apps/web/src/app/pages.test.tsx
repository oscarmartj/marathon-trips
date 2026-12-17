import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes, publicRoutes } from '@/lib/routes';
import { SLUG, stubCatalogue } from '@/test/catalogue-fixtures';
import { resolveAsync } from '@/test/resolve-async';

// The admin page frame reads the staff session and record names on the server. These tests have no request, so the session is an
// owner's and the names come back empty (the pages then keep their generic titles).
vi.mock('@/lib/server-session', () => ({
  getStaffSession: async () => ({ userId: 'u', email: 'o@example.com', isOwner: true, permissions: [], stepUpValidUntil: null, stepUpBySession: false, freshCodeRequired: [], enabledModules: ['automations', 'integrations', 'keydates', 'reports', 'suppliers'] }),
}));

type PageModule = { default: (props: { params: Promise<{ slug: string; kind: string }>; searchParams: Promise<Record<string, string>> }) => unknown };

// Catalogue pages read the public API; the tests give them a fixed answer. The edition and package parameters are what the builder page needs (other pages ignore them).
beforeEach(() => {
  stubCatalogue();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function render(file: string) {
  const mod = (await import(/* @vite-ignore */ `./${file.replace(/\.tsx$/, '')}`)) as PageModule;
  const element = await mod.default({ params: Promise.resolve({ slug: SLUG, kind: 'pages' }), searchParams: Promise.resolve({ edition: '2027', package: 'classic' }) });
  return renderToStaticMarkup((await resolveAsync(element as never)) as never);
}

describe.each([...publicRoutes, ...adminRoutes])('page $path', (route) => {
  it('renders exactly one h1 and no empty links or images without alt text', async () => {
    const html = await render(route.file);
    expect(html.match(/<h1[ >]/g)?.length).toBe(1);
    expect(html).not.toMatch(/<a [^>]*>\s*<\/a>/);
    expect(html).not.toMatch(/<img(?![^>]*\balt=)/);
  });
});

describe('page content', () => {
  it('marks every legal page as pending legal review, visibly', async () => {
    for (const r of publicRoutes.filter((x) => x.footer === 'legal')) {
      expect(await render(r.file)).toContain('pending legal review');
    }
  });

  it('marks the current admin page with aria-current', async () => {
    expect(await render('admin/(panel)/bookings/page.tsx')).toMatch(/aria-current="page" href="\/admin\/bookings"/);
  });

  it('makes no accreditation or guaranteed-entry claims', async () => {
    for (const r of publicRoutes) {
      expect(await render(r.file)).not.toMatch(/official (partner|operator)|guaranteed entry|accredited/i);
    }
  });
});
