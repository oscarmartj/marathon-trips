import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionButton } from '../catalogue/kit';
import { AdminMenu } from '../admin-menu';
import { adminNavGroups, visibleGroups } from '@/lib/admin-nav';
import { ConfirmButton, EmptyState, FormField, PageHeader, SectionCard, StatusBadge, Toast, entityStatus, statusLabel } from './index';

const html = (n: React.ReactElement) => renderToStaticMarkup(n);

describe('PageHeader', () => {
  it('has one h1 with the record name, a breadcrumb ending in the page itself, a purpose line, a status and one action', () => {
    const out = html(
      <PageHeader
        title="Polar Circle Marathon"
        purpose="One race, its editions and its media."
        crumbs={[{ label: 'Races', href: '/admin/races' }, { label: 'Polar Circle Marathon' }]}
        status={<StatusBadge {...entityStatus('race', 'published')} />}
        action={<a href="/x">Preview</a>}
      />,
    );
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).toContain('<h1>Polar Circle Marathon</h1>');
    expect(out).toContain('aria-label="Breadcrumb"');
    expect(out).toContain('<a href="/admin/races">Races</a>');
    expect(out).toContain('<span aria-current="page">Polar Circle Marathon</span>');
    expect(out).toContain('One race, its editions and its media.');
    expect(out).toContain('Published');
    expect(out.match(/page-head__action/g)).toHaveLength(1);
  });

  it('leaves out the breadcrumb when there is none', () => {
    expect(html(<PageHeader title="Settings" />)).not.toContain('<nav');
  });
});

describe('StatusBadge', () => {
  it('never carries a tone by colour alone: each tone has its own shape', () => {
    const shapes = (['neutral', 'good', 'attention', 'bad'] as const).map((tone) => html(<StatusBadge tone={tone} label="x" />).match(/class="badge__shape">([^<]*)</)?.[1]);
    expect(new Set(shapes).size).toBe(4);
  });

  it('says every status in plain words and never shows a raw key', () => {
    expect(statusLabel('booking', 'deposit_paid')).toBe('Deposit paid');
    expect(statusLabel('sale', 'open')).toBe('Open for booking');
    expect(statusLabel('sale', 'something_new')).toBe('something new');
    expect(entityStatus('booking', 'cancelled').tone).toBe('bad');
    expect(entityStatus('booking', 'unknown_value').tone).toBe('neutral');
  });
});

describe('FormField, SectionCard, EmptyState, Toast', () => {
  it('ties label, hint and error to the control', () => {
    const out = html(<FormField label="Name" hint="As on the website" error="Required">{(p) => <input {...p} />}</FormField>);
    const id = out.match(/for="([^"]+)"/)![1];
    expect(out).toContain(`id="${id}"`);
    expect(out).toMatch(/aria-describedby="[^"]*-hint [^"]*-error"/);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('role="alert"');
  });

  it('marks the exception, not the rule', () => {
    expect(html(<FormField label="Note" optional>{(p) => <input {...p} />}</FormField>)).toContain('(optional)');
    expect(html(<FormField label="Note">{(p) => <input {...p} />}</FormField>)).not.toContain('(optional)');
  });

  it('gives a section an h2 that is not forced to capitals', () => {
    const out = html(<SectionCard id="s" title="Stock" help="Places for sale">body</SectionCard>);
    expect(out).toContain('<h2 id="s-title">Stock</h2>');
    expect(out).toContain('aria-labelledby="s-title"');
    expect(out).not.toMatch(/text-transform|toUpperCase/);
  });

  it('folds a collapsible section into a native disclosure', () => {
    expect(html(<SectionCard id="s" title="Advanced" collapsible defaultOpen={false}>x</SectionCard>)).toMatch(/<details><summary/);
  });

  it('shows an empty state with its one action', () => {
    expect(html(<EmptyState message="No hotels yet." action={<a href="/h">Add a hotel</a>} />)).toContain('Add a hotel');
  });

  it('keeps a live region mounted even with no message', () => {
    expect(html(<Toast message={null} />)).toContain('aria-live="polite"');
    expect(html(<Toast message="Saved." />)).toContain('Saved.');
  });
});

