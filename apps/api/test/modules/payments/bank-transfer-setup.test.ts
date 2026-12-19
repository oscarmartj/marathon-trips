// Task 19.4 (plan docs/plans/19.4.md): the bank details of "PayID or bank transfer" entered from the panel, through HTTP
// and a real PostgreSQL. The dead end of the admin audit (B-flows F3/F5, bug 2), the masking after saving, the audit trail
// without the values, the connection test and activation, a transfer recorded once in the ledger, and the failure paths.
// Test data only: BSB 000-000, account 12345678 and addresses at example.test.
import { ConsoleLogger, Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ManualMethodsService } from '../../../src/modules/payments/core/manual-methods.service';
import { PaymentRouting } from '../../../src/modules/payments/core/routing';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import { TestApp, makeApp } from '../../support/auth';
import { ledgerOf } from '../../support/ledger';
import { CATALOGUE_AND_PRICING, Client, closeCatalogue, staffClient } from '../../support/catalogue';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents } from '../../support/bookings';
import { pricedWorld } from '../../support/pricing';
import { ALL_PAYMENT_PERMISSIONS, PayingCustomer, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, simulatorAccount } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ACCOUNTS = '/admin/payments/provider-accounts';
const METHOD = '/admin/payments/methods/payid_transfer';
const BSB = '000-000';
const ACCOUNT_NUMBER = '12345678';
const PAYID = 'payments@example.test';
const DETAILS = {
  enabled: true, countries: ['AU'], displayOrder: 0, instructions: null, payeeName: 'Tabiso Run Test',
  payId: { type: 'email', value: PAYID }, bank: { bsb: BSB, accountNumber: ACCOUNT_NUMBER },
};
/** The values that must never come back to the panel, reach a log line or sit in the audit trail. */
const SECRET_VALUES = [ACCOUNT_NUMBER, BSB, PAYID, 'payments@'];

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let simId: string;
let manualId: string;
let output: string[] = [];
let previousLogger: unknown;
const writes: Array<ReturnType<typeof vi.spyOn>> = [];

type MethodView = { method: string; version: number; enabled: boolean; payeeName: string | null; payId: { type: string; value: string } | null; bank: { bsb: string; accountNumber: string } | null; problems: string[] };
const methodOf = async (method = 'payid_transfer'): Promise<MethodView> => ((await admin.get('/admin/payments/methods')).body.items as MethodView[]).find((m) => m.method === method)!;
const save = async (over: Record<string, unknown> = {}, who: Client = admin, method = 'payid_transfer') =>
  who.put(`/admin/payments/methods/${method}`, { version: (await methodOf(method)).version, ...DETAILS, ...over });
const rowOf = () => t.prisma.paymentMethodConfig.findUnique({ where: { method: 'payid_transfer' } });
const auditCount = () => t.prisma.auditLog.count({ where: { action: 'payments.methodConfig.updated' } });
const staleStaff = async () => {
  const s = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);
  // The last authenticator check was six minutes ago: payments.method.manage needs one in the last five.
  await t.prisma.session.updateMany({ where: { userId: s.staff.id, revokedAt: null }, data: { mfaVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
  return s;
};

beforeAll(async () => {
  t = await makeApp({}, { allLogs: true });
  admin = await paymentsStaff(t);
  simId = (await simulatorAccount(t)).id;
  await onlyAccount(t, simId);
  c = await payingCustomer(t);
  // Start from the state of a fresh install: neither manual method is on or has details.
  for (const m of ['payid_transfer', 'manual_other']) {
    const r = await save({ enabled: false, countries: [], payeeName: null, payId: null, bank: null, confirmCoverageLoss: true }, admin, m);
    if (r.status !== 200) throw new Error(`reset ${m} failed ${r.status} ${JSON.stringify(r.body)}`);
  }
  // The testing module installs a logger that drops every level below "error" whatever `allLogs` says (found by the control
  // in the last test of this file), so "log", "warn", "debug" and "verbose" lines would never reach the spies. Print them.
  previousLogger = (Logger as unknown as { staticInstanceRef?: unknown }).staticInstanceRef;
  Logger.overrideLogger(new ConsoleLogger({ logLevels: ['error', 'warn', 'log', 'debug', 'verbose'] }));
  // Everything the API prints from here on is kept, to check that no bank detail reaches a log line.
  for (const stream of [process.stdout, process.stderr]) {
    writes.push(vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      output.push(String(chunk));
      const done = rest.find((r) => typeof r === 'function') as (() => void) | undefined;
      done?.();
      return true;
    }) as typeof stream.write));
  }
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) writes.push(vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void output.push(a.map(String).join(' '))));
});

