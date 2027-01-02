// Task 21.4: what happens to the bookings of an edition that was called off, and to the edition when it is taken back to
// draft and announced again. The race did not fail because of the customer, so nothing is ever kept from them without a
// person deciding it. Everything through the API, the simulator and a real PostgreSQL.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, customerClient, requestBody } from '../../support/bookings';
import { activePolicy, assignPolicy, FOUR_TIERS, pct, setCustomerCancellations } from '../../support/cancellations';
import type { TierBody } from '../../support/cancellations';
import { closeCatalogue } from '../../support/catalogue';
import { SalesFlows, closeEdition, ownerClient, salesStaff, setEdition } from '../../support/closed-edition';
import type { Closing, Sold } from '../../support/closed-edition';
import { ledgerOf } from '../../support/ledger';
import { cleanPayments, ensureTerms, onlyAccount, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import { must } from '../../support/pricing';
import type { PricedWorld } from '../../support/pricing';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let f: SalesFlows;
beforeAll(async () => {
  t = await makeApp();
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  f = new SalesFlows(t, await salesStaff(t), await ownerClient(t), acc);
  await ensureTerms(t);
  await setCustomerCancellations(t, true);
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await setCustomerCancellations(t, false);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const REFUSED = 'customer_cancellation_edition_cancelled';

/** A package that sells under a policy with these tiers. */
async function policyWorld(tiers: TierBody[]): Promise<PricedWorld> {
  const w = await f.world();
  await assignPolicy(f.admin, w.pkg.id, (await activePolicy(f.admin, tiers)).id);
  return w;
}
/** The A$1,325.00 trip paid in full, about 170 days before departure. */
async function paidInFull(tiers: TierBody[] = FOUR_TIERS): Promise<{ w: PricedWorld; s: Sold }> {
  const w = await policyWorld(tiers);
  const s = await f.depositPaid(w);
  await f.payNext(s);
  const b = await f.booking(s.bookingId);
  expect([b.status, b.totalMinor]).toEqual(['balance_paid', 132_500n]);
  return { w, s };
}
const customerQuote = (s: Sold) => t.http().get(`/account/bookings/${s.reference}/cancellation-quote`).set('Cookie', s.c.cookie);
const customerCancel = (s: Sold, quoteDigest: string) =>
  t.http().post(`/account/bookings/${s.reference}/cancel`).set(STATE_HEADERS).set('Cookie', s.c.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest });
const staffQuote = async (s: Sold, operatorCancelled?: boolean) =>
  (await must(f.admin.get(`/admin/bookings/${s.bookingId}/cancellation-quote${operatorCancelled === undefined ? '' : `?operatorCancelled=${operatorCancelled}`}`), 'quote')).body;
/** The staff cancellation as sent; `choice` undefined leaves "called off by us" out of the request. */
const staffCancel = async (s: Sold, choice: boolean | undefined, quoteDigest: string) =>
  f.admin.post(`/admin/bookings/${s.bookingId}/cancel`, { version: (await f.booking(s.bookingId)).version, reason: 'Race called off', quoteDigest, ...(choice === undefined ? {} : { operatorCancelled: choice }) });
const recordOf = (s: Sold) => t.prisma.cancellation.findUnique({ where: { bookingId: s.bookingId } });

/** Asks for the cancellation refund of every payment of the booking, as staff do from the booking page. */
async function refundAll(s: Sold): Promise<bigint> {
  for (const p of await f.payments(s.bookingId)) {
    const r = await f.admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: p.version, purpose: 'cancellation', reason: 'Race called off' }).set('Idempotency-Key', randomUUID());
    if (r.status !== 200 && r.status !== 201 && r.status !== 202) throw new Error(`refund: ${r.status} ${JSON.stringify(r.body)}`);
  }
  return (await t.prisma.refund.findMany({ where: { bookingId: s.bookingId, status: 'succeeded' } })).reduce((n, r) => n + r.amountMinor, 0n);
}

const PENALTIES: Array<[string, TierBody[], bigint]> = [['10% at 170 days', FOUR_TIERS, 13_250n], ['a 50% tier', [pct(0, 5000)], 66_250n]];

