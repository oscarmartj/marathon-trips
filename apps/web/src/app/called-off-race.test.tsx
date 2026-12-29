// Task 21.4: what customers and staff read once a race was called off, from what the API returns. No amount is shown to the
// customer, none is worked out here, and staff see what the customer would lose before keeping any of it.
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CancellationQuoteView } from '@mt/shared';
import { business } from '@mt/shared/brand';
import { BookingOverview, type AccountBookingDetail } from '@/components/account/booking-overview';
import { CancelForm } from '@/components/account/cancel-form';
import { BookingSummaryCard } from '@/components/admin/crm/booking-summary';
import { CancellationPanel, cancelConfirmText, choiceAfterQuoteChanged, losesOnCalledOff } from '@/components/admin/crm/cancellation';
import { RacePackages } from '@/components/race/race-sections';
import { cardPageErrorKey } from '@/lib/card-page';
import { messageCatalogue } from '@/lib/i18n';
import { t } from '@/lib/i18n-admin';
import { secureFieldsErrorKey } from '@/lib/secure-fields-page';
import { detail as raceDetail, packageDetail } from '@/test/catalogue-fixtures';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const MONEY = /\$|A\$|\b\d+\.\d\d\b/;
afterEach(() => vi.unstubAllGlobals());

/** As the API answers the staff quote of a A$1,325.00 trip under a 50% policy. */
const quote = (over: Partial<CancellationQuoteView> = {}): CancellationQuoteView => ({
  bookingId: '0195f7a0-0000-7000-8000-000000000001', currency: 'AUD', basis: 'policy', effectiveDate: '2026-12-30', daysBeforeDeparture: 170, tier: null, policy: null,
  heldMinor: '132500', policyPenaltyMinor: '66250', penaltyMinor: '66250', waivedMinor: '0', refundableMinor: '66250', editionCalledOff: true, blockedReason: null, quoteDigest: 'a'.repeat(64), ...over,
});

describe('the customer', () => {
  it('the cancel page says the race was called off and that we will contact them, with our contact details, no amount and no button', () => {
    const html = renderToStaticMarkup(<CancelForm reference="MT-4YRAQQ" initial={quote({ blockedReason: 'customer_cancellation_edition_cancelled', policyPenaltyMinor: '0', penaltyMinor: '0', refundableMinor: '0' })} />);
    const words = text(html);
    expect(words).toContain('This race has been called off');
    expect(words).toContain('We will contact you about your booking and your money.');
    expect(words).toContain(business.contactEmail!);
    expect(words).toContain(business.contactPhone!);
    expect(words.replace(business.contactPhone!, '')).not.toMatch(MONEY);
    expect(words).not.toMatch(/refund|we keep|penalty|in full/i);
    expect(html).not.toContain('<button');
    expect(html).toContain('/account/bookings/MT-4YRAQQ');
  });

  it('without that answer the page is the one it was', () => {
    const html = renderToStaticMarkup(<CancelForm reference="MT-4YRAQQ" initial={quote({ editionCalledOff: false })} />);
    expect(text(html)).toContain('$662.50');
    expect(html).toContain('<button');
    expect(text(html)).not.toContain('called off');
  });

  const detail = (calledOff: boolean): AccountBookingDetail => ({
    booking: {
      reference: 'MT-4YRAQQ', status: 'confirmed', currency: 'AUD', departureDate: '2027-06-18', returnDate: '2027-06-21', totalMinor: '132500', depositMinor: '100000', balanceDueDate: '2027-04-18',
      package: { name: { 'en-AU': 'Race weekend' }, editionYear: 2027, race: { name: { 'en-AU': 'Fremantle Run' } } }, price: { subtotals: { accommodation: '90000', participation: '42500', extras: '0' } },
    },
    plan: { reference: 'MT-4YRAQQ', currency: 'AUD', payable: false, notPayableReason: 'edition_closed', items: [], collectedMinor: '100000', outstandingMinor: '32500', overpaidMinor: '0', depositDueBy: null, nextPayable: null, methods: [], liveAttempt: null, manualIntent: null },
    payments: [], documents: [], cancellation: { record: null, customerCancellationsEnabled: !calledOff, editionCalledOff: calledOff },
  } as unknown as AccountBookingDetail);
  it('the booking page says so at the top, and offers neither cancelling nor paying', () => {
    const html = renderToStaticMarkup(<BookingOverview view={detail(true)} />);
    expect(text(html)).toContain('This race has been called off');
    expect(text(html)).toContain(business.contactEmail!);
    expect(html).not.toContain('/cancel"');
    expect(html).not.toContain('/checkout/');
    const open = renderToStaticMarkup(<BookingOverview view={detail(false)} />);
    expect(text(open)).not.toContain('called off');
    expect(open).toContain('/cancel"');
  });

  it('every word exists in both languages, and none promises an amount or a refund', async () => {
    const es = (await import('../../messages/es-ES.json')).default as unknown as ReturnType<typeof messageCatalogue>;
    for (const m of [messageCatalogue(), es]) {
      const c = m.cancellation as unknown as { calledOff: Record<string, string>; page: { blocked: Record<string, string> } };
      const words = [...Object.values(c.calledOff), c.page.blocked.customer_cancellation_edition_cancelled!];
      expect(words).toHaveLength(4);
      for (const w of words) expect(w).not.toMatch(/refund|reembols|devol|full|íntegr|%|\$/i);
    }
  });

  it('the card pages have words for a race that closed', () => {
    const errors = (messageCatalogue().cardPage as { errors: Record<string, string>; bookingClosed: string });
    expect([cardPageErrorKey(409, 'edition_closed'), secureFieldsErrorKey(409, 'edition_closed')]).toEqual(['bookingClosed', 'bookingClosed']);
    for (const w of [errors.errors.bookingClosed, errors.bookingClosed]) expect(w).toContain('nothing has been charged');
  });
});

