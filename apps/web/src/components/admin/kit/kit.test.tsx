import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionButton } from '../catalogue/kit';
import { AdminMenu } from '../admin-menu';
import { adminNavGroups, visibleGroups } from '@/lib/admin-nav';
import { runConfirmed } from './confirm-dialog';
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
  it('renders an ActionButton danger as a danger button; its dialog is portalled out, so it never sits inside a span or paragraph', () => {
    const out = html(<ActionButton danger text="Delete supplier" run={async () => ({ status: 204, body: {} }) as never} onDone={() => undefined} />);
    expect(out).toContain('btn btn--danger');
    expect(out).not.toContain('link-button');
    // Static markup has no dialog at all: it is created on the document body after mount (valid DOM nesting).
    expect(out).not.toContain('<dialog');
    const src = readFileSync(join(__dirname, 'confirm-dialog.tsx'), 'utf8');
    expect(src).toMatch(/createPortal\(\s*<dialog[\s\S]*document\.body/);
  });

  it('renders ConfirmButton as a danger button with its label', () => {
    const out = html(<ConfirmButton text="Revoke" onConfirm={() => undefined} />);
    expect(out).toContain('btn btn--danger');
    expect(out).toContain('>Revoke<');
  });

  // Focus (WCAG 2.4.3): no DOM here, so the source is checked; the e2e specs press Cancel and Confirm.
  it('puts initial focus on Cancel, never on the dangerous button, and keeps focus on an enabled element afterwards', () => {
    const src = readFileSync(join(__dirname, 'confirm-dialog.tsx'), 'utf8');
    expect(src).toMatch(/showModal\(\);\s*cancelRef\.current\?\.focus\(\)/);
    expect(src).toMatch(/<button ref=\{cancelRef\}[^>]*onClick=\{onCancel\}/);
    expect(src).not.toMatch(/autoFocus/);
    // On confirm, the modal closes at once (the page stops being inert), and only then does focus move: to a stable,
    // enabled element before the trigger is disabled, then back to the trigger. The e2e spec holds the request and checks
    // focus in between (admin-integrations).
    expect(src).toMatch(/confirmed\.current = true;[\s\S]*?ref\.current\?\.close\(\);[\s\S]*?onConfirm\(\);/);
    expect(src).toMatch(/setOpen\(false\);[\s\S]*landing\.current\?\.focus\(\);[\s\S]*setBusy\(true\)/);
    expect(src).toMatch(/<span ref=\{landing\} tabIndex=\{-1\}/);
    expect(src).toMatch(/trigger\.current\.focus\(\)/);
    // If the action removes the button (a deleted row), focus goes to the main region, not the page body.
    expect(src).toMatch(/confirmed\.current && [^\n]*getElementById\('main'\)\?\.focus\(\)/);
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

  // Which requests must be confirmed, and that each is reached only through the confirmation, is checked request by
  // request in mutations.registry.test.ts (it replaced the per-button word matching of rounds 1 to 3).

  it('keeps the dialogs of race media and the kit in place', () => {
    const at = (f: string) => sources.find((x) => x.f === f)!.s;
    expect(at('catalogue/race-media/image-card.tsx')).toContain('ConfirmDialog');
    expect(at('catalogue/race-media/gallery.tsx')).toContain('ConfirmButton');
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

describe('a confirmed action that throws (review 19.9)', () => {
  it('shows the kit\'s plain failure instead of failing silently, and the action\'s own message otherwise', async () => {
    await expect(runConfirmed(async () => { throw new TypeError('Failed to fetch'); })).resolves.toBe('That could not be done. Check your connection and try again.');
    await expect(runConfirmed(() => { throw new Error('bug'); })).resolves.toBe('That could not be done. Check your connection and try again.');
    await expect(runConfirmed(async () => 'This stock is in use.')).resolves.toBe('This stock is in use.');
    await expect(runConfirmed(async () => undefined)).resolves.toBeNull();
    await expect(runConfirmed(() => undefined)).resolves.toBeNull();
  });
});
