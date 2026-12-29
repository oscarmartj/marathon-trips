// Task 21.4 (plan docs/plans/21.4-cancelled-edition-not-sellable.md, section 3): an edition called off while something is
// being sold for it, on a real PostgreSQL. Whichever comes first, no sale is left standing that staff are not told about.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents, customerClient, requestBody } from '../../support/bookings';
import { activePolicy, assignPolicy, setCustomerCancellations } from '../../support/cancellations';
import { closeCatalogue } from '../../support/catalogue';
import { SalesFlows, ownerClient, salesStaff, setEdition } from '../../support/closed-edition';
import { acceptQuote, linkedCustomer, makeQuote, sendQuote } from '../../support/crm';
import { acceptCurrentTerms, cleanPayments, ensureTerms, onlyAccount, payingCustomer, resetGatewayHealth, simulatorAccount } from '../../support/payments';
import type { PricedWorld } from '../../support/pricing';
import { act, cancelHolder, joinList, soldOutWorld, viewOf } from '../../support/waitlist';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let f: SalesFlows;
beforeAll(async () => {
  t = await makeApp();
  const acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
  f = new SalesFlows(t, await salesStaff(t), await ownerClient(t), acc);
  await ensureTerms(t);
});
beforeEach(() => resetGatewayHealth(t));
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

type Answer = { status: number; body: { code?: string } };
const cancel = (w: PricedWorld): Promise<Answer> => setEdition(f.admin, w.edition.id, 'cancelled');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds what `sql` locks, in a session of its own, while `during` runs; then lets go. */
async function holding<T>(sql: string, params: unknown[], during: () => Promise<T>): Promise<T> {
  const holder = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(sql, params);
    const out = await during();
    await holder.query('COMMIT');
    return out;
  } finally {
    await holder.end();
  }
}

/** Waits until `n` sessions of the API wait for a lock: the step under test has got as far as it can. */
async function untilBlocked(n: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await t.prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= n) return;
    await pause(25);
  }
  throw new Error(`fewer than ${n} sessions are waiting`);
}

const settled = async (p: Promise<Answer>, ms: number): Promise<boolean> => Promise.race([p.then(() => true), pause(ms).then(() => false)]);
const start = (p: PromiseLike<Answer>): Promise<Answer> => Promise.resolve(p).then((r) => ({ status: r.status, body: r.body }));

describe('the sale got there first', () => {
  it('a request being saved is waited for: the edition is called off after it, the task lists it, and it goes no further', async () => {
    const w = await f.world();
    const c = await customerClient(t);
    let request!: Promise<Answer>;
    let called!: Promise<Answer>;
    await holding('SELECT 1 FROM inventory_pools WHERE id = $1::uuid FOR UPDATE', [w.roomPoolId], async () => {
      request = start(c.request(requestBody(w)));
      await untilBlocked(1);
      called = cancel(w);
      await untilBlocked(2);
      expect(await settled(called, 300)).toBe(false);
    });
    expect((await request).status).toBe(201);
    expect((await called).status).toBe(200);
    const b = await t.prisma.booking.findFirstOrThrow({ where: { packageId: w.pkg.id } });
    expect((await f.editionTask(w.edition.id))?.description).toContain(b.reference);
    const res = await f.approve(b.id);
    expect([res.status, res.body.code]).toEqual([409, 'edition_closed']);
  });

  it('a place offered to the waiting list while the edition is called off cannot be taken', async () => {
    const s = await soldOutWorld(t, f.admin as never, await f.world());
    const c = await customerClient(t);
    const id = await joinList(t, c, s.w);
    // The offer is being written (its entry is locked last) when the edition is called off.
    let release!: Promise<void>;
    let called!: Promise<Answer>;
    await holding('LOCK TABLE outbound_emails IN EXCLUSIVE MODE', [], async () => {
      release = cancelHolder(t, s);
      await untilBlocked(1);
      called = cancel(s.w);
      expect(await settled(called, 300)).toBe(false);
    });
    await release;
    expect((await called).status).toBe(200);
    expect((await viewOf(t, c, id)).body).toMatchObject({ status: 'offered', price: null });
    const res = await act(t, c, id, 'accept');
    expect([res.status, res.body.code]).toEqual([409, 'edition_closed']);
  });
});