afterAll(async () => {
  for (const w of writes) w.mockRestore();
  Logger.overrideLogger(previousLogger as never);
  // Leave the shared database as other files expect it: no manual account taking money, the method off.
  if (manualId) await t.prisma.providerAccount.update({ where: { id: manualId }, data: { status: 'paused' } });
  await t.prisma.providerAccount.update({ where: { id: simId }, data: { status: 'paused' } });
  await save({ enabled: false, confirmCoverageLoss: true });
  await cleanPayments(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'bookings.maintenance' AND data ? 'bookingId'`);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
  await t.close();
});

describe('bank details in the bank transfer setup (task 19.4)', () => {
  it('dead_end_without_bank_details: the account cannot pass its test or be activated', async () => {
    const made = await admin.post(ACCOUNTS, { adapterKey: 'manual', displayName: 'E2E bank transfer', mode: 'test' });
    expect([made.status, made.body.connectionTest]).toEqual([201, 'manual_instructions_invalid']);
    manualId = made.body.id as string;
    const tested = await admin.post(`${ACCOUNTS}/${manualId}/connection-test`);
    expect([tested.status, tested.body.result]).toEqual([200, 'manual_instructions_invalid']);
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: manualId } });
    const activated = await admin.post(`${ACCOUNTS}/${manualId}/status`, { version: row.version, status: 'active' });
    expect([activated.status, activated.body.code]).toEqual([409, 'connection_test_required']);
    expect((await methodOf()).problems).toEqual(expect.arrayContaining(['payee_name_missing', 'payee_account_missing', 'countries_missing']));
    // Task 20.2 (review of the plan, R1): a bank transfer made in the panel keeps its default rules (routing only loads
    // accounts with rules), unlike a provider gateway; and "Can customers pay?" says the bank details are missing.
    const manualRules = await t.prisma.routingRule.findMany({ where: { providerAccountId: manualId }, select: { method: true, enabled: true } });
    expect(manualRules.map((r) => `${r.method}:${r.enabled}`).sort()).toEqual(['manual_other:true', 'payid_transfer:true']);
    const readiness = await admin.get('/admin/payments/pay-readiness');
    expect([readiness.status, readiness.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(readiness.body.missing).toContainEqual({ code: 'bank_details_missing' });
  });

  it('failure paths: no permission, no fresh authenticator check, invalid formats; nothing is saved', async () => {
    const before = await rowOf();
    const audits = await auditCount();
    // No permission to manage payment methods (may read them).
    const reader = await staffClient(t, [...CATALOGUE_AND_PRICING, 'payments.method.read']);
    const refused = await save({}, reader);
    expect([refused.status, refused.body.code]).toEqual([403, 'forbidden']);
    // The right permission, but the last authenticator check is too old.
    const stale = await save({}, await staleStaff());
    expect([stale.status, stale.body.code]).toEqual([403, 'step_up_required']);
    // Formats the API refuses, each with the problem that names its field.
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ bank: { bsb: '12-345', accountNumber: ACCOUNT_NUMBER } }, 'bsb_invalid'],
      [{ bank: { bsb: '1234567', accountNumber: ACCOUNT_NUMBER } }, 'bsb_invalid'],
      [{ bank: { bsb: BSB, accountNumber: 'abc' } }, 'account_number_invalid'],
      [{ bank: { bsb: BSB, accountNumber: '123' } }, 'account_number_invalid'],
      [{ payId: { type: 'email', value: 'not-an-email' } }, 'payid_invalid'],
      [{ payId: { type: 'phone', value: '0400 000 000' } }, 'payid_invalid'],
      [{ payId: { type: 'abn', value: '123' } }, 'payid_invalid'],
      [{ payId: { type: 'email', value: 'p•••@example.test' } }, 'payid_invalid'],
      [{ bank: { bsb: '•••-000', accountNumber: '•••••678' } }, 'bsb_invalid'],
      [{ payId: null, bank: null }, 'payee_account_missing'],
      [{ payeeName: null }, 'payee_name_missing'],
    ];
    for (const [over, problem] of bad) {
      const r = await save(over);
      expect([r.status, r.body.code], JSON.stringify(over)).toEqual([422, 'payee_details_invalid']);
      expect(r.body.problems, JSON.stringify(over)).toContain(problem);
      expect(JSON.stringify(r.body)).not.toContain('•');
    }
    // A PayID kind the API does not know is refused by the schema, by path only.
    const kind = await save({ payId: { type: 'bsb', value: '000000' } });
    expect([kind.status, kind.body.code, kind.body.fields]).toEqual([422, 'validation_failed', ['payId.type']]);
    expect(await rowOf()).toEqual(before);
    expect(await auditCount()).toBe(audits);
  });

  it('saving_masks_the_details_and_keeps_them_out_of_the_audit_trail; a retry with the same version changes nothing', async () => {
    const version = (await methodOf()).version;
    const saved = await admin.put(METHOD, { version, ...DETAILS });
    expect(saved.status).toBe(200);
    const masked = { payeeName: 'Tabiso Run Test', payId: { type: 'email', value: 'p•••@example.test' }, bank: { bsb: '•••-000', accountNumber: '•••••678' } };
    expect(saved.body).toMatchObject({ ...masked, enabled: true, countries: ['AU'], problems: [], version: version + 1 });
    const listed = await admin.get('/admin/payments/methods');
    expect((listed.body.items as MethodView[]).find((m) => m.method === 'payid_transfer')).toMatchObject(masked);
    for (const body of [saved.body, listed.body]) for (const v of [ACCOUNT_NUMBER, BSB, PAYID]) expect(JSON.stringify(body)).not.toContain(v);
    // Stored in full, as the customers' instructions need them.
    expect(await rowOf()).toMatchObject({ bsb: '000000', accountNumber: ACCOUNT_NUMBER, payId: PAYID, payIdType: 'email' });

    // The audit trail says what changed, never the values, and keeps no copy elsewhere.
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'payments.methodConfig.updated' }, orderBy: { occurredAt: 'desc' } });
    const changes = audit.changes as Record<string, unknown>;
    expect([changes.payId, changes.bsb, changes.accountNumber]).toEqual(['[changed]', '[changed]', '[changed]']);
    for (const v of [ACCOUNT_NUMBER, '"000000"', PAYID]) expect(JSON.stringify(changes)).not.toContain(v);
    expect(await t.prisma.auditPiiValue.count({ where: { auditLogId: audit.id } })).toBe(0);

    // The same request again (a double click, a retry after a lost answer) is refused by its version: one change, one audit row.
    const audits = await auditCount();
    const again = await admin.put(METHOD, { version, ...DETAILS });
    expect([again.status, again.body.code]).toEqual([409, 'version_conflict']);
    expect(await auditCount()).toBe(audits);

    // The customer still gets the full details to pay with.
    const shown = await t.app.get(ManualMethodsService).instructionsFor(t.prisma, { method: 'payid_transfer', amountMinor: 50000n, currency: 'AUD', reference: 'MT-TEST01', expiresAt: new Date() });
    expect(shown).toMatchObject({ payeeName: 'Tabiso Run Test', payId: { type: 'email', value: PAYID }, bank: { bsb: BSB, accountNumber: ACCOUNT_NUMBER } });
  });

  it('after_saving_the_test_passes_and_the_account_activates (test mode only)', async () => {
    const tested = await admin.post(`${ACCOUNTS}/${manualId}/connection-test`);
    expect([tested.status, tested.body.result]).toEqual([200, 'ok']);
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: manualId } });
    const activated = await admin.post(`${ACCOUNTS}/${manualId}/status`, { version: row.version, status: 'active' });
    expect([activated.status, activated.body.status]).toEqual([200, 'active']);
    expect((await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: manualId } })).mode).toBe('test');
    // Task 20.2 (R1): made in the panel, details saved, activated: routing offers the transfer through it.
    const pairs = await t.prisma.$transaction((tx) => t.app.get(PaymentRouting).coverageAccounts(tx, { countries: ['AU'], currency: 'AUD' }));
    expect(pairs.find((p) => p.method === 'payid_transfer')?.accountIds).toContain(manualId);
    const readiness = (await admin.get('/admin/payments/pay-readiness')).body as { missing: Array<{ code: string }>; ways: Array<{ method: string; kind: string; accounts: Array<{ accountId: string }> }> };
    expect(readiness.missing.map((m) => m.code)).not.toContain('bank_details_missing');
    expect(readiness.ways.find((w) => w.method === 'payid_transfer')).toMatchObject({ kind: 'transfer', accounts: [expect.objectContaining({ accountId: manualId })] });
    expect(JSON.stringify(readiness)).not.toMatch(/12345678|000-000|payments@example/);
  });

  it('with_the_account_active_a_transfer_lands_in_the_ledger_once, with its idempotency key', async () => {
    const w = await pricedWorld(admin);
    const b = await approvedBooking(t, admin, w, c);
    const booking = await t.prisma.booking.findUniqueOrThrow({ where: { id: b.bookingId } });
    const body = { method: 'payid_transfer', amountMinor: booking.depositMinor.toString(), reference: `BANK-${Date.now().toString(36).toUpperCase()}` };
    const first = await admin.post(`/admin/payments/bookings/${b.bookingId}/inbound-payments`, body);
    expect([first.status, first.body.replayed, first.body.transfer.status]).toEqual([200, false, 'succeeded']);
    const again = await admin.post(`/admin/payments/bookings/${b.bookingId}/inbound-payments`, body);
    expect([again.status, again.body.replayed, again.body.transfer.id]).toEqual([200, true, first.body.transfer.id]);
    const payments = await t.prisma.payment.findMany({ where: { bookingId: b.bookingId, origin: 'inbound' } });
    expect(payments).toHaveLength(1);
    expect(payments[0]!.idempotencyKey).toMatch(new RegExp(`^booking:${b.bookingId}:inbound:\\d+$`));
    expect([payments[0]!.providerAccountId, payments[0]!.amountMinor]).toEqual([manualId, booking.depositMinor]);
    expect(await ledgerOf(t, b.bookingId)).toEqual([
      { idempotencyKey: `payment:${first.body.transfer.id}:succeeded`, kind: 'payment', entries: { clearing: booking.depositMinor, customer_funds: -booking.depositMinor } },
    ]);
    expect(await t.app.get(PaymentLedgerCheckService).check({ bookingIds: [b.bookingId] })).toEqual([]);
  });

  it('no bank detail reached a log line, and the capture is proven to work', () => {
    // Control: a known marker sent through the API's logger, console and stderr must be in the captured output. If the
    // spies caught nothing, the "not.toContain" checks below would pass for nothing, so this fails first.
    const marker = `capture-control-${Date.now().toString(36)}`;
    new Logger('BankTransferSetupControl').log(`${marker}-nest-log`);
    new Logger('BankTransferSetupControl').error(`${marker}-nest-error`);
    console.warn(`${marker}-console`);
    const all = output.join('\n');
    for (const via of ['nest-log', 'nest-error', 'console']) expect(all).toContain(`${marker}-${via}`);
    // The output of the whole file is checked, not only the marker.
    expect(output.length).toBeGreaterThan(3);
    for (const v of SECRET_VALUES) expect(all).not.toContain(v);
    output = [];
  });
});