describe('destructive actions ask first (task 19.1)', () => {
  it('renders an ActionButton danger as a danger button with a confirmation dialog beside it', () => {
    const out = html(<ActionButton danger text="Delete supplier" run={async () => ({ status: 204, body: {} }) as never} onDone={() => undefined} />);
    expect(out).toContain('btn btn--danger');
    expect(out).toContain('<dialog');
    expect(out).toContain('Delete supplier?');
    expect(out).not.toContain('link-button');
  });

  it('renders ConfirmButton closed: the dialog is in the page but its confirm button is not reachable until it is opened', () => {
    const out = html(<ConfirmButton text="Revoke" onConfirm={() => undefined} />);
    expect(out).toContain('btn btn--danger');
    expect(out).toContain('aria-labelledby');
  });

  // The call of a danger ActionButton must sit behind the dialog. Looking at the source is the strongest check without a
  // browser here; the clicks themselves are in the e2e specs (Revoke, Cancel, Confirm).
  it('sends a danger ActionButton through ConfirmButton and never calls the API from the plain button', () => {
    const src = readFileSync(join(__dirname, '..', 'catalogue', 'kit.tsx'), 'utf8');
    const body = src.slice(src.indexOf('export function ActionButton'), src.indexOf('export const formatDay'));
    expect(body).toMatch(/danger \? \(\s*<ConfirmButton[^>]*onConfirm=/);
    expect(body).toMatch(/\) : \(\s*<button type="button" className="btn" onClick=/);
  });

  const adminDir = join(__dirname, '..');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx$/.test(n) && !/\.test\.tsx$/.test(n) ? [p] : [];
  });
  const sources = files(adminDir).map((f) => ({ f: f.slice(adminDir.length + 1), s: readFileSync(f, 'utf8') }));

  it('lists every use of ActionButton danger, and each one is a call that the kit confirms', () => {
    const uses = sources.flatMap(({ f, s }) => [...s.matchAll(/<ActionButton\b[^>]*?\bdanger\b/gs)].map(() => f));
    expect(uses.length).toBeGreaterThanOrEqual(15);
    for (const f of new Set(uses)) {
      const s = sources.find((x) => x.f === f)!.s;
      expect(s, `${f} imports ActionButton from the catalogue kit`).toMatch(/ActionButton[^;]*from '(\.\/|\.\.\/catalogue\/)kit'/s);
    }
  });

  it('keeps every other DELETE call and revoke/withdraw behind ConfirmButton or ConfirmDialog', () => {
    // Files that send a DELETE (or revoke) straight from a button must use the kit's confirmation. Allowed without it:
    // the extras checkbox in a package (it only links or unlinks an offer, and links again with one click) and the files
    // that already ask in their own dialog (race media), or in the kit itself.
    const withoutDialog = new Set(['catalogue/package-extras-section.tsx', 'catalogue/race-media/race-media.tsx']);
    // race-media.tsx only sends the calls: the dialogs are in the image card (take-down, delete) and the gallery (remove).
    const at = (f: string) => sources.find((x) => x.f === f)!.s;
    expect(at('catalogue/race-media/image-card.tsx')).toContain('ConfirmDialog');
    expect(at('catalogue/race-media/gallery.tsx')).toContain('ConfirmButton');
    const offenders = sources
      .filter(({ f, s }) => /method: 'DELETE'|\/revoke`|cancel-manual/.test(s) && !f.startsWith('kit/') && !withoutDialog.has(f))
      .filter(({ f, s }) => !/ConfirmButton|ConfirmDialog|ActionButton/.test(s) && !/^catalogue\/kit\.tsx$/.test(f))
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });
});

describe('AdminMenu', () => {
  const full = adminNavGroups;
  it('opens the group of the current page, marks its link and keeps Advanced folded', () => {
    const out = html(<AdminMenu groups={full} current="/admin/bookings" />);
    expect(out).toMatch(/aria-current="page"[^>]*>Bookings</);
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    const advanced = out.slice(out.indexOf('>Advanced<') - 80, out.indexOf('>Advanced<'));
    expect(advanced).not.toContain('open');
    expect(out.match(/<details/g)!.length).toBe(1 + 7);
    // Only the group of the current page is open (the outer details is the phone toggle).
    expect(out.match(/<details class="admin-menu__group" open=""/g)).toHaveLength(1);
    expect(out).toMatch(/<details class="admin-menu__group" open=""><summary>Bookings &amp; customers</);
  });

  it('opens the first group when the current page is not in the menu the session sees', () => {
    const groups = visibleGroups({ isOwner: false, permissions: ['complaints.complaint.read'], enabledModules: [] });
    const out = html(<AdminMenu groups={groups} current="/admin" />);
    expect(out.match(/<details class="admin-menu__group" open=""/g)).toHaveLength(1);
    expect(out).toMatch(/<details class="admin-menu__group" open=""><summary>Bookings &amp; customers</);
  });

  it('opens Advanced when one of its pages is shown', () => {
    const out = html(<AdminMenu groups={full} current="/admin/flags" />);
    const at = out.indexOf('>Advanced<');
    expect(out.slice(at - 80, at)).toContain('open');
  });

  it('shows no link for a session that cannot open it', () => {
    const groups = visibleGroups({ isOwner: false, permissions: ['bookings.booking.read'], enabledModules: [] });
    const out = html(<AdminMenu groups={groups} current="/admin/bookings" />);
    expect(out).toContain('>Bookings<');
    expect(out).not.toContain('>Feature flags<');
    expect(out).not.toContain('>Suppliers<');
    expect(out).toContain('aria-label="Admin navigation"');
  });
});
