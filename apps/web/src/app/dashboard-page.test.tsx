import { DASHBOARD_NEEDS_PERMISSIONS } from '@mt/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readiness } from '@/lib/pay-readiness.fixtures';
import type { DashboardNeedsYou, DashboardView } from '@mt/shared';
import { DashboardSections } from '@/components/admin/dashboard/dashboard-panel';
import { presentSections } from '@/lib/dashboard-panel';
import { messageCatalogue } from '@/lib/i18n';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const full: DashboardView = {
  today: '2026-11-13',
  generatedAt: '2026-11-13T04:00:00.000Z',
  sections: {
    newRequests: { total: 3, items: [{ id: 'b1', reference: 'MT-4YRAQQ', requestedAt: '2026-11-12T00:00:00.000Z', requestExpiresAt: '2026-11-19T00:00:00.000Z', raceName: 'Fremantle Run', year: 2027, packageName: 'Race weekend' }] },
    pendingPayments: {
      overdue: 1, dueSoon: 2, horizonDays: 14, truncated: false,
      items: [
        { bookingId: 'b2', reference: 'MT-4YRAQR', kind: 'balance', sequence: 2, dueDate: '2026-11-10', amountDueMinor: '98765', currency: 'AUD', overdue: true },
        { bookingId: 'b3', reference: 'MT-4YRAQS', kind: 'deposit', sequence: 1, dueDate: '2026-11-20', amountDueMinor: '100000', currency: 'AUD', overdue: false },
      ],
    },
    tasks: { overdue: 1, dueSoon: 2, items: [{ id: 't1', title: 'Chase the hotel', dueAt: '2026-11-12T00:00:00.000Z', overdue: true }] },
    stock: { lowCount: 2, items: [{ id: 'p1', kind: 'entry', label: 'Marathon entries', capacity: 40, remaining: 0, lowStock: true, editionId: 'e1', year: 2027, raceName: 'Fremantle Run' }, { id: 'p2', kind: 'room', label: 'Twin rooms', capacity: 20, remaining: 3, lowStock: true, editionId: 'e1', year: 2027, raceName: 'Fremantle Run' }] },
    subscribers: { confirmed: 40, pending: 5, races: [{ raceId: 'r1', slug: 'fremantle', raceName: 'Fremantle Run', confirmed: 40, pending: 5 }] },
  },
};