describe('the customer of a race that was called off', () => {
  it.each(PENALTIES)('%s: cannot cancel and lose the penalty: refused with its own code, no amount shown, nothing written', async (_name, tiers, penalty) => {
    const { w, s } = await paidInFull(tiers);
    const open = (await must(customerQuote(s), 'quote')).body;
    expect([open.penaltyMinor, open.blockedReason]).toEqual([penalty.toString(), null]);
    await closeEdition(f.admin, w, 'cancelled');
    const ledger = await ledgerOf(t, s.bookingId);
    const before = await f.booking(s.bookingId);

    const shown = (await must(customerQuote(s), 'quote')).body;
    expect(shown).toMatchObject({ blockedReason: REFUSED, editionCalledOff: true, tier: null, policy: null, policyPenaltyMinor: '0', penaltyMinor: '0', waivedMinor: '0', refundableMinor: '0' });
    // With the digest read before the race was called off, and with the one of now.
    for (const digest of [open.quoteDigest, shown.quoteDigest]) {
      const res = await customerCancel(s, digest);
      expect([res.status, res.body.code]).toEqual([409, REFUSED]);
    }
    expect(await f.booking(s.bookingId)).toEqual(before);
    expect(await ledgerOf(t, s.bookingId)).toEqual(ledger);
    expect(await recordOf(s)).toBeNull();
    expect(await t.prisma.cancellationRequest.count({ where: { bookingId: s.bookingId } })).toBe(0);
    const detail = (await must(t.http().get(`/account/bookings/${s.reference}`).set('Cookie', s.c.cookie), 'detail')).body;
    expect(detail.cancellation).toEqual({ record: null, customerCancellationsEnabled: false, editionCalledOff: true });
  });

  it('is told so even where cancelling online is switched off, and before the booking is confirmed', async () => {
    const w = await policyWorld(FOUR_TIERS);
    const [requested, approved] = [await f.requested(w), await f.approved(w)];
    await closeEdition(f.admin, w, 'cancelled');
    await setCustomerCancellations(t, false);
    try {
      for (const s of [requested, approved]) {
        expect((await must(customerQuote(s), 'quote')).body.blockedReason).toBe(REFUSED);
        const detail = (await must(t.http().get(`/account/bookings/${s.reference}`).set('Cookie', s.c.cookie), 'detail')).body;
        expect(detail.cancellation.editionCalledOff).toBe(true);
      }
    } finally {
      await setCustomerCancellations(t, true);
    }
  });

  it('completed: nothing changes, the policy applies as before and staff need not say who called it off', async () => {
    const { w, s } = await paidInFull();
    await closeEdition(f.admin, w, 'completed');
    const q = (await must(customerQuote(s), 'quote')).body;
    expect(q).toMatchObject({ blockedReason: null, editionCalledOff: false, penaltyMinor: '13250' });
    expect((await customerCancel(s, q.quoteDigest)).status).toBe(201);
    expect(await recordOf(s)).toMatchObject({ requestedBy: 'customer', basis: 'policy', penaltyMinor: 13_250n, refundableMinor: 119_250n });
    const other = await paidInFull();
    await closeEdition(f.admin, other.w, 'completed');
    const res = await staffCancel(other.s, undefined, (await staffQuote(other.s)).quoteDigest);
    expect(res.status).toBe(200);
    expect(await recordOf(other.s)).toMatchObject({ basis: 'policy', penaltyMinor: 13_250n });
  });
});

