// Task 20.fix-1 (plan docs/plans/20.fix-1-ledger-check-tasks.md): `run()` of the daily ledger check opens the task of every
// kind of finding. The other files look at `check()` and `checkPage()`, which only find; this one looks at the tasks.
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { taskUpdateSchema } from '@mt/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAILURES_BEFORE_PROBE, LEDGER_CHECK_REF, PaymentLedgerCheckService, UNREPORTED_PER_TASK, ledgerCappedRef, ledgerCheckRef, ledgerUnreportedRef,
} from '../../../src/modules/payments/core/ledger-check.service';
import type { LedgerCheckPage, LedgerFinding, LedgerFindingKind } from '../../../src/modules/payments/core/ledger-check.service';
import { PAYMENT_SETTINGS } from '../../../src/modules/payments/core/settings';
import { NIL_UUID } from '../../../src/platform/audit/audit.service';
import { COMMON_PERMISSIONS_KEYS } from '../../../src/platform/common/permissions';
import { TasksService } from '../../../src/platform/common/tasks/tasks.service';
import { AppError } from '../../../src/platform/errors/safe-error';
import { SettingsService } from '../../../src/platform/flags/flags.service';
import { TestApp, makeApp } from '../../support/auth';
import { ALL_BOOKING_PERMISSIONS, cleanBookingEvents } from '../../support/bookings';
import { CATALOGUE_AND_PRICING, closeCatalogue, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { connect } from '../../support/ledger';
import { ALL_PAYMENT_PERMISSIONS, approvedBooking, cleanPayments, onlyAccount, payingCustomer, simulatorAccount } from '../../support/payments';
import type { PayingCustomer } from '../../support/payments';
import { pricedWorld } from '../../support/pricing';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/** Every kind there is: a new kind does not compile until it is added here. */
const KINDS: Record<LedgerFindingKind, LedgerFinding['entityType']> = {
  missing_payment_posting: 'Payment', missing_refund_posting: 'Refund', missing_chargeback: 'Dispute', booking_total: 'Booking', booking_split: 'Booking',
  clearing: 'ProviderAccount', empty_transaction: 'LedgerTransaction', missing_fee_posting: 'SettlementLine', fee_without_line: 'LedgerTransaction',
  missing_supplier_payment_posting: 'SupplierPayment',
};
const CURSOR = PAYMENT_SETTINGS.ledgerCheckCursor.key;
const PREFIX = 'payments:ledger_check:';

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let svc: PaymentLedgerCheckService;
let tasks: TasksService;
let cursorBefore: string;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS, COMMON_PERMISSIONS_KEYS.taskRead, COMMON_PERMISSIONS_KEYS.taskWrite, COMMON_PERMISSIONS_KEYS.taskManageAutomated]);
  await onlyAccount(t, (await simulatorAccount(t)).id);
  c = await payingCustomer(t);
  svc = t.app.get(PaymentLedgerCheckService);
  tasks = t.app.get(TasksService);
});
// The cursor belongs to the shared database: every test gives it back as it was.
beforeEach(async () => {
  cursorBefore = await t.app.get(SettingsService).get<string>(CURSOR, '');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.get(SettingsService).set(CURSOR, cursorBefore);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const openTasks = (entityId: string) => t.prisma.task.findMany({ where: { entityId, source: 'system', status: 'open', deletedAt: null } });
const openRef = (sourceRef: string) => t.prisma.task.findMany({ where: { sourceRef, source: 'system', status: 'open', deletedAt: null } });
const page = (findings: LedgerFinding[], next: string | null = null, over: Partial<LedgerCheckPage> = {}) => vi.spyOn(svc, 'checkPage').mockResolvedValue({ findings, next, ...over });
const cursor = () => t.app.get(SettingsService).get<string>(CURSOR, '');
const finding = (kind: LedgerFindingKind): LedgerFinding => ({ kind, entityType: KINDS[kind], entityId: randomUUID() });
const errors = () => vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

/** createSystemIn fails for the references `fails` picks, and works as always for the rest. */
function failing(fails: (sourceRef: string) => boolean, err: () => Error = () => new AppError('refused_here', 'Refused')) {
  const real = tasks.createSystemIn.bind(tasks);
  return vi.spyOn(tasks, 'createSystemIn').mockImplementation(async (tx, input) => {
    if (fails(input.sourceRef)) throw err();
    return real(tx, input);
  });
}

describe('run() opens the task of every finding (task 20.fix-1)', () => {
  it('a payment collected and not posted, from the database, opens its task', async () => {
    const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
    const db = await connect('owner');
    try {
      await db.query('BEGIN');
      await db.query('ALTER TABLE payments DISABLE TRIGGER payments_guard');
      await db.query(`UPDATE payments SET status = 'succeeded', "succeededAt" = now(), "liveBookingId" = NULL, version = version + 1 WHERE id = $1::uuid`, [p.id]);
      await db.query('ALTER TABLE payments ENABLE TRIGGER payments_guard');
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
    expect((await svc.check({ bookingIds: [bookingId] })).map((f) => f.kind)).toEqual(['missing_payment_posting', 'booking_total']);
    const ledger = () => Promise.all([t.prisma.ledgerTransaction.count(), t.prisma.ledgerEntry.count()]);
    const before = await ledger();
    await svc.run({ bookingIds: [bookingId] });
    // It reports and never corrects.
    expect(await ledger()).toEqual(before);
    expect(await openTasks(p.id)).toHaveLength(1);
    expect(await openTasks(bookingId)).toHaveLength(1);
  });

  it.each(Object.entries(KINDS) as Array<[LedgerFindingKind, LedgerFinding['entityType']]>)('%s: one task, also after a second run', async (kind, entityType) => {
    const f = finding(kind);
    page([f]);
    await svc.run();
    await svc.run();
    const open = await openTasks(f.entityId);
    expect(open.map((x) => [x.entityType, x.sourceRef])).toEqual([[entityType, ledgerCheckRef(f)]]);
    expect(open[0]!.description).toContain(`(${kind})`);
  });

  it('references_that_worked_keep_their_exact_form, so tasks already open are not opened again; no two kinds share one', () => {
    const id = randomUUID();
    for (const kind of ['missing_chargeback', 'booking_total', 'booking_split', 'clearing', 'empty_transaction', 'missing_fee_posting', 'fee_without_line'] as const) {
      expect(ledgerCheckRef({ kind, entityId: id })).toBe(`payments:ledger_check:${kind}:${id}`);
    }
    expect(Object.keys(LEDGER_CHECK_REF).sort()).toEqual(Object.keys(KINDS).sort());
    expect(new Set(Object.values(LEDGER_CHECK_REF)).size).toBe(Object.keys(KINDS).length);
  });

  it('the cursor moves on after a full page', async () => {
    const next = randomUUID();
    page([finding('missing_payment_posting'), finding('booking_split')], next);
    await svc.run();
    expect(await cursor()).toBe(next);
  });
});

describe('a finding whose task cannot be opened never hides the others (task 20.fix-1)', () => {
  it('the others get their task, the summary names it, the cursor moves on, and it is tried again', async () => {
    const [a, bad, z] = [finding('missing_payment_posting'), finding('booking_total'), finding('booking_split')];
    const next = randomUUID();
    page([a, bad, z], next);
    const log = errors();
    const spy = failing((ref) => ref === ledgerCheckRef(bad));
    await svc.run();
    await svc.run();
    expect([(await openTasks(a.entityId)).length, (await openTasks(bad.entityId)).length, (await openTasks(z.entityId)).length]).toEqual([1, 0, 1]);
    const summary = await openRef(ledgerUnreportedRef([bad]));
    expect(summary).toHaveLength(1);
    expect(summary[0]!.description).toContain(bad.entityId);
    expect(summary[0]!.description).toContain('refused_here');
    // About the check, not about the booking: nothing that counts a record's tasks sees it.
    expect([summary[0]!.entityType, summary[0]!.entityId]).toEqual(['LedgerCheck', NIL_UUID]);
    expect(await cursor()).toBe(next);
    expect(log.mock.calls.map((x) => String(x[0]))).toContain(`ledger check: no task for booking_total Booking ${bad.entityId} (refused_here)`);
    // The cause goes away: the next run opens its own task.
    spy.mockRestore();
    await svc.run();
    expect(await openTasks(bad.entityId)).toHaveLength(1);
  });

  it('a run narrowed to some bookings never moves the cursor, also when a finding fails', async () => {
    const bad = finding('booking_total');
    page([bad], randomUUID());
    errors();
    failing((ref) => ref === ledgerCheckRef(bad));
    await svc.run({ bookingIds: [bad.entityId] });
    expect(await openRef(ledgerUnreportedRef([bad]))).toHaveLength(1);
    expect(await cursor()).toBe(cursorBefore);
  });

  it('no_error_text_in_the_task_or_the_log: only its code', async () => {
    const bad = finding('missing_refund_posting');
    page([bad]);
    const log = errors();
    failing((ref) => ref === ledgerCheckRef(bad), () => new Error('Key (email)=(jane.citizen@example.test) already exists'));
    await svc.run();
    const [summary] = await openRef(ledgerUnreportedRef([bad]));
    expect(summary!.description).toContain('unexpected_error');
    expect(log).toHaveBeenCalled();
    for (const text of [JSON.stringify(summary), JSON.stringify(log.mock.calls)]) expect(text).not.toMatch(/jane|example\.test|already exists/);
  });

  it('two kinds that fail in one run are two summaries, each with its own findings and none of the other\'s (task 20.fix-2)', async () => {
    const [a, b, a2] = [finding('booking_total'), finding('missing_refund_posting'), finding('booking_total')];
    const next = randomUUID();
    page([a, b, a2], next);
    errors();
    failing((ref) => [a, b, a2].some((f) => ref === ledgerCheckRef(f)));
    await svc.run();
    const [totals, refunds] = [await openRef(ledgerUnreportedRef([a, a2])), await openRef(ledgerUnreportedRef([b]))];
    expect([totals.length, refunds.length]).toEqual([1, 1]);
    for (const id of [a.entityId, a2.entityId]) expect([totals[0]!.description!.includes(id), refunds[0]!.description!.includes(id)]).toEqual([true, false]);
    expect([totals[0]!.description!.includes(b.entityId), refunds[0]!.description!.includes(b.entityId)]).toEqual([false, true]);
    expect([totals[0]!.title, refunds[0]!.title].map((x) => /could not report (\d) of/.exec(x)?.[1])).toEqual(['2', '1']);
    expect(await cursor()).toBe(next);
  });

  it('two lists of the same size are two summaries', async () => {
    const [one, two] = [finding('clearing'), finding('clearing')];
    errors();
    failing((ref) => [ledgerCheckRef(one), ledgerCheckRef(two)].includes(ref));
    page([one]);
    await svc.run();
    page([two]);
    await svc.run();
    expect(ledgerUnreportedRef([one])).not.toBe(ledgerUnreportedRef([two]));
    for (const f of [one, two]) {
      const open = await openRef(ledgerUnreportedRef([f]));
      expect(open).toHaveLength(1);
      expect(open[0]!.description).toContain(f.entityId);
    }
    // The order they were found in does not matter.
    expect(ledgerUnreportedRef([one, two])).toBe(ledgerUnreportedRef([two, one]));
  });

  it('many failures of the kind with the longest name: every id is in a summary, and each summary can be closed from the editor', async () => {
    const longest = (Object.keys(KINDS) as LedgerFindingKind[]).sort((x, y) => (y + KINDS[y]).length - (x + KINDS[x]).length)[0]!;
    expect(longest).toBe('missing_supplier_payment_posting');
    const bad = Array.from({ length: 2 * UNREPORTED_PER_TASK + 50 }, () => finding(longest));
    page(bad);
    errors();
    let n = 0;
    // Three different codes as long as they are written: the longest description there can be.
    failing((ref) => ref.startsWith(`${PREFIX}${LEDGER_CHECK_REF[longest]}:`), () => new AppError(`code_${(n += 1) % 7}_`.padEnd(90, 'x'), 'Refused'));
    await svc.run();
    const refs = bad.map((f) => f.entityId).sort();
    const summaries = await t.prisma.task.findMany({ where: { sourceRef: { startsWith: `${PREFIX}unreported:` }, status: 'open', description: { contains: longest } } });
    const mine = summaries.filter((x) => refs.some((id) => x.description!.includes(id)));
    expect(mine).toHaveLength(3);
    const named = mine.flatMap((x) => x.description!.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? []).sort();
    expect(named).toEqual(refs);
    for (const x of mine) {
      expect(taskUpdateSchema.safeParse({ version: x.version, title: x.title, description: x.description, status: 'done' }).success, `${x.description!.length} characters`).toBe(true);
      const closed = await admin.patch(`/admin/tasks/${x.id}`, { version: x.version, title: x.title, description: x.description, status: 'done' });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    }
  });

  it('when the summary cannot be opened either, the run fails with the first error and the cursor stays', async () => {
    page([finding('booking_total')], randomUUID());
    errors();
    failing((ref) => ref.startsWith(PREFIX), () => new Error('the first cause'));
    await expect(svc.run()).rejects.toThrow('the first cause');
    expect(await cursor()).toBe(cursorBefore);
    vi.restoreAllMocks();
    // Only the summary fails: still the finding's own error.
    page([finding('booking_total')], randomUUID());
    errors();
    const real = tasks.createSystemIn.bind(tasks);
    vi.spyOn(tasks, 'createSystemIn').mockImplementation(async (tx, input) => {
      if (input.sourceRef.startsWith(`${PREFIX}unreported:`)) throw new Error('the summary');
      if (input.sourceRef.startsWith(`${PREFIX}booking_total:`)) throw new Error('the finding');
      return real(tx, input);
    });
    await expect(svc.run()).rejects.toThrow('the finding');
    expect(await cursor()).toBe(cursorBefore);
  });

  it('a database that is down stops the run after a few findings, not after thousands of waits', async () => {
    page(Array.from({ length: 1000 }, () => finding('booking_total')), randomUUID());
    errors();
    const spy = failing(() => true, () => new Error('no connection'));
    await expect(svc.run()).rejects.toThrow('no connection');
    // The findings and one probe.
    expect(spy).toHaveBeenCalledTimes(FAILURES_BEFORE_PROBE + 1);
    expect(await cursor()).toBe(cursorBefore);
  });

  it('many findings refused in a row do not stop the run while tasks can be written, and the probe leaves nothing', async () => {
    const bad = Array.from({ length: 3 * FAILURES_BEFORE_PROBE }, () => finding('missing_payment_posting'));
    const good = finding('booking_split');
    const next = randomUUID();
    page([...bad, good], next);
    errors();
    failing((ref) => ref.startsWith(`${PREFIX}missing_payment:`));
    await svc.run();
    expect(await openTasks(good.entityId)).toHaveLength(1);
    expect(await cursor()).toBe(next);
    expect(await t.prisma.task.count({ where: { sourceRef: `${PREFIX}probe` } })).toBe(0);
  });
});

describe('a list cut short is reported (task 20.fix-1)', () => {
  it.each(['missing_fee_posting', 'fee_without_line', 'missing_supplier_payment_posting', 'empty_transaction'] as const)('%s: one task about the kind, once', async (kind) => {
    // Closed by hand when it was dealt with; a leftover of an earlier run on this database would hide a new one.
    await t.prisma.task.updateMany({ where: { sourceRef: ledgerCappedRef(kind), status: 'open' }, data: { status: 'done' } });
    errors();
    page([], null, { capped: [kind] });
    await svc.run();
    await svc.run();
    const open = await openRef(ledgerCappedRef(kind));
    expect(open).toHaveLength(1);
    expect([open[0]!.entityType, open[0]!.entityId]).toEqual(['LedgerCheck', NIL_UUID]);
  });

  it('when that task cannot be opened the run fails and the cursor stays, but the findings listed have theirs (task 20.fix-2)', async () => {
    const kind = 'missing_fee_posting';
    await t.prisma.task.updateMany({ where: { sourceRef: ledgerCappedRef(kind), status: 'open' }, data: { status: 'done' } });
    const listed = finding(kind);
    page([listed], randomUUID(), { capped: [kind] });
    errors();
    const spy = failing((ref) => ref === ledgerCappedRef(kind), () => new Error('the cut list'));
    await expect(svc.run()).rejects.toThrow('the cut list');
    expect(await cursor()).toBe(cursorBefore);
    expect(await openTasks(listed.entityId)).toHaveLength(1);
    spy.mockRestore();
    await svc.run();
    expect(await openRef(ledgerCappedRef(kind))).toHaveLength(1);
    expect(await openTasks(listed.entityId)).toHaveLength(1);
  });
});