describe('the edition got there first', () => {
  /** Calls the edition off and stops it just before it commits (its audit entry waits), then runs `sell` against it. */
  async function whileClosing(w: PricedWorld, sell: () => PromiseLike<Answer>): Promise<Answer> {
    let called!: Promise<Answer>;
    let sale!: Promise<Answer>;
    await holding('LOCK TABLE audit_logs IN EXCLUSIVE MODE', [], async () => {
      called = cancel(w);
      await untilBlocked(1);
      sale = start(sell());
      await untilBlocked(2);
    });
    expect((await called).status).toBe(200);
    return sale;
  }

  const SALES: Record<string, () => Promise<{ w: PricedWorld; sell: () => PromiseLike<Answer> }>> = {
    'a booking request': async () => {
      const w = await f.world();
      const c = await payingCustomer(t);
      // Its customer exists already, so nothing before the edition's lock writes an audit entry.
      await f.requested(await f.world(), c);
      return { w, sell: () => c.request(requestBody(w)) };
    },
    'accepting a quote': async () => {
      const w = await f.world();
      const { client, customerId } = await linkedCustomer(t);
      const q = await sendQuote(f.admin, await makeQuote(f.admin, customerId, w));
      return { w, sell: () => acceptQuote(t, client, q.reference) };
    },
    'approving a request': async () => {
      const w = await f.world();
      const s = await f.requested(w);
      return { w, sell: () => f.approve(s.bookingId) };
    },
    'accepting a waiting list offer': async () => {
      const s = await soldOutWorld(t, f.admin as never, await f.world());
      const c = await customerClient(t);
      const id = await joinList(t, c, s.w);
      await cancelHolder(t, s);
      return { w: s.w, sell: () => act(t, c, id, 'accept') };
    },
    'starting to pay a deposit': async () => {
      const w = await f.world();
      const s = await f.approved(w);
      return { w, sell: () => s.c.pay(s.reference, { method: 'card' }) };
    },
    'starting to pay an instant booking': async () => {
      const w = await f.world('instant');
      const s = await f.requested(w);
      await acceptCurrentTerms(t, s.c, s.reference);
      return { w, sell: () => s.c.pay(s.reference, { method: 'card' }) };
    },
  };

  it.each(Object.keys(SALES))('%s waits for it and is refused, with nothing written', async (name) => {
    const { w, sell } = await SALES[name]!();
    const counts = async () => [await t.prisma.booking.findMany({ where: { packageId: w.pkg.id }, select: { id: true, status: true } }), await t.prisma.payment.count({ where: { booking: { packageId: w.pkg.id } } }), await f.stock(w)];
    const before = await counts();
    const res = await whileClosing(w, sell);
    expect([res.status, res.body.code]).toEqual([409, 'edition_closed']);
    expect(await counts()).toEqual(before);
  });

  it('staff cancelling with the page they had open waits for it too, and keeps no penalty nobody chose', async () => {
    const w = await f.world();
    await assignPolicy(f.admin, w.pkg.id, (await activePolicy(f.admin)).id);
    const s = await f.depositPaid(w);
    const { body: q } = await f.admin.get(`/admin/bookings/${s.bookingId}/cancellation-quote`);
    const { version } = await f.booking(s.bookingId);
    const res = await whileClosing(w, () => f.admin.post(`/admin/bookings/${s.bookingId}/cancel`, { version, reason: 'Test', quoteDigest: q.quoteDigest, operatorCancelled: false }));
    expect([res.status, res.body.code]).toEqual([409, 'cancellation_quote_changed']);
    expect(await t.prisma.cancellation.count({ where: { bookingId: s.bookingId } })).toBe(0);
  });

  it('the customer cancelling waits for it too, and keeps their booking for staff to resolve instead of losing the penalty', async () => {
    const w = await f.world();
    await assignPolicy(f.admin, w.pkg.id, (await activePolicy(f.admin)).id);
    const s = await f.depositPaid(w);
    await setCustomerCancellations(t, true);
    try {
      const url = `/account/bookings/${s.reference}`;
      const q = await t.http().get(`${url}/cancellation-quote`).set('Cookie', s.c.cookie);
      expect([q.body.blockedReason, q.body.penaltyMinor]).toEqual([null, '13250']);
      const res = await whileClosing(w, () => t.http().post(`${url}/cancel`).set(STATE_HEADERS).set('Cookie', s.c.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest: q.body.quoteDigest }));
      expect([res.status, res.body.code]).toEqual([409, 'customer_cancellation_edition_cancelled']);
      expect(await t.prisma.cancellation.count({ where: { bookingId: s.bookingId } })).toBe(0);
      expect((await f.booking(s.bookingId)).status).toBe('confirmed');
    } finally {
      await setCustomerCancellations(t, false);
    }
  });
});