describe('staff cancelling a booking of a race that was called off', () => {
  it('must say who called it off: a request without the choice is refused and nothing is kept', async () => {
    const { w, s } = await paidInFull();
    await closeEdition(f.admin, w, 'cancelled');
    const before = await f.booking(s.bookingId);
    const ledger = await ledgerOf(t, s.bookingId);
    for (const q of [await staffQuote(s), await staffQuote(s, true)]) {
      expect(q.editionCalledOff).toBe(true);
      const res = await staffCancel(s, undefined, q.quoteDigest);
      expect([res.status, res.body.code]).toEqual([409, 'cancellation_choice_required']);
    }
    expect(await f.booking(s.bookingId)).toEqual(before);
    expect(await ledgerOf(t, s.bookingId)).toEqual(ledger);
    expect(await recordOf(s)).toBeNull();
  });

  it.each(PENALTIES)('%s, "called off by us": keeps nothing, and everything paid goes back', async (_name, tiers) => {
    const { w, s } = await paidInFull(tiers);
    await closeEdition(f.admin, w, 'cancelled');
    const res = await staffCancel(s, true, (await staffQuote(s, true)).quoteDigest);
    expect(res.status).toBe(200);
    expect(await recordOf(s)).toMatchObject({ requestedBy: 'staff', basis: 'operator_cancelled', penaltyMinor: 0n, refundableMinor: 132_500n });
    expect(await refundAll(s)).toBe(132_500n);
    expect((await f.booking(s.bookingId)).status).toBe('refunded');
  });

  it.each(PENALTIES)('%s, the choice stated against the customer: keeps the penalty the quote showed', async (_name, tiers, penalty) => {
    const { w, s } = await paidInFull(tiers);
    await closeEdition(f.admin, w, 'cancelled');
    const q = await staffQuote(s, false);
    expect(q.penaltyMinor).toBe(penalty.toString());
    expect((await staffCancel(s, false, q.quoteDigest)).status).toBe(200);
    expect(await recordOf(s)).toMatchObject({ basis: 'policy', penaltyMinor: penalty, refundableMinor: 132_500n - penalty });
    expect(await refundAll(s)).toBe(132_500n - penalty);
  });

  /** Tries `submit` and checks that it was refused because the quote is out of date, with nothing written. */
  async function outOfDate(s: Sold, submit: () => PromiseLike<{ status: number; body: { code?: string } }>): Promise<void> {
    const [before, ledger] = [await f.booking(s.bookingId), await ledgerOf(t, s.bookingId)];
    const res = await submit();
    expect([res.status, res.body.code]).toEqual([409, 'cancellation_quote_changed']);
    expect(await f.booking(s.bookingId)).toEqual(before);
    expect(await ledgerOf(t, s.bookingId)).toEqual(ledger);
    expect(await recordOf(s)).toBeNull();
  }

  it.each([[false, 'policy', 66_250n], [true, 'operator_cancelled', 0n]] as const)('a booking page opened before the race was called off keeps nothing by itself (box %s); a fresh quote with the choice stated works', async (choice, basis, penalty) => {
    const { w, s } = await paidInFull([pct(0, 5000)]);
    // What the panel holds: the quote it read while the edition was on sale, and the box as it is.
    const old = await staffQuote(s, choice);
    expect(old.editionCalledOff).toBe(false);
    await closeEdition(f.admin, w, 'cancelled');
    await outOfDate(s, () => staffCancel(s, choice, old.quoteDigest));
    const fresh = await staffQuote(s, choice);
    expect([fresh.editionCalledOff, fresh.penaltyMinor]).toEqual([true, penalty.toString()]);
    expect((await staffCancel(s, choice, fresh.quoteDigest)).status).toBe(200);
    expect(await recordOf(s)).toMatchObject({ basis, penaltyMinor: penalty, refundableMinor: 132_500n - penalty });
  });

  it.each([false, true])('the other way round: a quote read while it was called off is out of date once it is announced again (box %s), not while it is a draft', async (choice) => {
    const { w, s } = await paidInFull([pct(0, 5000)]);
    await closeEdition(f.admin, w, 'cancelled');
    const old = await staffQuote(s, choice);
    await must(setEdition(f.admin, w.edition.id, 'draft'), 'draft');
    expect((await staffQuote(s, choice)).quoteDigest).toBe(old.quoteDigest);
    await must(setEdition(f.admin, w.edition.id, 'announced'), 'announced');
    await outOfDate(s, () => staffCancel(s, choice, old.quoteDigest));
    expect((await staffCancel(s, choice, (await staffQuote(s, choice)).quoteDigest)).status).toBe(200);
  });

  it('the customer too: what they read while the race was called off cancels nothing once it is announced again', async () => {
    const { w, s } = await paidInFull([pct(0, 5000)]);
    await closeEdition(f.admin, w, 'cancelled');
    const old = (await must(customerQuote(s), 'quote')).body;
    await must(setEdition(f.admin, w.edition.id, 'draft'), 'draft');
    await must(setEdition(f.admin, w.edition.id, 'announced'), 'announced');
    await outOfDate(s, () => customerCancel(s, old.quoteDigest));
    const fresh = (await must(customerQuote(s), 'quote')).body;
    expect([fresh.blockedReason, fresh.penaltyMinor]).toEqual([null, '66250']);
    expect((await customerCancel(s, fresh.quoteDigest)).status).toBe(201);
  });

  it('a race that was not called off keeps the request as it was: no choice means the policy', async () => {
    const { s } = await paidInFull();
    expect((await staffCancel(s, undefined, (await staffQuote(s)).quoteDigest)).status).toBe(200);
    expect(await recordOf(s)).toMatchObject({ basis: 'policy', penaltyMinor: 13_250n });
  });

  it('a quote read while it was called off is out of date once the race is announced and called off again (task 22.8)', async () => {
    const { w, s } = await paidInFull();
    await closeEdition(f.admin, w, 'cancelled');
    // Nothing changes between two quotes: the same digest, whatever the choice.
    for (const choice of [false, true]) expect((await staffQuote(s, choice)).quoteDigest).toBe((await staffQuote(s, choice)).quoteDigest);
    const old = { ours: await staffQuote(s, true), theirs: await staffQuote(s, false) };
    expect([old.ours.penaltyMinor, old.theirs.penaltyMinor]).toEqual(['0', '13250']);
    for (const status of ['draft', 'announced']) await must(setEdition(f.admin, w.edition.id, status), status);
    await must(setEdition(f.admin, w.edition.id, 'cancelled'), 'call off again');

    for (const [choice, quote] of [[false, old.theirs], [true, old.ours]] as const) {
      const res = await staffCancel(s, choice, quote.quoteDigest);
      expect([choice, res.status, res.body.code]).toEqual([choice, 409, 'cancellation_quote_changed']);
    }
    expect([(await f.booking(s.bookingId)).status, await recordOf(s)]).toEqual(['balance_paid', null]);
    // The quote read now is the one that counts.
    expect((await staffCancel(s, true, (await staffQuote(s, true)).quoteDigest)).status).toBe(200);
    expect(await recordOf(s)).toMatchObject({ basis: 'operator_cancelled', penaltyMinor: 0n });
  });

  it('the staff task says that customers cannot cancel by themselves and each booking waits for staff', async () => {
    const { w } = await paidInFull();
    await closeEdition(f.admin, w, 'cancelled');
    const task = (await f.editionTask(w.edition.id))!;
    expect(task.description).toContain('customers cannot cancel by themselves');
    expect(task.description).toContain('Staff must resolve each booking');
  });
});

