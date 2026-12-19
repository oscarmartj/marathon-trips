// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, sections 1, 3 and 7), through HTTP and a real PostgreSQL:
// "Can customers pay?" and the derived "test payment" step. Failure paths first: no permission, no secret in any answer,
// nothing written; a test payment that only counts with the current credentials; production offers nothing.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { payReadinessViewSchema } from '@mt/shared';
import { ProviderGateway, credentialsAad } from '../../../src/modules/payments/core/gateway';
import { CollectionCoverageGuard } from '../../../src/modules/payments/core/coverage-guard';
import { ManualMethodsService } from '../../../src/modules/payments/core/manual-methods.service';
import { PayReadinessService } from '../../../src/modules/payments/core/pay-readiness.service';
import { PaymentRouting } from '../../../src/modules/payments/core/routing';
import { TermsService } from '../../../src/modules/payments/core/terms.service';
import { PAYMENTS_PERMISSIONS } from '../../../src/modules/payments/manifest';
import { TestApp, makeApp } from '../../support/auth';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { cleanBookingEvents } from '../../support/bookings';
import { pricedWorld } from '../../support/pricing';
import {
  PayingCustomer, SimAccount, approvedBooking, cleanPayments, deliver, eventFor, onlyAccount, payingCustomer, paymentsStaff, sim, simulatorAccount,
} from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const READINESS = '/admin/payments/pay-readiness';
let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let acc: SimAccount;

type Step = { id: string; state: string; code?: string };
const testStep = async (accountId = acc.id): Promise<string> => {
  const s = ((await admin.get(`/admin/payments/provider-accounts/${accountId}/setup`)).body.steps as Step[]).find((x) => x.id === 'test_payment_succeeded')!;
  return s.code ? `${s.state}:${s.code}` : s.state;
};

/**
 * A change of the account's credentials at `at`, as the panel's change does (same values, new ciphertext, tested at the
 * change time): the database moves credentialsChangedAt only with the secrets, and only forward.
 */
async function rekey(at: Date) {
  const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
  const plain = t.box.decrypt(row.credentialsCiphertext!, row.credentialsKeyVersion!, credentialsAad(acc.id));
  const sealed = t.box.encrypt(plain, credentialsAad(acc.id));
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { credentialsCiphertext: sealed.ciphertext, credentialsKeyVersion: sealed.keyVersion, credentialsChangedAt: at, lastConnectionTestAt: at, lastConnectionTestResult: 'ok' } });
}

/** A real payment on the account, through checkout and a signed simulator event; returns the payment row. */
async function paidOn(a: SimAccount) {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  const p0 = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
  sim.settle(a.id, p0.providerPaymentRef!, 'succeeded');
  expect((await deliver(t, a, await eventFor(t, a, p0.id))).outcome).toBe('processed');
  return t.prisma.payment.findUniqueOrThrow({ where: { id: p0.id } });
}

beforeAll(async () => {
  t = await makeApp();
  admin = await paymentsStaff(t);
  c = await payingCustomer(t);
  acc = await simulatorAccount(t);
  await onlyAccount(t, acc.id);
});

afterAll(async () => {
  await t.prisma.providerAccount.updateMany({ where: { id: acc.id }, data: { status: 'paused' } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
  await t.close();
});

describe('GET /admin/payments/pay-readiness (task 20.2)', () => {
  it('permission_and_no_store: 401 signed out, 403 without payments.providerAccount.read; no-store; the shared schema', async () => {
    expect((await t.http().get(READINESS)).status).toBe(401);
    const other = await staffClient(t, CATALOGUE_AND_PRICING);
    expect((await other.get(READINESS)).status).toBe(403);
    const reader = await staffClient(t, [PAYMENTS_PERMISSIONS.accountRead]);
    const r = await reader.get(READINESS);
    expect([r.status, r.headers['cache-control']]).toEqual([200, 'no-store']);
    const v = payReadinessViewSchema.parse(r.body);
    expect([v.currency, v.environmentMode, v.allAccountsTest]).toEqual(['AUD', 'test', true]);
    // While every account is in test mode it never says customers can pay for real.
    expect(v.verdict).not.toBe('real');
    expect(v.ways.find((w) => w.method === 'card')?.accounts.map((a) => a.accountId)).toContain(acc.id);
  });

  it('no_secret_and_nothing_written: no ciphertext, token hash, key or bank detail; no audit row', async () => {
    const before = await t.prisma.auditLog.count();
    const r = await admin.get(READINESS);
    const text = JSON.stringify(r.body);
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } });
    for (const secret of [row.credentialsCiphertext, row.webhookSecretCiphertext, row.webhookPathTokenHash, acc.secret, acc.pathToken]) expect(text).not.toContain(String(secret));
    expect(text).not.toMatch(/ciphertext|TokenHash|credentials|webhookSecret|bsb|accountNumber|payId/i);
    expect(await t.prisma.auditLog.count()).toBe(before);
  });
});

