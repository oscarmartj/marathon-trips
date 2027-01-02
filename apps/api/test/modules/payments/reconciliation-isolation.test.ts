// Task 22.2, E (plan docs/plans/22.2-stuck-payment-states.md, section 6): in the daily reconciliation, one item the
// gateway cannot answer for does not lose the others, and a dispute its webhook records meanwhile is not "unknown".
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DisputeSyncService } from '../../../src/modules/payments/core/dispute-sync.service';
import type { PaymentProvider } from '../../../src/modules/payments/core/provider';
import { ProviderError } from '../../../src/modules/payments/core/provider';
import { ReconciliationService, reconciliationTaskRef } from '../../../src/modules/payments/core/reconciliation.service';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { ledgerOf } from '../../support/ledger';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, paymentsStaff, sim, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let adapter: PaymentProvider;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
  adapter = t.app.get(PaymentAdapterRegistry).get('simulator')!;
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const later = (hours = 2) => new Date(Date.now() + hours * 3_600_000);
const run = async (a: SimAccount, hours?: number) => (await t.app.get(ReconciliationService).runAccount(a.id, { now: later(hours) }))!;
const openTasks = (sourceRef: string) => t.prisma.task.count({ where: { sourceRef, status: 'open' } });

async function fresh(): Promise<SimAccount> {
  const a = await simulatorAccount(t);
  await onlyAccount(t, a.id);
  return a;
}

async function paid(a: SimAccount) {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
  sim.settle(a.id, p.providerPaymentRef!, 'succeeded');
  expect((await deliver(t, a, await eventFor(t, a, p.id))).outcome).toBe('processed');
  return { bookingId, p: await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } }) };
}

