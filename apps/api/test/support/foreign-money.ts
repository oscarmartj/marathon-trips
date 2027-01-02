// Task 25.1: money a gateway collected in another currency, in states that only older versions of the code left behind.
import { randomUUID } from 'node:crypto';
import { connect } from './ledger';

/**
 * A chargeback as task 22.2 recorded it, before its dispute was kept too: the movement, its posting against what was on
 * hold and, when nothing is left, the row's new state and its task closed. The rows are the ones that code wrote. Today's guard asks for the
 * dispute, so it is switched off inside this one transaction, which nobody else sees.
 */
export async function oldChargeback(paymentId: string, disputeRef: string, amountMinor: bigint): Promise<void> {
  const db = await connect('owner');
  const movement = randomUUID();
  const posting = randomUUID();
  const amount = amountMinor.toString();
  try {
    await db.query('BEGIN');
    await db.query('ALTER TABLE payment_mismatch_movements DISABLE TRIGGER payment_mismatch_movements_insert');
    const { rows: [m] } = await db.query(
      `SELECT m.id, m."bookingId", m."reportedCurrency" AS currency, p."providerAccountId" AS account, p.mode::text AS mode FROM payment_mismatches m JOIN payments p ON p.id = m."paymentId" WHERE p.id = $1::uuid FOR UPDATE`, [paymentId]);
    await db.query(`INSERT INTO payment_mismatch_movements (id, "mismatchId", kind, "providerRef", "amountMinor", currency) VALUES ($1::uuid, $2::uuid, 'chargeback', $3, $4, $5)`, [movement, m.id, disputeRef, amount, m.currency]);
    await db.query(
      `INSERT INTO ledger_transactions (id, kind, mode, "bookingId", "paymentId", "idempotencyKey", description, "contentSha256")
       VALUES ($1::uuid, 'adjustment', $2::"PaymentMode", $3::uuid, $4::uuid, $5, 'other_currency_chargeback', repeat('a', 64))`, [posting, m.mode, m.bookingId, paymentId, `mismatch_movement:${movement}`]);
    for (const [account, value] of [[`provider_clearing:${m.account}`, `-${amount}`], ['customer_overpayments', amount]]) {
      await db.query(`INSERT INTO ledger_entries (id, "transactionId", mode, "accountCode", currency, "amountMinor", "bookingId") VALUES (gen_random_uuid(), $1::uuid, $2::"PaymentMode", $3, $4, $5, $6::uuid)`, [posting, m.mode, account, m.currency, value, m.bookingId]);
    }
    await db.query(`UPDATE payment_mismatches SET state = 'charged_back', "resolvedAt" = now(), version = version + 1 WHERE id = $1::uuid AND public.mt_mismatch_left(id) = 0`, [m.id]);
    await db.query(`UPDATE tasks SET status = 'done', version = version + 1 WHERE "sourceRef" = $1 AND status = 'open' AND public.mt_mismatch_left($2::uuid) = 0`, [`payments:mismatch:${paymentId}`, m.id]);
    await db.query('ALTER TABLE payment_mismatch_movements ENABLE TRIGGER payment_mismatch_movements_insert');
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
}
