import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PACKAGE_MOVE_BLOCKERS } from '@mt/shared';
import { t } from '@/lib/i18n-admin';
import { catalogueError } from './kit';
import { MoveBlockers, MoveDatesPanel, blockersOf, bookingCount, refusedDates, refusedText } from './move-dates';

// Task 22.1: the panel says how many bookings stop a change of dates and offers to move them with the package. The whole
// flow, with a real booking, runs in e2e/package-move-dates.spec.ts.

const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const OLD = { checkInDate: '2027-06-18', checkOutDate: '2027-06-21', balanceDueDate: '2027-04-18' };
const NEW = { checkInDate: '2027-07-09', checkOutDate: '2027-07-12', balanceDueDate: '2027-04-18' };

describe('the refusal', () => {
  it('is read from the API only: its code and its count', () => {
    expect(refusedDates({ status: 409, body: { code: 'package_has_live_bookings', bookings: 12 } }, NEW)).toEqual({ bookings: 12, dates: NEW });
    for (const r of [{ status: 409, body: { code: 'version_conflict' } }, { status: 200, body: {} }, { status: 409, body: { code: 'package_has_live_bookings' } }]) expect(refusedDates(r, NEW)).toBeNull();
    expect(refusedText({ bookings: 12, dates: NEW })).toMatch(/^Nothing was saved, because this package has 12 bookings sold with the current dates\./);
    expect([bookingCount(1), bookingCount(12)]).toEqual(['1 booking', '12 bookings']);
  });

  it('every code of the move has its own words', () => {
    const general = catalogueError({ status: 409, body: { code: 'nothing_like_this' } });
    for (const code of ['package_has_live_bookings', 'package_move_blocked', 'package_dates_unchanged', 'balance_due_in_past', 'package_dates_invalid', 'balance_due_after_check_in', 'version_conflict', 'edition_closed', 'busy_try_again', 'step_up_required']) {
      expect(catalogueError({ status: 409, body: { code } }), code).not.toBe(general);
    }
  });
});

describe('the panel', () => {
  const html = renderToStaticMarkup(<MoveDatesPanel packageId="p" version={3} from={OLD} refused={{ bookings: 12, dates: NEW }} onMoved={() => undefined} onClose={() => undefined} />);
  it('shows the count, each date before and after, and what happens', () => {
    const s = words(html);
    expect(s).toContain('Move this package and 12 bookings');
    expect(s).toContain('18 June 2027 → 9 July 2027');
    expect(s).toContain('18 Apr 2027 (no change)');
    expect(s).toContain('Customers are not emailed.');
    expect(s).toContain('Move the package and 12 bookings');
  });
  it('is a named region with a labelled, required reason, and its heading takes the focus', () => {
    expect(html).toContain('aria-labelledby="move-dates-title"');
    expect(html).toMatch(/<h3 id="move-dates-title" tabindex="-1">/i);
    expect(html).toMatch(/<label for="move-dates-reason">/);
    expect(html).toMatch(/<textarea[^>]*required=""/);
  });
});

describe('what is in the way', () => {
  const blockers = PACKAGE_MOVE_BLOCKERS.map((reason, i) => ({ bookingId: `b${i}`, reference: `MT-00000${i}`, reason }));
  it('lists every booking with why, linked to its page', () => {
    expect(blockersOf({ status: 409, body: { code: 'package_move_blocked', blockers } })).toEqual(blockers);
    expect(blockersOf({ status: 409, body: { code: 'version_conflict' } })).toEqual([]);
    const html = renderToStaticMarkup(<MoveBlockers blockers={blockers} />);
    for (const b of blockers) {
      expect(html).toContain(`<a href="/admin/bookings/${b.bookingId}">${b.reference}</a>`);
      expect(html).toContain(t(`admin.catalogue.packages.moveDates.blockers.${b.reason}`).replace(/'/g, '&#x27;'));
    }
    expect(renderToStaticMarkup(<MoveBlockers blockers={[]} />)).toBe('');
  });
});