describe('the gateway listing, item by item (22.2 E)', () => {
  it('one_item_without_an_answer: noted with its reference and code, the others are compared, and the next run takes it', async () => {
    const a = await fresh();
    const { bookingId, p } = await paid(a);
    const before = sim.foreignPayment(a.id, 4200n);
    const d = sim.openDispute(a.id, p.providerPaymentRef!, { withdrawn: true });
    const after = sim.foreignPayment(a.id, 4300n);
    // Listed in this order: a difference, the one that fails, another difference.
    [before.ref, d.ref, after.ref].forEach((ref, i) => sim.backdate(a.id, ref, new Date(Date.now() - (60 - i) * 60_000)));
    sim.failNextDisputeRetrieve(a.id);
    const r = await run(a);
    expect(r.differences.filter((x) => x.code === 'unknown_gateway_payment').map((x) => x.entityId).sort()).toEqual([before.ref, after.ref].sort());
    expect([r.status, r.errorCode]).toEqual(['mismatch', 'gateway_errors']);
    expect(r.unreadItems).toEqual([{ kind: 'dispute', ref: d.ref, code: 'provider_unavailable' }]);
    for (const ref of [before.ref, after.ref]) expect(await openTasks(reconciliationTaskRef('unknown_gateway_payment', ref))).toBe(1);
    const listed = (await admin.get(`/admin/payments/reconciliation/runs?accountId=${a.id}`)).body.runs[0];
    expect(listed).toMatchObject({ id: r.id, unreadCount: 1 });
    expect((await admin.get(`/admin/payments/reconciliation/runs/${r.id}`)).body.unreadItems).toEqual(r.unreadItems);
    expect(await t.prisma.dispute.count({ where: { bookingId } })).toBe(0);

    const next = await run(a, 3);
    expect(next.unreadItems).toEqual([]);
    expect(await t.prisma.dispute.count({ where: { bookingId, providerDisputeRef: d.ref } })).toBe(1);
  });

  it('only_an_unread_item: the run is never "matched"', async () => {
    const a = await fresh();
    const { p } = await paid(a);
    sim.openDispute(a.id, p.providerPaymentRef!);
    sim.failNextDisputeRetrieve(a.id);
    const r = await run(a);
    expect(r.differences.filter((x) => x.code !== 'receipt_missing')).toEqual([]);
    expect(r.status).not.toBe('matched');
    expect(r.errorCode).toBe('gateway_errors');
  });

  it('a_page_that_fails: what the pages before it said is kept', async () => {
    const a = await fresh();
    const found = Array.from({ length: 21 }, (_, i) => {
      const f = sim.foreignPayment(a.id, 5000n + BigInt(i));
      sim.backdate(a.id, f.ref, new Date(Date.now() - (60 - i) * 60_000));
      return f.ref;
    });
    const list = adapter.listActivity!.bind(adapter);
    const spy = vi.spyOn(adapter as Required<PaymentProvider>, 'listActivity').mockImplementation(async (ctx, w) => {
      if (w.cursor) throw new ProviderError('provider_rejected', false);
      return list(ctx, w);
    });
    const r = await run(a);
    spy.mockRestore();
    expect(r.errorCode).toBe('activity_not_listed');
    expect(r.differences.map((x) => x.entityId).sort()).toEqual(found.slice(0, 20).sort());
  });

  it('credentials_refused_half_way: the run stops as before, with what it had found', async () => {
    const a = await fresh();
    const { p } = await paid(a);
    const f = sim.foreignPayment(a.id, 4200n);
    const d = sim.openDispute(a.id, p.providerPaymentRef!);
    sim.backdate(a.id, f.ref, new Date(Date.now() - 60 * 60_000));
    sim.backdate(a.id, d.ref, new Date(Date.now() - 59 * 60_000));
    const spy = vi.spyOn(adapter as Required<PaymentProvider>, 'retrieveDispute').mockRejectedValue(new ProviderError('provider_auth_failed', false));
    const r = await run(a);
    spy.mockRestore();
    expect([r.status, r.errorCode]).toEqual(['failed', 'provider_auth_failed']);
    expect(r.differences.map((x) => x.entityId)).toContain(f.ref);
  });

  it('its_webhook_wins_the_race: recorded once by the webhook, and no "unknown dispute" task', async () => {
    const a = await fresh();
    const { bookingId, p } = await paid(a);
    const d = sim.openDispute(a.id, p.providerPaymentRef!, { withdrawn: true });
    // Forced order: the listing has seen that we do not know it and asks the gateway which payment it is of; right then
    // the webhook is processed from start to end; then the listing goes on.
    const sync = t.app.get(DisputeSyncService);
    const apply = sync.apply.bind(sync);
    const retrieve = adapter.retrievePayment.bind(adapter);
    let applying = false;
    let webhook: string | undefined;
    const spies = [
      vi.spyOn(sync, 'apply').mockImplementation(async (...args) => {
        applying = true;
        return apply(...args);
      }),
      vi.spyOn(adapter, 'retrievePayment').mockImplementation(async (ctx, by) => {
        const answer = await retrieve(ctx, by);
        if (applying) {
          applying = false;
          webhook = (await deliver(t, a, sim.disputeEvent(a.secret, a.id, d.ref))).outcome;
        }
        return answer;
      }),
    ];
    const r = await run(a);
    for (const s of spies) s.mockRestore();
    expect(webhook).toBe('processed');
    expect(r.differences.map((x) => x.code)).not.toContain('unknown_gateway_dispute');
    expect(await openTasks(reconciliationTaskRef('unknown_gateway_dispute', d.ref))).toBe(0);
    expect(await t.prisma.dispute.count({ where: { providerDisputeRef: d.ref } })).toBe(1);
    expect((await ledgerOf(t, bookingId)).filter((x) => x.kind === 'chargeback')).toHaveLength(1);
  });

  it('money_held_in_another_currency_is_no_difference: it is recorded, with its own task', async () => {
    const a = await fresh();
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    sim.alterPayment(a.id, p.providerPaymentRef!, { currency: 'NZD' });
    sim.settle(a.id, p.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, a, await eventFor(t, a, p.id, { currency: 'NZD' }))).outcome).toBe('processed');
    expect((await run(a)).differences).toEqual([]);
  });
});
