import { DASHBOARD_NEEDS_PERMISSIONS, DASHBOARD_PERMISSIONS } from '@mt/shared';
import { describe, expect, it } from 'vitest';
import { nobodyCanPay } from './pay-readiness.fixtures';
import type { DashboardNeedsYou, DashboardView } from '@mt/shared';
import { SECTION_ORDER, type NeedsLine, bookingPath, detailSections, editionPath, formatInstant, hasAnySource, needsYouLines, racePath, seesEverySource, tripLine } from './dashboard-panel';

describe('start page helpers', () => {
  it('orders every section the API can send, once', () => {
    expect([...SECTION_ORDER].sort()).toEqual(Object.keys(DASHBOARD_PERMISSIONS).sort());
  });

  it('formats instants in Brisbane time and builds panel paths', () => {
    expect(formatInstant('2026-11-13T04:30:00.000Z')).toMatch(/13 Nov 2026,? 2:30\s?pm/);
    expect(tripLine('Fremantle Run', 2027)).toBe('Fremantle Run 2027');
    expect([bookingPath('b'), editionPath('e'), racePath('r')]).toEqual(['/admin/bookings/b', '/admin/editions/e', '/admin/races/r']);
  });
});

describe('the "Needs you" list', () => {
  const view = (sections: DashboardView['sections']): DashboardView => ({ today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z', sections });
  const extra = (parts: DashboardNeedsYou['parts']): DashboardNeedsYou => ({ today: '2026-11-13', generatedAt: '2026-11-13T04:00:00.000Z', parts });
  const keys = (lines: NeedsLine[]) => lines.map((l) => l.key);

  it('has no lines when every source is empty or missing', () => {
    expect(needsYouLines(null, null)).toEqual([]);
    expect(needsYouLines(view({}), extra({}))).toEqual([]);
    expect(needsYouLines(view({ newRequests: { total: 0, items: [] }, tasks: { overdue: 0, dueSoon: 0, items: [] } }), extra({ complaints: { toAcknowledge: 0, overdueToResolve: 0 }, waitlist: { openOffers: 0, expiringSoon: 0 }, emails: { stuckQueued: 0, failed: 0 } }))).toEqual([]);
  });

  it('merges every source, what stops customers booking first, then overdue, then coming up', () => {
    const lines = needsYouLines(
      view({
        newRequests: { total: 3, items: [] },
        pendingPayments: { overdue: 1, dueSoon: 2, horizonDays: 14, truncated: false, items: [] },
        tasks: { overdue: 4, dueSoon: 5, items: [] },
        stock: { lowCount: 2, items: [] },
      }),
      extra({
        goLive: { openPackages: 2, openButHidden: 2, firstHiddenEditionId: 'e1', termsPublished: false },
        payment: { readiness: nobodyCanPay() },
        complaints: { toAcknowledge: 1, overdueToResolve: 1 },
        supplierPayments: { overdue: 1, dueSoon: 1, horizonDays: 7 },
        waitlist: { openOffers: 3, expiringSoon: 1 },
        keyDates: { dueSoon: 2, horizonDays: 7 },
        priceChanges: { packages: 2, firstPackageId: 'p1', truncated: false },
        emails: { stuckQueued: 1, failed: 1 },
      }),
    );
    expect(keys(lines)).toEqual([
      'terms', 'payment', 'hidden', 'requests', 'paymentsOverdue', 'paymentsSoon', 'complaintsAcknowledge', 'complaintsLate', 'suppliersOverdue', 'suppliersSoon',
      'waitlistExpiring', 'waitlistOpen', 'keyDates', 'tasksOverdue', 'tasksSoon', 'priceChanges', 'stock', 'emailsFailed', 'emailsStuck',
    ]);
    expect(lines.find((l) => l.key === 'waitlistOpen')!.count).toBe(2);
    // Task 20.2 (criterion 7): the terms fact is the one sentence every place uses, linked to the pages where it is published.
    expect(lines.find((l) => l.key === 'terms')).toMatchObject({ count: null, tone: 'bad', href: '/admin/content/pages', fullKey: 'admin.payReadiness.missing.terms_unpublished' });
    // Task 20.2 (criteria 1 and 3): "Can customers pay?" with what to fix under it; the terms are not repeated there.
    expect(lines.find((l) => l.key === 'payment')).toMatchObject({ count: null, tone: 'bad', href: '/admin/gateways', fullKey: 'admin.payReadiness.summary.nobody' });
    expect(lines.find((l) => l.key === 'payment')!.sub!.map((i) => [i.code, i.href])).toEqual([['no_gateway_account', '/admin/gateways/connect']]);
    expect(lines.find((l) => l.key === 'paymentsSoon')!.params).toEqual({ days: 14 });
  });

  it('links straight to the record when there is exactly one, and to the list otherwise', () => {
    const one = needsYouLines(view({}), extra({ goLive: { openPackages: 1, openButHidden: 1, firstHiddenEditionId: 'e7', termsPublished: true }, priceChanges: { packages: 1, firstPackageId: 'p7', truncated: false } }));
    expect(one.find((l) => l.key === 'hidden')!.href).toBe('/admin/editions/e7');
    expect(one.find((l) => l.key === 'priceChanges')!.href).toBe('/admin/packages/p7');
    const many = needsYouLines(view({}), extra({ goLive: { openPackages: 3, openButHidden: 3, firstHiddenEditionId: 'e7', termsPublished: true }, priceChanges: { packages: 3, firstPackageId: 'p7', truncated: false } }));
    expect(many.find((l) => l.key === 'hidden')!.href).toBe('/admin/races');
    expect(many.find((l) => l.key === 'priceChanges')!.href).toBe('/admin/packages');
  });

  it('only warns about terms and payment once a package is open, and never for a source the session cannot read', () => {
    expect(keys(needsYouLines(null, extra({ goLive: { openPackages: 0, openButHidden: 0, firstHiddenEditionId: null, termsPublished: false }, payment: { readiness: nobodyCanPay() } })))).toEqual([]);
    expect(keys(needsYouLines(null, extra({ payment: { readiness: nobodyCanPay() } })))).toEqual([]);
  });

  it('shows a detail table only when it has rows, and treats a role with no sources as having none', () => {
    const v = view({ newRequests: { total: 2, items: [] }, tasks: { overdue: 0, dueSoon: 0, items: [{ id: 't', title: 'x', dueAt: '2026-11-12T00:00:00.000Z', overdue: true }] }, subscribers: { confirmed: 0, pending: 0, races: [] } });
    expect(detailSections(v)).toEqual(['tasks']);
    expect(hasAnySource(view({}), extra({}))).toBe(false);
    expect(hasAnySource(view({}), extra({ complaints: { toAcknowledge: 0, overdueToResolve: 0 } }))).toBe(true);
  });

  it('say there may be more when only some drafts were compared, and open the customer of the latest email trouble', () => {
    const more = needsYouLines(view({}), extra({ priceChanges: { packages: 1, firstPackageId: 'p7', truncated: true } }));
    expect(more.find((l) => l.key === 'priceChanges')).toMatchObject({ textKey: 'priceChangesMore', href: '/admin/packages' });
    const mail = needsYouLines(view({}), extra({ emails: { stuckQueued: 1, failed: 2 } }));
    expect(mail.filter((l) => l.key.startsWith('emails')).map((l) => l.href)).toEqual(['#dash-emails', '#dash-emails']);
  });

  it('knows when the session reads every source and when some are hidden by permission', () => {
    const everyPart = Object.fromEntries(Object.keys(DASHBOARD_NEEDS_PERMISSIONS).map((k) => [k, {}])) as unknown as DashboardNeedsYou['parts'];
    const sections = { newRequests: { total: 0, items: [] }, pendingPayments: { overdue: 0, dueSoon: 0, horizonDays: 14, truncated: false, items: [] }, tasks: { overdue: 0, dueSoon: 0, items: [] }, stock: { lowCount: 0, items: [] }, subscribers: { confirmed: 0, pending: 0, races: [] } } as unknown as DashboardView['sections'];
    expect(seesEverySource(view(sections), extra(everyPart))).toBe(true);
    expect(seesEverySource(view({ tasks: sections.tasks }), extra(everyPart))).toBe(false);
    expect(seesEverySource(view(sections), extra({}))).toBe(false);
  });
});