describe('the staff start page', () => {
  it('shows the counts and lists the API sent, with links into the panel', () => {
    const html = renderToStaticMarkup(<DashboardSections view={full} />);
    const t = text(html);
    expect(t).toContain('Requests waiting for an answer: 3.');
    expect(t).toContain('Overdue: 1. Falling due in the next 14 days: 2.');
    expect(t).toContain('Running low or sold out: 2.');
    expect(t).toContain('Confirmed: 40. Waiting to confirm: 5.');
    expect(t).toContain('Fremantle Run 2027: Race weekend');
    for (const href of ['/admin/bookings/b1', '/admin/bookings/b2', '/admin/editions/e1', '/admin/races/r1', '/admin/tasks']) expect(html).toContain(`href="${href}"`);
  });

  it('shows amounts exactly as the API stated them, never added up', () => {
    const t = text(renderToStaticMarkup(<DashboardSections view={full} />));
    expect(t).toContain('AUD 987.65');
    expect(t).toContain('AUD 1,000.00');
    expect(t).not.toContain('AUD 1,987.65');
  });

  it('marks overdue and sold out in words, not only by colour', () => {
    const t = text(renderToStaticMarkup(<DashboardSections view={full} />));
    expect(t).toContain('Overdue');
    expect(t).toContain('Sold out');
    expect(t).toContain('Low');
    expect(t).toContain('3 of 20');
  });

  it('has one h2 per section (the "Needs you" list and the five details), a caption on every table and column headers with a scope', () => {
    const html = renderToStaticMarkup(<DashboardSections view={full} />);
    expect(html.match(/<h2/g)).toHaveLength(6);
    expect(html.match(/<table/g)).toHaveLength(5);
    expect(html.match(/<caption>/g)).toHaveLength(5);
    expect(html).not.toMatch(/<th>/);
    expect(html).toMatch(/<section aria-labelledby="dash-requests-title"/);
  });

  it('leaves out the sections the API left out, and says so when there are none', () => {
    const onlyTasks: DashboardView = { ...full, sections: { tasks: full.sections.tasks } };
    expect(presentSections(onlyTasks)).toEqual(['tasks']);
    const t = text(renderToStaticMarkup(<DashboardSections view={onlyTasks} />));
    expect(t).toContain('Tasks due');
    expect(t).not.toContain('Payments to collect');
    const none = text(renderToStaticMarkup(<DashboardSections view={{ ...full, sections: {} }} />));
    expect(none).toContain('Your role does not include any start page sections');
  });

  it('summaries are plain text: no live regions that a screen reader would announce on every load', () => {
    expect(renderToStaticMarkup(<DashboardSections view={full} />)).not.toContain('role="status"');
  });

  it('a section with nothing in it is not shown at all, and the list says all clear', () => {
    const html = renderToStaticMarkup(<DashboardSections view={{ ...full, sections: { newRequests: { total: 0, items: [] }, subscribers: { confirmed: 0, pending: 0, races: [] }, tasks: { overdue: 0, dueSoon: 0, items: [] } } }} />);
    const t = text(html);
    expect(t).toContain('Needs you');
    expect(t).toContain('Nothing needs you in the areas you can see.');
    expect(t).not.toContain('Requests waiting for an answer');
    expect(t).not.toContain('Alert subscribers by race');
    expect(html).not.toContain('<table');
    expect(html.match(/<h2/g)).toHaveLength(1);
  });

  it('with nothing waiting it offers the first steps it was given, each a link', () => {
    const steps = [{ href: '/admin/races', label: 'Add a race', hint: 'Start with the race.' }];
    const html = renderToStaticMarkup(<DashboardSections view={{ ...full, sections: { tasks: { overdue: 0, dueSoon: 0, items: [] } } }} steps={steps} />);
    expect(html).toContain('<a href="/admin/races">Add a race</a>');
    // With something waiting, the steps stay out of the way.
    const busy = renderToStaticMarkup(<DashboardSections view={full} steps={steps} />);
    expect(busy).not.toContain('Where to go next');
  });

  it('"Needs you" merges the sections and the extra sources into one-line actions with a count and a link', () => {
    const extra: DashboardNeedsYou = {
      today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z',
      parts: { complaints: { toAcknowledge: 2, overdueToResolve: 0 }, goLive: { openPackages: 1, openButHidden: 1, firstHiddenEditionId: 'e9', termsPublished: true }, payment: { readiness: readiness() } },
    };
    const html = renderToStaticMarkup(<DashboardSections view={full} extra={extra} />);
    const list = html.slice(html.indexOf('<ul class="needs-you"'), html.indexOf('</ul>'));
    const t = text(list);
    expect(t).toContain('3 Booking requests to approve');
    expect(t).toContain('2 Complaints to acknowledge');
    expect(t).toContain('Packages open for booking that visitors cannot see yet');
    expect(list).toContain('href="/admin/editions/e9"');
    expect(list).toContain('href="/admin/complaints"');
    expect(list).not.toContain('Countries where customers have no way to pay');
  });

  it('never says "all clear" when part of the list did not arrive, and qualifies it when some sources are hidden by permission', () => {
    const none = { ...full, sections: { tasks: { overdue: 0, dueSoon: 0, items: [] } } } as DashboardView;
    const failed = renderToStaticMarkup(<DashboardSections view={none} needsFailed />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('could not be loaded');
    expect(failed).not.toContain('All clear');
    expect(failed).not.toContain('Nothing needs you');
    const partial = text(renderToStaticMarkup(<DashboardSections view={none} extra={{ today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z', parts: { complaints: { toAcknowledge: 0, overdueToResolve: 0 } } }} />));
    expect(partial).toContain('Nothing needs you in the areas you can see.');
    expect(partial).not.toContain('All clear');
    const everyPart = Object.fromEntries(Object.keys(DASHBOARD_NEEDS_PERMISSIONS).map((k) => [k, {}])) as unknown as DashboardNeedsYou['parts'];
    const everySection = { newRequests: { total: 0, items: [] }, pendingPayments: { overdue: 0, dueSoon: 0, horizonDays: 14, truncated: false, items: [] }, tasks: { overdue: 0, dueSoon: 0, items: [] }, stock: { lowCount: 0, items: [] }, subscribers: { confirmed: 0, pending: 0, races: [] } } as unknown as DashboardView['sections'];
    const everything = text(renderToStaticMarkup(<DashboardSections view={{ ...full, sections: everySection }} extra={{ today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z', parts: everyPart }} />));
    expect(everything).toContain('All clear: nothing needs you right now.');
  });

  it('lists the customers behind the email lines, only when a line needs it, and says when the list could not be read', () => {
    const base = { today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z' };
    const none: DashboardView = { ...full, sections: {} };
    const trouble = { ...base, items: [{ customerId: 'c1', name: 'Sam Runner', failed: 2, stuckQueued: 0 }, { customerId: 'c2', name: 'Alex Pacer', failed: 0, stuckQueued: 1 }], more: true };
    const withMail = { ...base, parts: { emails: { failed: 2, stuckQueued: 1 } } };
    const shown = renderToStaticMarkup(<DashboardSections view={none} extra={withMail} emailTrouble={trouble} />);
    expect(shown).toContain('id="dash-emails"');
    expect(shown).toContain('href="#dash-emails"');
    for (const href of ['/admin/customers/c1', '/admin/customers/c2']) expect(shown).toContain(`href="${href}"`);
    expect(text(shown)).toContain('Sam Runner');
    expect(text(shown)).toContain('Only the 10 newest customers are listed');
    const failed = text(renderToStaticMarkup(<DashboardSections view={none} extra={withMail} emailTroubleFailed />));
    expect(failed).toContain('The list of affected customers could not be loaded');
    const clear = renderToStaticMarkup(<DashboardSections view={none} extra={{ ...base, parts: { emails: { failed: 0, stuckQueued: 0 } } }} />);
    expect(clear).not.toContain('id="dash-emails"');
  });

  it('every message the page uses exists', () => {
    const cat = messageCatalogue() as { admin: { dashboard: Record<string, unknown> } };
    expect(Object.keys(cat.admin.dashboard).sort()).toEqual(['emailTrouble', 'intro', 'needs', 'nothingToShow', 'payments', 'requests', 'stock', 'subscribers', 'tasks', 'title']);
  });
});
