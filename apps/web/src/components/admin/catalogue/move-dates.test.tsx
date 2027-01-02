import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PACKAGE_MOVE_BLOCKERS, PACKAGE_MOVE_WORSE } from '@mt/shared';
import { t } from '@/lib/i18n-admin';
import { catalogueError } from './kit';
import { ConfirmLists, MoveBlockers, MoveDatesPanel, alignText, blockersOf, bookingCount, moveErrorText, outOfStepText, raceDayWarning, refusedDates, refusedText, toConfirm, worseReasons } from './move-dates';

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

describe('what a person confirms', () => {
  const worseOff = [
    { bookingId: 'b1', reference: 'MT-000001', why: ['penalty_higher_today', 'penalty_rises_sooner', 'other_nights', 'payment_due_sooner'], currency: 'AUD', penaltyBeforeMinor: '13250', penaltyAfterMinor: '100000', departureBefore: '2027-06-18', departureAfter: '2027-05-28',
      returnBefore: '2027-06-21', returnAfter: '2027-05-31', nightsBefore: 3, nightsAfter: 3, dueSooner: [{ amountMinor: '32500', before: '2027-04-18', after: '2027-03-28' }] },
    { bookingId: 'b2', reference: 'MT-000002', why: ['fewer_nights'], currency: 'AUD', penaltyBeforeMinor: '0', penaltyAfterMinor: '0', departureBefore: '2027-06-18', departureAfter: '2027-06-18',
      returnBefore: '2027-06-21', returnAfter: '2027-06-19', nightsBefore: 3, nightsAfter: 1, dueSooner: [] },
  ];
  const paidInFull = [{ bookingId: 'b3', reference: 'MT-000003' }];
  const answer = (body: object) => ({ status: 409, body: { code: 'package_move_needs_confirmation', confirmationDigest: 'd', stale: false, worseOff, paidInFull, ...body } });

  it('is the list of the API with its digest, or nothing when nobody is left on it', () => {
    expect(toConfirm(answer({}))).toEqual({ worseOff, paidInFull, digest: 'd' });
    expect(toConfirm(answer({ worseOff: [], paidInFull: [] }))).toBeNull();
    expect(toConfirm({ status: 409, body: { code: 'package_move_blocked' } })).toBeNull();
    expect(moveErrorText(answer({}))).toMatch(/^Nothing was moved yet/);
    expect(moveErrorText(answer({ stale: true }))).toMatch(/changed since you saw them/);
  });

  it('shows each booking with its amounts and dates, and a required box for each list', () => {
    const html = renderToStaticMarkup(<ConfirmLists ask={{ worseOff, paidInFull, digest: 'd' }} />);
    const s = words(html);
    expect(s).toContain('Cancelling today would cost $1,000.00 instead of $132.50.');
    expect(s).toContain('The cancellation penalty goes up sooner. The trip leaves on 28 May 2027, not 18 June 2027.');
    expect(s).toContain('The stay is not on all the nights they booked: 28 May 2027 to 31 May 2027, not 18 June 2027 to 21 June 2027.');
    expect(s).toContain('$325.00 is due on 28 Mar 2027, not 18 Apr 2027.');
    expect(s).toContain('Nights in the stay: 1 instead of 3. 18 June 2027 to 19 June 2027, not 18 June 2027 to 21 June 2027.');
    for (const why of PACKAGE_MOVE_WORSE) expect(worseReasons({ ...worseOff[0]!, why: [why] }).join(), why).not.toBe('');
    for (const ref of ['MT-000001', 'MT-000002', 'MT-000003']) expect(html).toContain(ref);
    expect(html.match(/type="checkbox"[^>]*required=""|required=""[^>]*type="checkbox"/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<ConfirmLists ask={{ worseOff: [], paidInFull, digest: 'd' }} />)).not.toContain('move-dates-worse');
  });
});

it('a race day that changed says how many bookings stayed behind', () => {
  expect(raceDayWarning({ status: 200, body: { dateWarning: { bookings: 2 } } })).toContain('2 bookings for this edition did not move');
  expect(raceDayWarning({ status: 200, body: {} })).toBeNull();
  expect([outOfStepText(1), alignText(3)]).toEqual([expect.stringContaining('1 booking on other dates than its own'), 'Bring 3 bookings to these dates']);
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
