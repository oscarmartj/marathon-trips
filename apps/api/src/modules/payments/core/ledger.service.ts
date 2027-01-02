import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { AppError } from '../../../platform/errors/safe-error';
import { allocate } from './allocation';
import { CUSTOMER_ACCOUNTS, LEDGER_ACCOUNTS, LedgerLine, accountKind, assertBalanced, contentSha256, customerSide, otherCurrencySide, settlementFeeKey, supplierPaymentKey, supplierPaymentLines, supplierPaymentVoidedKey } from './ledger';
import { netCollectedSource } from './payable';

type Tx = Prisma.TransactionClient;
type Mode = 'test' | 'live';
type Kind = 'payment' | 'refund' | 'chargeback' | 'adjustment' | 'reversal' | 'fee';

/** A key already posted with other content: never a second or different posting (plan 3.3, section 1.3). */
export class LedgerKeyConflictError extends AppError {
  constructor() {
    super('ledger_key_conflict', 'A ledger posting with this key already exists with other content');
  }
}

/** Task 22.2: the posting of one movement of money collected in another currency. */
export const mismatchMovementKey = (movementId: string): string => `mismatch_movement:${movementId}`;

/** Task 6.2: what the ledger needs of a supplier payment. */
export interface SupplierPaymentRef {
  id: string;
  mode: Mode;
  amountMinor: bigint;
  currency: string;
  baseAmountMinor: bigint | null;
  baseCurrency: string | null;
}

interface BookingRef {
  id: string;
  currency: string;
}

interface Posting {
  key: string;
  kind: Kind;
  mode: Mode;
  description: string;
  paymentId?: string;
  refundId?: string;
  disputeId?: string;
  /** For a reversal: the key of the posting it reverses. */
  reversesKey?: string;
  /** The cash side: an account and what moves in (+) or out (−). None for a reallocation. */
  cash?: { accountCode: string; amountMinor: bigint };
}

/**
 * The only code that writes the ledger (plan 3.3, section 1.2; checked by a test). Every caller holds the booking's lock
 * (lock order Booking → Payment → Refund), so two postings of one booking never interleave and the balances it reads are
 * current. The customer side is the allocation after the fact minus what the ledger holds (plan 3.3, 12.7).
 */