describe('both at once, in any order', () => {
  it('eight requests and the end of the edition: each is refused, or is on the staff list and stays a request; stock adds up', async () => {
    for (let round = 0; round < 3; round++) {
      const w = await f.world();
      const customers = await Promise.all(Array.from({ length: 8 }, () => customerClient(t)));
      const [called, ...rs] = await Promise.all([pause(round * 40).then(() => cancel(w)), ...customers.map((c) => start(c.request(requestBody(w))))]);
      expect(called.status).toBe(200);
      for (const r of rs) expect(['201', '409 edition_closed']).toContain(r.status === 201 ? '201' : `${r.status} ${r.body.code}`);
      const made = await t.prisma.booking.findMany({ where: { packageId: w.pkg.id } });
      expect(made).toHaveLength(rs.filter((r) => r.status === 201).length);
      const task = await f.editionTask(w.edition.id);
      expect(task === null).toBe(made.length === 0);
      for (const b of made) {
        expect(b.status).toBe('requested');
        expect(task!.description).toContain(b.reference);
      }
      const held = await t.prisma.inventoryClaim.groupBy({ by: ['poolId'], where: { booking: { packageId: w.pkg.id }, status: 'held' }, _sum: { quantity: true } });
      for (const pool of await t.prisma.inventoryPool.findMany({ where: { editionId: w.edition.id } })) {
        expect(pool.consumed).toBe(held.find((h) => h.poolId === pool.id)?._sum.quantity ?? 0);
        expect(pool.consumed).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('an instant payment collected at the same moment: confirmed and on the staff list, or not confirmed at all', async () => {
    for (let round = 0; round < 4; round++) {
      const w = await f.world('instant');
      const s = await f.requested(w);
      await acceptCurrentTerms(t, s.c, s.reference);
      expect((await s.c.pay(s.reference, { method: 'card' })).status).toBe(201);
      const [called] = await Promise.all([pause(round * 15).then(() => cancel(w)), f.collect(s.bookingId)]);
      expect(called.status).toBe(200);
      const [p] = await f.payments(s.bookingId);
      expect(p!.status).toBe('succeeded');
      const { status } = await f.booking(s.bookingId);
      expect(['confirmed', 'requested']).toContain(status);
      const task = (await f.editionTask(w.edition.id))!;
      expect(task.description).toContain(s.reference);
      if (status === 'requested') expect(await t.prisma.task.count({ where: { sourceRef: `payments:instant_review:${p!.id}`, status: 'open' } })).toBe(1);
      else expect(task.description).toContain(`Confirmed (1): ${s.reference}`);
    }
  });
});
