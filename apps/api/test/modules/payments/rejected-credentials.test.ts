// Task 22.2, C (plan docs/plans/22.2-stuck-payment-states.md, section 4): a gateway that refuses our credentials. Staff
// are told, "Can customers pay?" says so, another account takes over if the rules allow, and new credentials end it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { credentialsAad } from '../../../src/modules/payments/core/gateway';
import { ProviderHealthService } from '../../../src/modules/payments/core/provider-health.service';
import { TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { Client, closeCatalogue } from '../../support/catalogue';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, SimAccount, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth, sim, simulatorAccount } from '../../support/payments';
import { StripeTestGateway, stripeGateway } from '../../support/payment-gateways';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const READINESS = '/admin/payments/pay-readiness';
const taskRef = (id: string) => `payments:credentials_rejected:${id}`;
let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let acc: SimAccount;
beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
});
beforeEach(async () => {
  await resetGatewayHealth(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
});
afterAll(async () => {
  await resetGatewayHealth(t);
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const openTasks = (id: string) => t.prisma.task.findMany({ where: { sourceRef: taskRef(id), status: 'open' } });

/** A customer tries to pay and the gateway refuses our key, `times` times. */
async function refused(times: number, a = acc) {
  for (let i = 0; i < times; i++) {
    const { reference } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    sim.queue(a.id, 'auth_failed');
    await c.pay(reference, { method: 'card' });
  }
}

describe('a gateway that refuses our credentials (22.2 C)', () => {
  it('rejected_credentials_open_a_task and the readiness answer says why', async () => {
    expect((await admin.get(READINESS)).body.verdict).toBe('test_only');
    await refused(3);
    expect(await openTasks(acc.id)).toHaveLength(1);
    const r = (await admin.get(READINESS)).body;
    expect([r.verdict, r.ways]).toEqual(['nobody', []]);
    expect(r.missing).toContainEqual(expect.objectContaining({ code: 'credentials_rejected', accountId: acc.id }));
  });

  it('the_first_refusal_is_enough: with few sales the breaker may never open, but staff are told and the readiness answer changes', async () => {
    await refused(1);
    expect((await t.prisma.providerAccountHealth.findUniqueOrThrow({ where: { providerAccountId: acc.id } })).openUntil).toBeNull();
    expect(await openTasks(acc.id)).toHaveLength(1);
    expect((await admin.get(READINESS)).body.verdict).toBe('nobody');
    // It was a passing refusal: the next charge goes through, and both go back.
    const { reference } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    expect(await openTasks(acc.id)).toHaveLength(0);
    expect((await admin.get(READINESS)).body.verdict).toBe('test_only');
  });

  it('no_secret_anywhere: not in the task, the answer, the audit or the log', async () => {
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
    const { apiKey } = JSON.parse(t.box.decrypt(row.credentialsCiphertext, row.credentialsKeyVersion, credentialsAad(acc.id))) as { apiKey: string };
    const lines: string[] = [];
    const spies = [process.stdout, process.stderr].map((o) => vi.spyOn(o, 'write').mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true; }));
    try {
      await refused(3);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const task = (await openTasks(acc.id))[0]!;
    const audit = await t.prisma.auditLog.findMany({ where: { entityId: { in: [acc.id, task.id] } } });
    const said = JSON.stringify([task, audit, (await admin.get(READINESS)).body, (await admin.get('/admin/payments/provider-accounts')).body, lines], (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(apiKey).toMatch(/^sim_test_/);
    expect(said).not.toContain(apiKey);
    expect(said).not.toContain(acc.secret);
    expect(task.description).not.toContain(row.displayName);
  });

  it('another_account_takes_over_if_the_rules_allow: customers go on paying, and the readiness answer still names the refused one', async () => {
    const backup = await simulatorAccount(t);
    // The backup's rules come after the first account's (both have the default ones).
    await t.prisma.routingRule.updateMany({ where: { providerAccountId: backup.id }, data: { priority: 200 } });
    await refused(3);
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    expect((await t.prisma.payment.findFirstOrThrow({ where: { bookingId } })).providerAccountId).toBe(backup.id);
    const r = (await admin.get(READINESS)).body;
    expect(r.verdict).toBe('test_only');
    expect(r.ways.flatMap((w: { accounts: Array<{ accountId: string }> }) => w.accounts.map((a) => a.accountId))).not.toContain(acc.id);
    expect(r.missing).toContainEqual(expect.objectContaining({ code: 'credentials_rejected', accountId: acc.id }));
  });
});

describe('refused credentials, changed in the panel (22.2 C): Stripe', () => {
  let g: StripeTestGateway;
  beforeEach(async () => {
    g = await stripeGateway(t);
    await onlyAccount(t, g.acc.id);
    g.revoke();
  });
  afterEach(async () => {
    await t.prisma.providerAccount.update({ where: { id: g.acc.id }, data: { status: 'paused' } });
    g.close();
  });

  const account = () => t.prisma.providerAccount.findUniqueOrThrow({ where: { id: g.acc.id } });
  const change = async (secretKey: string) => admin.put(`/admin/payments/provider-accounts/${g.acc.id}/credentials`, { version: (await account()).version, credentials: { secretKey } });
  /** Real charges through checkout, with the key revoked at Stripe. */
  async function attempts(times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      const { reference } = await approvedBooking(t, admin, await pricedWorld(admin), c);
      expect((await c.pay(reference, { method: 'card' })).status).not.toBe(201);
    }
  }

  it('new_credentials_end_it: the breaker closes and so does the task, with nothing touched in the database; the refused ones change nothing', async () => {
    await attempts(3);
    expect((await t.prisma.providerAccountHealth.findUniqueOrThrow({ where: { providerAccountId: g.acc.id } })).openUntil!.getUTCFullYear()).toBe(9999);
    expect(await openTasks(g.acc.id)).toHaveLength(1);
    const same = await change(g.secretKey);
    expect([same.status, same.body.code]).toEqual([422, 'connection_test_failed']);
    expect(await openTasks(g.acc.id)).toHaveLength(1);
    expect((await admin.get(READINESS)).body.verdict).toBe('nobody');

    expect((await change(g.newKey())).status).toBe(200);
    expect(await t.prisma.providerAccountHealth.findUniqueOrThrow({ where: { providerAccountId: g.acc.id } })).toMatchObject({ openedAt: null, openUntil: null, consecutiveFailures: 0 });
    expect(await openTasks(g.acc.id)).toHaveLength(0);
    expect((await admin.get(READINESS)).body.verdict).toBe('test_only');
    const { reference } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  });

  it('new_credentials_before_the_webhook_secret: the key was accepted, so the breaker closes all the same', async () => {
    await attempts(3);
    const row = await account();
    // As an account whose webhook secret was never entered: Stripe reports that only once the key is good.
    await t.prisma.providerAccount.update({ where: { id: row.id }, data: { webhookSecretCiphertext: null, webhookKeyVersion: null, credentialsChangedAt: new Date(row.credentialsChangedAt.getTime() + 1000) } });
    const ok = await change(g.newKey());
    expect([ok.status, ok.body.connectionTest]).toEqual([200, 'webhook_secret_missing']);
    expect((await t.prisma.providerAccountHealth.findUniqueOrThrow({ where: { providerAccountId: g.acc.id } })).openUntil).toBeNull();
    expect(await openTasks(g.acc.id)).toHaveLength(0);
  });

  it('a_late_refusal_of_the_old_credentials: it says nothing about the new ones', async () => {
    const before = (await account()).credentialsChangedAt;
    expect((await change(g.newKey())).status).toBe(200);
    await t.app.get(ProviderHealthService).failure(g.acc.id, 'provider_auth_failed', before);
    expect(await openTasks(g.acc.id)).toHaveLength(0);
    expect((await admin.get(READINESS)).body.verdict).toBe('test_only');
  });

  it('the_connection_test_tells_it_too: a refused one opens the task', async () => {
    const r = await admin.post(`/admin/payments/provider-accounts/${g.acc.id}/connection-test`, {});
    expect(r.status).toBe(200);
    expect(await openTasks(g.acc.id)).toHaveLength(1);
    expect((await admin.get(READINESS)).body.missing).toContainEqual(expect.objectContaining({ code: 'credentials_rejected', accountId: g.acc.id }));
  });
});
