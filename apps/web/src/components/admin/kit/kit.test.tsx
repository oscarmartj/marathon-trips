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
    // On confirm, focus moves to a stable, enabled element before the trigger is disabled, then back to the trigger.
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

  // The guard works per button, not per file. Every plain <button> (and link-button) in the admin whose label or handler
  // archives, retires, withdraws, deletes, revokes, voids or erases something must be a ConfirmButton or an ActionButton
  // danger instead. The reviewed exceptions below say why each one may act at once.
  const DESTRUCTIVE_CALL = /method: 'DELETE'|\/(?:revoke|archive|delete|withdraw|cancel|cancel-manual|decline|void|erase|erasure|disable|release|status)\b|\$\{(?:action|event)\}|['"`](?:archive|archived|retired|withdraw|withdrawn|delete|revoke|void|erase|cancel|cancelled|decline|closed|completed)['"`]|\b(?:changeStatus|archive\w*|withdraw\w*|revoke\w*|erase\w*|void\w*|retire\w*|cancel\w*|decline\w*|move)\(/;
  const DESTRUCTIVE_LABEL = /\bt\(\s*[`'"][^`'"]*\.(?:archive|withdraw|delete|revoke|retire|erase|void|disable|remove|decline|release|complete)\w*[`'"]|\.(?:booking|edition|race|order)\.cancel\b/i;
  // Plain <button> elements and every <ActionButton> that is not `danger`: both act at once.
  const plainButtons = (src: string): string[] => [
    ...[...src.matchAll(/<button\b[^>]*?>[\s\S]*?<\/button>/g)].map((m) => m[0]),
    ...[...src.matchAll(/<ActionButton\b[\s\S]*?\/>/g)].map((m) => m[0]).filter((b) => !/\bdanger\b/.test(b)),
  ];
  const offending = (src: string): string[] => plainButtons(src).filter((b) => DESTRUCTIVE_CALL.test(b) || DESTRUCTIVE_LABEL.test(b));

  it('flags each destructive pattern the reviewer found (self-check: the guard fails on all of them)', () => {
    const bad: Record<string, string> = {
      retireOrArchiveByStatus: `<button className="link-button" type="button" onClick={() => void changeStatus(a, x.to)}>{x.label}</button>`,
      deleteByPost: `<button className="link-button" type="button" onClick={() => void change('x', () => api(\`/admin/payments/routing-rules/\${r.id}/delete\`, { method: 'POST' }))}>{t('admin.routing.action.delete')}</button>`,
      deleteRecord: `<button className="btn" type="button" onClick={() => setDeleted(!deleted)}>{deleted ? t('admin.table.record.restore') : t('admin.table.record.delete')}</button>`,
      archiveRuleOrCode: `<button type="button" className="link-button" disabled={runner.busy} onClick={() => void act(audience, r, 'archive')}>{t('admin.pricing.list.archive', { label })}</button>`,
      archivePolicy: `<button className="link-button" type="button" onClick={() => void post('archive', t('x'))}>{t('admin.pricing.cancellation.archive')}</button>`,
      withdrawVersion: `<button type="button" className="btn" onClick={async () => { await runner.run(() => api(\`/admin/pricing/price-versions/\${id}/withdraw\`, { method: 'POST' })); }}>{t('admin.pricing.detail.withdrawButton')}</button>`,
      plainDelete: `<button type="button" onClick={() => api('/x', { method: 'DELETE' })}>Go</button>`,
      revoke: `<button type="button" onClick={() => api(\`/k/\${id}/revoke\`, { method: 'POST' })}>Go</button>`,
    };
    // Round 2: an ActionButton without danger that sets a terminal status, a booking cancel, a plain status move.
    Object.assign(bad, {
      editionStatusAction: `<ActionButton key={s} text={t(\`admin.catalogue.editionStatusActions.\${s}\`)} run={() => api(\`/admin/catalogue/editions/\${id}/status\`, { method: 'POST', body: { status: s } })} onDone={reload} />`,
      bookingCancel: `<button className="btn" type="button" onClick={() => void cancel()}>{t('admin.crm.booking.cancel')}</button>`,
      complaintMove: `<button key={s} type="button" className="btn" onClick={() => void move(s)}>{label}</button>`,
    });
    for (const [name, snippet] of Object.entries(bad)) expect(offending(snippet), name).toHaveLength(1);
    // And the confirmed form passes: the same call inside ConfirmButton is not a plain button.
    expect(offending(`<ConfirmButton text={t('admin.pricing.list.archive')} onConfirm={async () => { await act(a, r, 'archive'); }} />`)).toHaveLength(0);
  });

  // Reviewed, one by one: a plain button that may act at once, and why. A new destructive button is not on this list, so it
  // fails the test until it is a ConfirmButton (or is reviewed and added here with its reason).
  const REVIEWED: ReadonlyArray<{ file: string; has: string; why: string }> = [
    { file: 'automations/automation-detail.tsx', has: 'void disable()', why: 'switching a rule off is undone by switching it on; nothing is deleted' },
    { file: 'automations/rule-editor.tsx', has: 'onRemove', why: 'edits the unsaved draft of a rule; nothing happens until Save' },
    { file: 'catalogue/edition-itinerary-section.tsx', has: 'draft.days.filter', why: 'edits an unsaved draft' },
    { file: 'catalogue/race-story-section.tsx', has: 'draft.facts.filter', why: 'edits an unsaved draft' },
    { file: 'catalogue/race-story-section.tsx', has: 'draft.know.filter', why: 'edits an unsaved draft' },
    { file: 'catalogue/featured-races-panel.tsx', has: 'featured.removeLabel', why: 'takes a race off a list; adding it again is one click' },
    { file: 'catalogue/race-collections-panel.tsx', has: 'collections.removeLabel', why: 'takes a race out of a collection; adding it again is one click' },
    { file: 'catalogue/race-media/image-card.tsx', has: 'actions.removeMain', why: 'unsets the main image; choosing it again is one click' },
    { file: 'catalogue/race-media/image-card.tsx', has: 'delete-wh', why: 'only opens the ConfirmDialog of the image card' },
    { file: 'crm/amendments.tsx', has: 'setTraveller(ri, ti, null)', why: 'edits an unsaved change request' },
    { file: 'crm/transfers.tsx', has: 'setVoiding(p.id)', why: 'only opens the form that asks for a reason' },
    { file: 'crm/transfers.tsx', has: 'transfers.voidConfirm', why: 'the submit of that form: a reason is required, then the authenticator code' },
    { file: 'gateways-panel.tsx', has: 'confirming.account', why: 'is itself the second confirmation about lost payment coverage' },
    { file: 'pricing/cancellation-policies.tsx', has: 'editing.filter', why: 'edits an unsaved draft of tiers' },
    { file: 'pricing/preview-panel.tsx', has: 'filter(', why: 'edits the preview form; nothing is stored' },
    { file: 'privacy-panel.tsx', has: 'void erase()', why: 'disabled until its own confirmation box is ticked, then the authenticator code' },
    { file: 'suppliers/supplier-payments.tsx', has: 'payments.void', why: 'the submit of a form that requires a written reason, then the authenticator code' },
    { file: 'table/filters-bar.tsx', has: 'filters.remove', why: 'removes a search filter on screen' },
    { file: 'table/views-menu.tsx', has: 'disabled>', why: 'a disabled placeholder; the live delete is a ConfirmButton' },
    { file: 'templates/templates-panel.tsx', has: 'confirmArchive', why: 'the second step of its own inline question' },
    { file: 'templates/templates-panel.tsx', has: 'setConfirming(d.key)', why: 'only opens that inline question' },
    { file: 'complaints/complaint-detail.tsx', has: 'void move(s)', why: 'only the non-final moves reach this button (acknowledged, investigating, reopen); closed and withdrawn are a ConfirmButton and resolved is a form with a required summary' },
    { file: 'content/content-manager.tsx', has: 'unpublishItem', why: 'publish and unpublish undo each other' },
    { file: 'suppliers/supplier-detail.tsx', has: 'costs.markDue', why: 'planned and due undo each other; cancelling a cost is a danger ActionButton' },
    { file: 'gateways-panel.tsx', has: 'changeStatus(a, x.to)', why: 'the pause and resume buttons only: retire and archive are a ConfirmButton (checked below)' },
    { file: 'routing-panel.tsx', has: 'enabled: !r.enabled', why: 'switching a rule on or off is undone by switching it back; a coverage-loss question follows when it matters' },
  ];
  const isReviewed = (f: string, b: string) => REVIEWED.some((r) => r.file === f && b.includes(r.has));

  it('has no plain button anywhere in the admin that archives, retires, withdraws, deletes, revokes or erases', () => {
    const found = sources
      .filter(({ f }) => !f.startsWith('kit/') && f !== 'catalogue/kit.tsx')
      .flatMap(({ f, s }) => offending(s).filter((b) => !isReviewed(f, b)).map((b) => `${f}: ${b.replace(/\s+/g, ' ').slice(0, 140)}`));
    expect(found).toEqual([]);
  });

  it('keeps every reviewed exception real: each one still matches a plain button that the guard would flag', () => {
    for (const r of REVIEWED) {
      const s = sources.find((x) => x.f === r.file)?.s;
      expect(s, `${r.file} exists`).toBeDefined();
      expect(offending(s!).some((b) => b.includes(r.has)), `${r.file}: ${r.has}`).toBe(true);
    }
  });

  it('gives retire and archive of a payment account a ConfirmButton, and only pause and resume the plain button', () => {
    const src = sources.find((x) => x.f === 'gateways-panel.tsx')!.s;
    expect(src).toMatch(/x\.to === 'retired' \|\| x\.to === 'archived' \? \(\s*<ConfirmButton[\s\S]*?\) : \(\s*<button[\s\S]*?changeStatus\(a, x\.to\)/);
    const routing = sources.find((x) => x.f === 'routing-panel.tsx')!.s;
    expect(routing).toMatch(/<ConfirmButton[^\n]*routing-rules\/\$\{r\.id\}\/delete/);
  });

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