describe('staff', () => {
  const panel = (q: CancellationQuoteView) => renderToStaticMarkup(
    <CancellationPanel bookingId="b1" status="balance_paid" version={3} cancellation={null} onChanged={() => undefined} shared={{ data: q, error: null, reload: async () => undefined }} />);

  it('"We called it off" is ticked already for a race that was called off, and the penalty of the policy is not shown', () => {
    const html = panel(quote());
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(text(html)).toContain('"We called it off" is ticked and nothing is kept');
    expect(text(html)).not.toContain('$662.50');
    // Any other booking starts as before.
    const other = panel(quote({ editionCalledOff: false }));
    expect(other).not.toMatch(/checked=""/);
    expect(text(other)).toContain('$662.50');
  });

  it('unticking it shows what the customer loses, and the confirmation names that amount', () => {
    expect(losesOnCalledOff(quote(), false)).toBe(true);
    expect(cancelConfirmText(quote(), false)).toContain('the customer loses $662.50');
    expect(cancelConfirmText(quote(), false)).toContain('Keep $662.50 and cancel the booking?');
    for (const [q, operator] of [[quote(), true], [quote({ penaltyMinor: '0' }), false], [quote({ editionCalledOff: false }), false], [null, false]] as const) {
      expect(cancelConfirmText(q, operator)).toMatch(/^Cancel this booking\?/);
    }
  });

  it('after "the quote changed" an unticked box is no longer a choice, so a race called off meanwhile is shown ticked, with why', () => {
    // The page was opened while the edition was on sale: untouched (null) or unticked (false). A ticked box stays ticked.
    expect([null, false, true].map(choiceAfterQuoteChanged)).toEqual([null, null, true]);
    // What the panel then draws, from the quote it read again (the click itself is in e2e/admin-booking-summary.spec.ts).
    const html = panel(quote());
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(text(html)).toContain('This race was called off');
  });

  it('the summary asks for a decision instead of saying what would be kept', () => {
    const b = { reference: 'MT-4YRAQQ', status: 'balance_paid', currency: 'AUD', requestedAt: '2026-12-01T00:00:00.000Z', requestExpiresAt: null, unchanged: true, travellerCount: 2, roomCount: 1, customer: { id: 'c1', email: 'a@example.test', givenName: 'Mia', familyName: 'F' } };
    const money = { kind: 'ready', summary: { planned: true, paidMinor: '132500', outstandingMinor: '0', overpaidMinor: '0', nextDue: null, lastDueDate: null } } as const;
    const out = (q: CancellationQuoteView) => text(renderToStaticMarkup(<BookingSummaryCard b={b as never} overview={null} money={money} quote={q} />));
    expect(out(quote())).toContain('This race was called off. Decide what is kept');
    expect(out(quote())).not.toContain('If cancelled today');
    expect(out(quote({ editionCalledOff: false }))).toContain('If cancelled today: keep $662.50');
  });

  it('taking a called-off edition back to draft asks first, and says when its packages sell again', () => {
    // That this button asks at all is checked by the registry of requests (admin/kit/mutations.registry.test.ts).
    expect(t('admin.catalogue.editionStatusConfirm.reopened')).toMatch(/nothing sells and no payment starts until you announce it again\. Once you do, its packages will be on sale again/);
    expect(t('admin.catalogue.editions.statusHelp.reopened')).toMatch(/until you announce it again; then its packages go back on sale/);
  });
});

describe('the public race page', () => {
  it('shows of a closed edition only what the API returns: no guaranteed entry, price, deposit or way to book', () => {
    const page = (over: { status: string; saleStatus: string; guaranteedEntry: boolean; deposit: ReturnType<typeof packageDetail>['deposit'] }) => {
      const race = raceDetail();
      const edition = { ...race.editions[0]!, status: over.status };
      edition.packages = [{ ...edition.packages[0]!, saleStatus: over.saleStatus, guaranteedEntry: over.guaranteedEntry }];
      return renderToStaticMarkup(<RacePackages raceSlug={race.slug} editions={[edition]} details={new Map([[edition.packages[0]!.id, packageDetail({ deposit: over.deposit })]])} />);
    };
    const open = page({ status: 'announced', saleStatus: 'open', guaranteedEntry: true, deposit: { mode: 'per_person', amountMinor: '50000' } });
    expect(text(open)).toMatch(/guaranteed entry/i);
    expect(text(open)).toContain('$500.00');
    expect(open).toContain('/build?');
    const closed = page({ status: 'cancelled', saleStatus: 'closed', guaranteedEntry: false, deposit: null });
    expect(text(closed)).not.toMatch(/guaranteed/i);
    expect(text(closed)).not.toMatch(MONEY);
    expect(closed).not.toContain('/build?');
    expect(text(closed)).toContain('Called off');
  });
});