describe('an edition taken back to draft', () => {
  type Answer = { status: number; body: { code?: string } };
  const answer = (r: Answer): string => (r.status < 300 ? 'yes' : `${r.status} ${r.body.code}`);
  const move = async (w: PricedWorld, status: string) => void (await must(setEdition(f.admin, w.edition.id, status), status));
  const taskOf = (w: PricedWorld) => t.prisma.task.findFirstOrThrow({ where: { sourceRef: `bookings:edition_cancelled:${w.edition.id}` }, orderBy: { createdAt: 'desc' } });

  /** What sells now: a new request, an approval, a deposit, a link for a deposit and a balance. Each on a booking of its own. */
  async function sells(w: PricedWorld, on: { requested: Sold; approved: Sold; linked: Sold; paid: Sold }) {
    const c = await customerClient(t);
    return {
      request: answer(await c.request(requestBody(w))),
      approve: answer(await f.approve(on.requested.bookingId)),
      deposit: answer(await on.approved.c.pay(on.approved.reference, { method: 'card' })),
      link: answer(await f.sendLink(on.linked.bookingId)),
      balancePayable: (await on.paid.c.plan(on.paid.reference)).body.payable as boolean,
    };
  }
  const bookings = async (w: PricedWorld) => ({ requested: await f.requested(w), approved: await f.approved(w), linked: await f.approved(w), paid: await f.depositPaid(w) });

  it('cancelled → draft → announced: it stays closed until it is announced again, and no booking is touched on the way', async () => {
    const w = await f.world();
    const on = await bookings(w);
    const rows = () => t.prisma.booking.findMany({ where: { packageId: w.pkg.id }, orderBy: { id: 'asc' } });
    const before = await rows();
    const closed = { request: '409 edition_closed', approve: '409 edition_closed', deposit: '409 edition_closed', link: '409 edition_closed', balancePayable: false };

    await move(w, 'cancelled');
    expect(await sells(w, on)).toEqual(closed);
    await move(w, 'draft');
    expect(await sells(w, on)).toEqual(closed);
    expect((await must(f.admin.get(`/admin/catalogue/editions/${w.edition.id}`), 'edition')).body.cancelledAt).not.toBeNull();
    // Still nobody's fault but ours: the customer cannot cancel at a loss here either.
    expect((await must(customerQuote(on.paid), 'quote')).body.blockedReason).toBe(REFUSED);
    let task = await taskOf(w);
    expect(task.status).toBe('open');
    expect(task.description).toContain('went back to draft');
    expect(task.description).toContain('until it is announced again');
    expect(await rows()).toEqual(before);

    await move(w, 'announced');
    expect(await rows()).toEqual(before);
    task = await taskOf(w);
    expect(task.status).toBe('done');
    expect(task.description).toContain('was announced again');
    expect((await must(f.admin.get(`/admin/catalogue/editions/${w.edition.id}`), 'edition')).body.cancelledAt).toBeNull();
    expect(await sells(w, on)).toEqual({ request: 'yes', approve: 'yes', deposit: 'yes', link: 'yes', balancePayable: true });
  });

  it('a draft that was never called off keeps what it did: no new request, but what was in progress goes on', async () => {
    const w = await f.world();
    const on = await bookings(w);
    await move(w, 'draft');
    expect(await sells(w, on)).toEqual({ request: '404 package_not_found', approve: 'yes', deposit: 'yes', link: 'yes', balancePayable: true });
  });

  it('called off again from draft: closed as before, with a new task', async () => {
    const w = await f.world();
    const s = await f.requested(w);
    for (const status of ['cancelled', 'draft', 'cancelled']) await move(w, status);
    const open = await t.prisma.task.findMany({ where: { sourceRef: `bookings:edition_cancelled:${w.edition.id}`, status: 'open' } });
    expect(open).toHaveLength(1);
    expect(open[0]!.description).toContain(s.reference);
    expect(open[0]!.description).not.toContain('went back to draft');
  });
});