describe('the test payment step (task 20.2, criterion 6)', () => {
  it('waiting before any payment; done after a succeeded test payment; a signed event alone never counts', async () => {
    expect(await testStep()).toBe('waiting:no_test_payment_yet');
    expect(((await admin.get(READINESS)).body.missing as Array<{ code: string; accountId?: string }>)).toContainEqual(expect.objectContaining({ code: 'no_test_payment', accountId: acc.id }));
    const p = await paidOn(acc);
    expect(p.status).toBe('succeeded');
    expect(await testStep()).toBe('done');
    expect(((await admin.get(READINESS)).body.missing as Array<{ code: string; accountId?: string }>).filter((m) => m.accountId === acc.id)).toEqual([]);
  });

  it('a credential change sends it back to waiting, in words; a payment created before the change and succeeded after does not count', async () => {
    const first = await t.prisma.payment.findFirstOrThrow({ where: { providerAccountId: acc.id, status: 'succeeded' }, orderBy: { createdAt: 'desc' } });
    // The account's credentials change after its payment (the database trigger only lets the change time move forward, with them).
    await rekey(new Date(first.succeededAt!.getTime() + 1));
    expect(await testStep()).toBe('waiting:credentials_changed_since_last_payment');
    // A payment created with the old credentials and succeeded after the next change: it does not count.
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const inFlight = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    await rekey(new Date());
    sim.settle(acc.id, inFlight.providerPaymentRef!, 'succeeded');
    expect((await deliver(t, acc, await eventFor(t, acc, inFlight.id))).outcome).toBe('processed');
    const done = await t.prisma.payment.findUniqueOrThrow({ where: { id: inFlight.id } });
    const changedAt = (await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: acc.id } })).credentialsChangedAt;
    expect([done.status, done.createdAt < changedAt, done.succeededAt! >= changedAt]).toEqual(['succeeded', true, true]);
    expect(await testStep()).toBe('waiting:credentials_changed_since_last_payment');
    // A payment made entirely with the current credentials counts.
    await paidOn(acc);
    expect(await testStep()).toBe('done');
  });
});

describe('production (task 20.2, criterion 2; plan D2)', () => {
  it('route offers no test account in production, so nothing counts, not even a working test account', async () => {
    const gw = t.app.get(ProviderGateway);
    const prod = Object.create(gw, { env: { value: 'production' }, mode: { value: 'live' } }) as ProviderGateway;
    const routing = new PaymentRouting(prod, t.app.get(ManualMethodsService));
    const service = new PayReadinessService(t.prisma, routing, t.app.get(CollectionCoverageGuard), t.app.get(TermsService), t.app.get(ManualMethodsService), prod);
    const inTest = await t.app.get(PayReadinessService).view();
    expect(inTest.ways.length).toBeGreaterThan(0);
    const v = await service.view();
    expect([v.environmentMode, v.verdict, v.ways, v.uncoveredCountries]).toEqual(['live', 'nobody', [], ['AU']]);
    expect(v.missing.map((m) => m.code)).toContain('live_not_available');
    for (const code of ['no_test_payment', 'methods_off', 'account_paused']) expect(v.missing.map((m) => m.code)).not.toContain(code);
  });
});