@Injectable()
export class LedgerService {
  /** Money in for a payment that just succeeded (any origin): `payment:<id>:succeeded`. */
  postPaymentSucceeded(tx: Tx, booking: BookingRef, p: { id: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `payment:${p.id}:succeeded`, kind: 'payment', mode: p.mode, description: 'payment_succeeded', paymentId: p.id,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(p.providerAccountId), amountMinor: p.amountMinor },
    });
  }

  /** Money out for a refund that just succeeded: `refund:<id>:succeeded`. */
  postRefundSucceeded(tx: Tx, booking: BookingRef, r: { id: string; paymentId: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `refund:${r.id}:succeeded`, kind: 'refund', mode: r.mode, description: 'refund_succeeded', refundId: r.id,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(r.providerAccountId), amountMinor: -r.amountMinor },
    });
  }

  /** A refund the gateway reversed after its success: the money is back. `refund:<id>:reversed`, a reversal of its posting. */
  postRefundReversed(tx: Tx, booking: BookingRef, r: { id: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `refund:${r.id}:reversed`, kind: 'reversal', mode: r.mode, description: 'refund_reversed', refundId: r.id, reversesKey: `refund:${r.id}:succeeded`,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(r.providerAccountId), amountMinor: r.amountMinor },
    });
  }

  /**
   * An inbound transfer confirmed by mistake and voided (task 3.4): `inbound:<id>:voided`, a reversal of its payment
   * posting, cash line mirrored exactly, customer side recomputed (plan 3.3, 12.8). Called by 3.4's onVoided hook.
   */
  postInboundVoided(tx: Tx, booking: BookingRef, p: { id: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `inbound:${p.id}:voided`, kind: 'reversal', mode: p.mode, description: 'inbound_voided', paymentId: p.id, reversesKey: `payment:${p.id}:succeeded`,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(p.providerAccountId), amountMinor: -p.amountMinor },
    });
  }

  /**
   * The gateway took a disputed amount from us (task 4.5): `chargeback:<disputeId>:withdrawn`. The customer side is
   * recomputed, so it comes off the overpayment, then the last items, then becomes a receivable.
   */
  postChargebackWithdrawn(tx: Tx, booking: BookingRef, d: { id: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `chargeback:${d.id}:withdrawn`, kind: 'chargeback', mode: d.mode, description: 'chargeback_withdrawn', disputeId: d.id,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(d.providerAccountId), amountMinor: -d.amountMinor },
    });
  }

  /** The gateway gave a disputed amount back: `chargeback:<disputeId>:reinstated`, a reversal of the withdrawal. */
  postChargebackReinstated(tx: Tx, booking: BookingRef, d: { id: string; providerAccountId: string; amountMinor: bigint; mode: Mode }): Promise<string | null> {
    return this.post(tx, booking, {
      key: `chargeback:${d.id}:reinstated`, kind: 'reversal', mode: d.mode, description: 'chargeback_reinstated', disputeId: d.id, reversesKey: `chargeback:${d.id}:withdrawn`,
      cash: { accountCode: LEDGER_ACCOUNTS.clearing(d.providerAccountId), amountMinor: d.amountMinor },
    });
  }

  /**
   * Task 22.2: money a gateway collected for this payment in another currency than the booking's, held to be given back:
   * `payment:<id>:received_other_currency`. Two lines in that currency; the booking's own balances never move.
   */
  postReceivedOtherCurrency(tx: Tx, booking: BookingRef, p: { id: string; providerAccountId: string; mode: Mode }, money: { amountMinor: bigint; currency: string }): Promise<string | null> {
    return this.insert(tx, { id: booking.id, currency: money.currency }, { key: `payment:${p.id}:received_other_currency`, kind: 'payment', mode: p.mode, description: 'payment_received_other_currency', paymentId: p.id }, [
      { accountCode: LEDGER_ACCOUNTS.clearing(p.providerAccountId), amountMinor: money.amountMinor },
      { accountCode: LEDGER_ACCOUNTS.overpayments, amountMinor: -money.amountMinor },
    ], null);
  }

  /**
   * Task 22.2: part of that money left (a refund at the gateway, a chargeback) or came back, `mismatch_movement:<id>`: one
   * posting per movement, in its own currency. What comes back is a reversal of the posting it undoes. Task 25.1: what the
   * bank took, or gave back, names its dispute too, and `beforeMinor` (what was left, below 0 when more had gone than came
   * in) says whether it is the customer's money or ours.
   */
  async postOtherCurrencyMovement(tx: Tx, booking: BookingRef, p: { id: string; providerAccountId: string; mode: Mode }, m: { id: string; kind: 'refund' | 'refund_reversed' | 'chargeback' | 'chargeback_reversed'; amountMinor: bigint; currency: string; beforeMinor: bigint; disputeId?: string; undoes?: string }): Promise<string | null> {
    const back = m.kind === 'refund_reversed' || m.kind === 'chargeback_reversed';
    let reversesId: string | null = null;
    if (back) {
      const [original] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM ledger_transactions WHERE "idempotencyKey" = ${mismatchMovementKey(m.undoes ?? '')}`;
      if (!original) throw new AppError('ledger_reversal_without_original', 'There is no posting to reverse');
      reversesId = original.id;
    }
    const amount = back ? m.amountMinor : -m.amountMinor;
    const lines: LedgerLine[] = [{ accountCode: LEDGER_ACCOUNTS.clearing(p.providerAccountId), amountMinor: amount }, ...otherCurrencySide(m.beforeMinor, m.beforeMinor + amount)];
    assertBalanced(lines);
    return this.insert(tx, { id: booking.id, currency: m.currency }, { key: mismatchMovementKey(m.id), kind: back ? 'reversal' : m.kind === 'chargeback' ? 'chargeback' : 'adjustment', mode: p.mode, description: `other_currency_${m.kind}`, paymentId: p.id, disputeId: m.disputeId }, lines, reversesId);
  }

  /** The plan changed (approval, expiry, cancellation, amendment): funds and overpayments follow it. Nothing if no change. */
  reallocate(tx: Tx, booking: BookingRef, mode: Mode, key: string): Promise<string | null> {
    return this.post(tx, booking, { key, kind: 'adjustment', mode, description: 'reallocation' });
  }

  /**
   * Task 4.6: a gateway's fee on one settlement line, `fee:<lineId>` (plan 0.1, P5). An expense against the clearing
   * account of the gateway account; customer accounts never move. A negative fee (given back) mirrors it. The caller
   * holds the booking's lock and has checked that the line matched an object of this booking, in its currency.
   */
  async postSettlementFee(tx: Tx, booking: BookingRef, f: { lineId: string; providerAccountId: string; feeMinor: bigint; mode: Mode; paymentId?: string; refundId?: string; disputeId?: string }): Promise<string | null> {
    if (f.feeMinor === 0n) return null;
    const lines: LedgerLine[] = [
      { accountCode: LEDGER_ACCOUNTS.fees, amountMinor: f.feeMinor },
      { accountCode: LEDGER_ACCOUNTS.clearing(f.providerAccountId), amountMinor: -f.feeMinor },
    ];
    assertBalanced(lines);
    return this.insert(tx, booking, { key: settlementFeeKey(f.lineId), kind: 'fee', mode: f.mode, description: 'settlement_fee', paymentId: f.paymentId, refundId: f.refundId, disputeId: f.disputeId }, lines, null);
  }

  /**
   * Task 6.2: a supplier payment recorded by staff, `supplier_payment:<id>` (plan 0.1, P5). No booking: the customer
   * accounts never move. The caller holds the payment's cost items locked and inserted the payment in this transaction.
   */
  postSupplierPayment(tx: Tx, sp: SupplierPaymentRef): Promise<string> {
    const lines = supplierPaymentLines(sp);
    assertBalanced(lines);
    return this.insertSupplier(tx, { key: supplierPaymentKey(sp.id), kind: 'supplier_payment', sp, lines, reversesId: null });
  }

  /** Task 6.2: the void of a supplier payment, `supplier_payment:<id>:voided`: every line of the original, mirrored. */
  async postSupplierPaymentVoided(tx: Tx, sp: SupplierPaymentRef): Promise<string> {
    const original = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM ledger_transactions WHERE "idempotencyKey" = ${supplierPaymentKey(sp.id)} AND "supplierPaymentId" = ${sp.id}::uuid`;
    if (!original[0]) throw new AppError('ledger_reversal_without_original', 'There is no posting to reverse');
    const entries = await tx.$queryRaw<Array<{ accountCode: string; currency: string; amountMinor: bigint }>>`
      SELECT "accountCode", currency, "amountMinor" FROM ledger_entries WHERE "transactionId" = ${original[0].id}::uuid ORDER BY "accountCode", currency`;
    const lines: LedgerLine[] = entries.map((e) => ({ accountCode: e.accountCode, currency: e.currency, amountMinor: -e.amountMinor }));
    assertBalanced(lines);
    return this.insertSupplier(tx, { key: supplierPaymentVoidedKey(sp.id), kind: 'reversal', sp, lines, reversesId: original[0].id });
  }

  /** What the ledger holds for a booking in its customer accounts (liabilities as positive). */
  async customerBalances(tx: Tx, bookingId: string, currency: string, mode: Mode): Promise<{ fundsMinor: bigint; overpaymentsMinor: bigint; receivableMinor: bigint }> {
    const rows = await tx.$queryRaw<Array<{ code: string; total: bigint }>>`
      SELECT "accountCode" AS code, COALESCE(SUM("amountMinor"), 0)::bigint AS total FROM ledger_entries
      WHERE "bookingId" = ${bookingId}::uuid AND currency = ${currency} AND mode = ${mode}::"PaymentMode" AND "accountCode" = ANY(${[...CUSTOMER_ACCOUNTS]}::text[])
      GROUP BY "accountCode"`;
    const of = (code: string) => rows.find((r) => r.code === code)?.total ?? 0n;
    return { fundsMinor: -of(LEDGER_ACCOUNTS.funds), overpaymentsMinor: -of(LEDGER_ACCOUNTS.overpayments), receivableMinor: of(LEDGER_ACCOUNTS.receivable) };
  }

  private async post(tx: Tx, booking: BookingRef, p: Posting): Promise<string | null> {
    const items = await tx.paymentScheduleItem.findMany({ where: { bookingId: booking.id, state: 'active' }, select: { sequence: true, amountMinor: true } });
    const target = allocate(items, await netCollectedSource.collected(tx, booking.id, p.mode));
    const balances = await this.customerBalances(tx, booking.id, booking.currency, p.mode);
    const cashIn = p.cash?.amountMinor ?? 0n;
    const lines: LedgerLine[] = [
      ...(p.cash && cashIn !== 0n ? [{ accountCode: p.cash.accountCode, amountMinor: cashIn }] : []),
      ...customerSide({ fundsMinor: target.items.reduce((s, i) => s + i.paidMinor, 0n), overpaymentsMinor: target.overpaidMinor, receivableMinor: -target.receivableMinor }, balances, cashIn),
    ];
    // A reallocation with nothing to move posts nothing.
    if (!p.cash && lines.length === 0) return null;
    assertBalanced(lines);

    let reversesId: string | null = null;
    if (p.reversesKey) {
      const original = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM ledger_transactions WHERE "idempotencyKey" = ${p.reversesKey}`;
      if (!original[0]) throw new AppError('ledger_reversal_without_original', 'There is no posting to reverse');
      reversesId = original[0].id;
    }
    return this.insert(tx, booking, p, lines, reversesId);
  }

  /** Task 6.2: a booking-less posting of a supplier payment, each line (and its account) in its own currency. */
  private async insertSupplier(tx: Tx, p: { key: string; kind: 'supplier_payment' | 'reversal'; sp: SupplierPaymentRef; lines: LedgerLine[]; reversesId: string | null }): Promise<string> {
    const description = p.kind === 'reversal' ? 'supplier_payment_voided' : 'supplier_payment_recorded';
    const sha = contentSha256({
      kind: p.kind, mode: p.sp.mode, currency: p.sp.currency, bookingId: null, paymentId: null, refundId: null, supplierPaymentId: p.sp.id,
      reversesTransactionId: p.reversesId, description, lines: p.lines,
    });
    // Plan review, point 12: the account of each line exists in that line's currency.
    for (const l of p.lines) {
      await tx.$executeRaw`
        INSERT INTO ledger_accounts (id, code, kind, currency, mode) VALUES (gen_random_uuid(), ${l.accountCode}, ${accountKind(l.accountCode)}::"LedgerAccountKind", ${l.currency!}, ${p.sp.mode}::"PaymentMode")
        ON CONFLICT (code, currency, mode) DO NOTHING`;
    }
    const inserted = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO ledger_transactions (id, kind, mode, "bookingId", "supplierPaymentId", "reversesTransactionId", "idempotencyKey", description, "contentSha256")
      VALUES (gen_random_uuid(), ${p.kind}::"LedgerTransactionKind", ${p.sp.mode}::"PaymentMode", NULL, ${p.sp.id}::uuid, ${p.reversesId}::uuid, ${p.key}, ${description}, ${sha})
      ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id::text AS id`;
    if (!inserted[0]) {
      const existing = await tx.$queryRaw<Array<{ id: string; contentSha256: string }>>`SELECT id::text AS id, "contentSha256" FROM ledger_transactions WHERE "idempotencyKey" = ${p.key}`;
      if (existing[0]?.contentSha256 === sha) return existing[0].id;
      throw new LedgerKeyConflictError();
    }
    const txId = inserted[0].id;
    for (const l of p.lines) {
      await tx.$executeRaw`
        INSERT INTO ledger_entries (id, "transactionId", mode, "accountCode", currency, "amountMinor", "bookingId")
        VALUES (gen_random_uuid(), ${txId}::uuid, ${p.sp.mode}::"PaymentMode", ${l.accountCode}, ${l.currency!}, ${l.amountMinor}, NULL)`;
    }
    return txId;
  }

  /** Writes one posting under its key: the same content again returns its id; other content is a conflict. */
  private async insert(tx: Tx, booking: BookingRef, p: Omit<Posting, 'cash' | 'reversesKey'>, lines: LedgerLine[], reversesId: string | null): Promise<string | null> {
    const sha = contentSha256({
      kind: p.kind, mode: p.mode, currency: booking.currency, bookingId: booking.id, paymentId: p.paymentId ?? null, refundId: p.refundId ?? null,
      disputeId: p.disputeId ?? null, reversesTransactionId: reversesId, description: p.description, lines,
    });
    for (const l of lines) {
      await tx.$executeRaw`
        INSERT INTO ledger_accounts (id, code, kind, currency, mode) VALUES (gen_random_uuid(), ${l.accountCode}, ${accountKind(l.accountCode)}::"LedgerAccountKind", ${booking.currency}, ${p.mode}::"PaymentMode")
        ON CONFLICT (code, currency, mode) DO NOTHING`;
    }
    const inserted = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO ledger_transactions (id, kind, mode, "bookingId", "paymentId", "refundId", "disputeId", "reversesTransactionId", "idempotencyKey", description, "contentSha256")
      VALUES (gen_random_uuid(), ${p.kind}::"LedgerTransactionKind", ${p.mode}::"PaymentMode", ${booking.id}::uuid, ${p.paymentId ?? null}::uuid, ${p.refundId ?? null}::uuid,
              ${p.disputeId ?? null}::uuid, ${reversesId}::uuid, ${p.key}, ${p.description}, ${sha})
      ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id::text AS id`;
    if (!inserted[0]) {
      const existing = await tx.$queryRaw<Array<{ id: string; contentSha256: string }>>`SELECT id::text AS id, "contentSha256" FROM ledger_transactions WHERE "idempotencyKey" = ${p.key}`;
      if (existing[0]?.contentSha256 === sha) return existing[0].id;
      throw new LedgerKeyConflictError();
    }
    const txId = inserted[0].id;
    for (const l of lines) {
      await tx.$executeRaw`
        INSERT INTO ledger_entries (id, "transactionId", mode, "accountCode", currency, "amountMinor", "bookingId")
        VALUES (gen_random_uuid(), ${txId}::uuid, ${p.mode}::"PaymentMode", ${l.accountCode}, ${booking.currency}, ${l.amountMinor}, ${booking.id}::uuid)`;
    }
    return txId;
  }
}