describe('what the public sees of a closed edition', () => {
  it.each(['cancelled', 'completed'] as Closing[])('%s: no guaranteed entry, no price and no deposit, on the race and on the package', async (status) => {
    const w = await f.world();
    const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.entryPoolId } });
    await must(f.admin.patch(`/admin/catalogue/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: true, confirmationNote: 'Contract' }), 'confirm stock');
    await must(f.admin.put(`/admin/catalogue/races/${w.race.id}/claims/guaranteed_entry`, { enabled: true, evidenceNote: 'Contract' }), 'claim');
    const read = async () => {
      const race = (await must(t.http().get(`/catalogue/races/${w.race.slug}`), 'race')).body.editions[0].packages[0];
      const pkg = (await must(t.http().get(`/catalogue/races/${w.race.slug}/editions/${w.edition.year}/packages/${w.pkg.slug}`), 'package')).body;
      return { race: race.guaranteedEntry, from: race.fromPrice === null, supporter: race.supporterFromPrice === null, page: pkg.guaranteedEntry, deposit: pkg.deposit };
    };
    expect(await read()).toEqual({ race: true, from: false, supporter: false, page: true, deposit: { mode: 'per_person', amountMinor: '50000' } });
    await closeEdition(f.admin, w, status);
    expect(await read()).toEqual({ race: false, from: true, supporter: true, page: false, deposit: null });
  });
});
