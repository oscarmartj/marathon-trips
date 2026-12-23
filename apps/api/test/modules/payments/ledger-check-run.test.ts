// Task 20.fix-1 (plan docs/plans/20.fix-1-ledger-check-tasks.md): `run()` of the daily ledger check opens the task of every
// kind of finding. The other files look at `check()` and `checkPage()`, which only find; this one looks at the tasks.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentLedgerCheckService } from '../../../src/modules/payments/core/ledger-check.service';
import type { LedgerFinding, LedgerFindingKind } from '../../../src/modules/payments/core/ledger-check.service';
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
const CURSOR = 'paymentLedgerCheckCursor';

let t: TestApp;
let admin: Client;
let c: PayingCustomer;
let svc: PaymentLedgerCheckService;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);
  await onlyAccount(t, (await simulatorAccount(t)).id);
  c = await payingCustomer(t);
  svc = t.app.get(PaymentLedgerCheckService);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

const openTasks = (entityId: string) => t.prisma.task.findMany({ where: { entityId, source: 'system', status: 'open', deletedAt: null } });
const page = (findings: LedgerFinding[], next: string | null) => vi.spyOn(svc, 'checkPage').mockResolvedValue({ findings, next });
const cursor = async () => (await t.prisma.setting.findUnique({ where: { key: CURSOR } }))?.value;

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
    await svc.run({ bookingIds: [bookingId] });
    expect(await openTasks(p.id)).toHaveLength(1);
    expect(await openTasks(bookingId)).toHaveLength(1);
  });

  it.each(Object.entries(KINDS) as Array<[LedgerFindingKind, LedgerFinding['entityType']]>)('%s: one task, also after a second run', async (kind, entityType) => {
    const entityId = randomUUID();
    page([{ kind, entityType, entityId }], null);
    await svc.run();
    await svc.run();
    expect(await openTasks(entityId)).toHaveLength(1);
  });

  it('the cursor moves on and the findings after the first one are reported', async () => {
    const next = randomUUID();
    const booking = randomUUID();
    page([{ kind: 'missing_payment_posting', entityType: 'Payment', entityId: randomUUID() }, { kind: 'booking_split', entityType: 'Booking', entityId: booking }], next);
    await svc.run().catch((err: { code?: string }) => console.log(`run() threw ${err.code}`));
    expect({ cursorMoved: (await cursor()) === next, laterTasks: (await openTasks(booking)).length }).toEqual({ cursorMoved: true, laterTasks: 1 });
  });
});
