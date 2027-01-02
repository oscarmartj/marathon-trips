import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { NIL_UUID } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import type { AppConfig } from '../../../platform/config/config';
import { APP_CONFIG, PrismaService } from '../../../platform/database/prisma.service';
import { safeError } from '../../../platform/errors/safe-error';
import { JobsService } from '../../../platform/jobs/jobs.service';
import { QUEUES } from '../../../platform/jobs/queues';
import { allocate } from './allocation';
import { ProviderGateway } from './gateway';
import { LEDGER_ACCOUNTS } from './ledger';
import { heldSql } from './payable';
import { PAYMENT_SETTINGS } from './settings';
import { SettingsService } from '../../../platform/flags/flags.service';

export type LedgerFindingKind = 'missing_payment_posting' | 'missing_refund_posting' | 'missing_chargeback' | 'booking_total' | 'booking_split' | 'clearing' | 'empty_transaction'
  // Task 4.6 (plan review R1): fees are checked against the gateway's settlement lines, never against the ledger itself.
  | 'missing_fee_posting' | 'fee_without_line'
  // Task 6.2: a recorded supplier payment without its posting, or a voided one without its reversal.
  | 'missing_supplier_payment_posting';

export interface LedgerFinding {
  kind: LedgerFindingKind;
  entityType: 'Payment' | 'Refund' | 'Dispute' | 'Booking' | 'ProviderAccount' | 'LedgerTransaction' | 'SettlementLine' | 'SupplierPayment';
  entityId: string;
}

/**
 * How each kind is written in its task's reference. The audit only takes codes of up to 80 characters, so three kinds use
 * a shorter code (task 20.fix-1). Never change the others: open tasks are found by their exact reference.
 */
export const LEDGER_CHECK_REF: Record<LedgerFindingKind, string> = {
  missing_payment_posting: 'missing_payment',
  missing_refund_posting: 'missing_refund',
  missing_supplier_payment_posting: 'missing_supplier',
  missing_chargeback: 'missing_chargeback',
  missing_fee_posting: 'missing_fee_posting',
  fee_without_line: 'fee_without_line',
  booking_total: 'booking_total',
  booking_split: 'booking_split',
  clearing: 'clearing',
  empty_transaction: 'empty_transaction',
};

/** One open task per finding. */
export const ledgerCheckRef = (f: Pick<LedgerFinding, 'kind' | 'entityId'>): string => `payments:ledger_check:${LEDGER_CHECK_REF[f.kind]}:${f.entityId}`;
/** One open task per kind whose list was cut short. */
export const ledgerCappedRef = (kind: LedgerFindingKind): string => `payments:ledger_check:capped:${LEDGER_CHECK_REF[kind]}`;
/** One open task per exact list of findings that could not be reported: another list is another task. */
export const ledgerUnreportedRef = (list: ReadonlyArray<Pick<LedgerFinding, 'kind' | 'entityId'>>): string =>
  `payments:ledger_check:unreported:${createHash('sha256').update(list.map((f) => `${f.kind}:${f.entityId}`).sort().join('\n')).digest('hex').slice(0, 40)}`;

/** Tasks about the check itself, not about a record. */
const ABOUT_THE_CHECK = { entityType: 'LedgerCheck', entityId: NIL_UUID } as const;
/** Findings named in one summary: its description stays under the 5000 characters the task editor accepts. */
export const UNREPORTED_PER_TASK = 100;
/** After this many failures in a row the check asks whether tasks can be written at all. */
export const FAILURES_BEFORE_PROBE = 5;
/** Fees and supplier payments listed per run and kind, and transactions without entries: by id, without a cursor. */
export const MAX_PER_KIND = 500;
const MAX_EMPTY = 100;

interface Unreported {
  finding: LedgerFinding;
  code: string;
  error: unknown;
}

/** Bookings examined per run, in id order from where the last run stopped (a cursor that wraps round). */
export const MAX_BOOKINGS = 5000;
const LEDGER_CHECK_CURSOR = PAYMENT_SETTINGS.ledgerCheckCursor;

export interface LedgerCheckPage {
  findings: LedgerFinding[];
  /** The last booking examined when the page was full (the next run continues after it); null when it reached the end. */
  next: string | null;
  /** Kinds with more findings than one run lists: the rest is not in `findings`. */
  capped?: LedgerFindingKind[];
}

/**
 * The internal ledger check (plan 3.3, section 4), daily at 03:40 Brisbane time. It reads everything in one REPEATABLE
 * READ, read-only transaction (plan 3.3, 12.9), so a payment recorded meanwhile never looks like a difference, then opens
 * one task per difference. It never fixes anything. Against the gateway's own records: task 4.6.
 */
@Injectable()
export class PaymentLedgerCheckService implements OnApplicationBootstrap {
  private readonly logger = new Logger('PaymentsLedger');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.JOBS_WORKERS !== 'on') return;
    await this.jobs.work(QUEUES.paymentsLedger, async () => void (await this.run()));
    // 17:40 UTC is 03:40 in Brisbane (no daylight saving).
    await this.jobs.schedule(QUEUES.paymentsLedger, '40 17 * * *');
  }

  /**
   * Runs the check and opens a task per finding. Bookings are taken in id order from the stored cursor, MAX_BOOKINGS at a
   * time, so with many bookings every one is checked in turn. `bookingIds`, `limit` and `perKind` narrow it (tests).
   *
   * A finding whose task cannot be opened never hides the others (task 20.fix-1): it is logged, named in a summary task,
   * and looked for again. Only when that summary cannot be opened either does the run fail and check the same page again.
   */
  async run(opts: { bookingIds?: string[]; limit?: number; perKind?: number } = {}): Promise<LedgerFinding[]> {
    // A run narrowed to some bookings (tests) neither reads nor moves the cursor.
    const narrowed = !!opts.bookingIds;
    const after = narrowed ? '' : await this.settings.get<string>(LEDGER_CHECK_CURSOR.key, LEDGER_CHECK_CURSOR.fallback);
    const { findings, next, capped = [] } = await this.checkPage({ ...opts, after: after || null });
    const unreported = await this.report(findings);
    try {
      await this.reportUnreported(unreported);
      for (const kind of capped) await this.reportCapped(kind);
    } catch (err) {
      // The first cause says more than the summary's own failure.
      throw unreported[0]?.error ?? err;
    }
    // Only once every finding has its task or is named in a summary (task 4.1, from 3.3's review; task 20.fix-1).
    if (!narrowed) await this.settings.set(LEDGER_CHECK_CURSOR.key, next ?? '');
    if (findings.length > 0) this.logger.warn(`ledger check: ${findings.length} finding(s)`);
    return findings;
  }

  /** One task per finding, each in its own transaction. Returns those that could not be opened. */
  private async report(findings: readonly LedgerFinding[]): Promise<Unreported[]> {
    const unreported: Unreported[] = [];
    let inARow = 0;
    for (const f of findings) {
      try {
        await this.prisma.$transaction((tx) => this.tasks.createSystemIn(tx, {
          title: `Payment ledger check: ${f.kind.replace(/_/g, ' ')}`,
          description: `The daily ledger check found a difference (${f.kind}) for ${f.entityType} ${f.entityId}. Nothing was changed; check the payments and the ledger.`,
          entityType: f.entityType, entityId: f.entityId, sourceRef: ledgerCheckRef(f),
        }));
        inARow = 0;
      } catch (error) {
        const { code } = safeError(error);
        unreported.push({ finding: f, code, error });
        this.logger.error(`ledger check: no task for ${f.kind} ${f.entityType} ${f.entityId} (${code})`);
        inARow += 1;
        if (inARow % FAILURES_BEFORE_PROBE === 0 && !(await this.canWriteTasks())) throw unreported[0]!.error;
      }
    }
    return unreported;
  }

  /**
   * Whether a task can be written now: writes one and rolls it back. It tells a database that is down (each finding would
   * wait for its timeout, past the job's own limit) from findings that are refused one by one, which must not stop the run.
   */
  private async canWriteTasks(): Promise<boolean> {
    const undo = new Error('ledger_check_probe');
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.tasks.createSystemIn(tx, { title: 'Payment ledger check', ...ABOUT_THE_CHECK, sourceRef: 'payments:ledger_check:probe' });
        throw undo;
      });
    } catch (err) {
      return err === undo;
    }
    return true;
  }

  /** Summary tasks naming every finding without a task, by kind. Codes and ids only, never the error's text. */
  private async reportUnreported(unreported: readonly Unreported[]): Promise<void> {
    for (const kind of new Set(unreported.map((u) => u.finding.kind))) {
      const all = unreported.filter((u) => u.finding.kind === kind).sort((a, b) => (a.finding.entityId < b.finding.entityId ? -1 : 1));
      for (let i = 0; i < all.length; i += UNREPORTED_PER_TASK) {
        const part = all.slice(i, i + UNREPORTED_PER_TASK);
        const codes = [...new Set(part.map((u) => u.code.slice(0, 60)))].slice(0, 3).join(', ');
        await this.prisma.$transaction((tx) => this.tasks.createSystemIn(tx, {
          title: `Payment ledger check: could not report ${part.length} of ${kind.replace(/_/g, ' ')}`,
          description: `The daily ledger check found these differences (${kind}) but could not open a task for each one (${codes}). Nothing was changed; check the payments and the ledger. ${part[0]!.finding.entityType}: ${part.map((u) => u.finding.entityId).join(', ')}`,
          ...ABOUT_THE_CHECK, sourceRef: ledgerUnreportedRef(part.map((u) => u.finding)),
        }));
      }
    }
  }

  private async reportCapped(kind: LedgerFindingKind): Promise<void> {
    this.logger.error(`ledger check: more ${kind} findings than one run lists`);
    await this.prisma.$transaction((tx) => this.tasks.createSystemIn(tx, {
      title: `Payment ledger check: more ${kind.replace(/_/g, ' ')} differences than it can list`,
      description: `The daily ledger check found more differences of one kind (${kind}) than it lists in a run. Those listed have their tasks; the rest appear only once the first ones are resolved. Nothing was changed.`,
      ...ABOUT_THE_CHECK, sourceRef: ledgerCappedRef(kind),
    }));
  }

  /** The findings for the first page of bookings (tests narrow it to their own bookings). */
  async check(opts: { bookingIds?: string[] } = {}): Promise<LedgerFinding[]> {
    return (await this.checkPage(opts)).findings;
  }

  /** One page of the check, read in one consistent snapshot: bookings after `after`, at most `limit`. */
  checkPage(opts: { bookingIds?: string[]; after?: string | null; limit?: number; perKind?: number } = {}): Promise<LedgerCheckPage> {
    const mode = this.gateway.mode;
    const only = opts.bookingIds ?? null;
    const after = opts.after ?? null;
    const limit = opts.limit ?? MAX_BOOKINGS;
    const perKind = opts.perKind ?? MAX_PER_KIND;
    const perEmpty = Math.min(perKind, MAX_EMPTY);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const out: LedgerFinding[] = [];
      const capped: LedgerFindingKind[] = [];
      // These lists have no cursor: one more row than is listed says that some were left out.
      const list = (kind: LedgerFindingKind, entityType: LedgerFinding['entityType'], rows: Array<{ id: string }>, max: number) => {
        for (const r of rows.slice(0, max)) out.push({ kind, entityType, entityId: r.id });
        if (rows.length > max) capped.push(kind);
      };
      const missingPayments = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT p.id::text AS id FROM payments p
        WHERE p.status = 'succeeded' AND p.mode = ${mode}::"PaymentMode" AND (${only}::uuid[] IS NULL OR p."bookingId" = ANY(${only}::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'payment:' || p.id::text || ':succeeded')
        UNION ALL
        -- Task 22.2: money collected in another currency, and what went back of it.
        SELECT p.id::text FROM payment_mismatches m JOIN payments p ON p.id = m."paymentId"
        WHERE m.state IN ('held', 'returned', 'charged_back') AND m."reportedCurrency" <> m."expectedCurrency" AND p.mode = ${mode}::"PaymentMode" AND (${only}::uuid[] IS NULL OR p."bookingId" = ANY(${only}::uuid[]))
          AND (NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'payment:' || p.id::text || ':received_other_currency')
               OR EXISTS (SELECT 1 FROM payment_mismatch_movements v WHERE v."mismatchId" = m.id
                          AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'mismatch_movement:' || v.id::text)))
        ORDER BY 1`;
      for (const r of missingPayments) out.push({ kind: 'missing_payment_posting', entityType: 'Payment', entityId: r.id });
      const missingRefunds = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT r.id::text AS id FROM refunds r
        WHERE r.status IN ('succeeded', 'reversed') AND r.mode = ${mode}::"PaymentMode" AND (${only}::uuid[] IS NULL OR r."bookingId" = ANY(${only}::uuid[]))
          AND (NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'refund:' || r.id::text || ':succeeded')
               OR (r.status = 'reversed' AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'refund:' || r.id::text || ':reversed')))
        ORDER BY r.id`;
      for (const r of missingRefunds) out.push({ kind: 'missing_refund_posting', entityType: 'Refund', entityId: r.id });
      // Task 4.5: every chargeback recorded on a dispute has its posting.
      const missingChargebacks = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT d.id::text AS id FROM disputes d
        WHERE d.mode = ${mode}::"PaymentMode" AND (${only}::uuid[] IS NULL OR d."bookingId" = ANY(${only}::uuid[])) AND public.mt_disputes_count_for_booking(d."paymentId")
          AND ((d."fundsWithdrawnAt" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'chargeback:' || d.id::text || ':withdrawn'))
               OR (d."fundsReinstatedAt" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'chargeback:' || d.id::text || ':reinstated')))
        UNION ALL
        -- Task 25.1: in another currency its postings are those of the movements (checked above), one each way.
        SELECT d.id::text FROM disputes d
        WHERE d.mode = ${mode}::"PaymentMode" AND (${only}::uuid[] IS NULL OR d."bookingId" = ANY(${only}::uuid[])) AND NOT public.mt_disputes_count_for_booking(d."paymentId")
          AND ((d."fundsWithdrawnAt" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payment_mismatch_movements v JOIN payment_mismatches m ON m.id = v."mismatchId" WHERE m."paymentId" = d."paymentId" AND v.kind = 'chargeback' AND v."providerRef" = d."providerDisputeRef"))
               OR (d."fundsReinstatedAt" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payment_mismatch_movements v JOIN payment_mismatches m ON m.id = v."mismatchId" WHERE m."paymentId" = d."paymentId" AND v.kind = 'chargeback_reversed' AND v."providerRef" = d."providerDisputeRef")))
        ORDER BY 1`;
      for (const r of missingChargebacks) out.push({ kind: 'missing_chargeback', entityType: 'Dispute', entityId: r.id });

      const bookings = await tx.$queryRaw<Array<{ id: string; currency: string; net: bigint; reserved: bigint; held: bigint; funds: bigint; over: bigint; receivable: bigint }>>`
        WITH money AS (
          SELECT b.id, b.currency,
            COALESCE((SELECT SUM(p."amountMinor") FROM payments p WHERE p."bookingId" = b.id AND p.mode = ${mode}::"PaymentMode" AND p.status = 'succeeded'), 0)::bigint
            - COALESCE((SELECT SUM(r."amountMinor") FROM refunds r WHERE r."bookingId" = b.id AND r.mode = ${mode}::"PaymentMode" AND r.status = 'succeeded'), 0)::bigint
            - COALESCE((SELECT SUM(d."amountMinor") FROM disputes d WHERE d."bookingId" = b.id AND public.mt_disputes_count_for_booking(d."paymentId") AND d.mode = ${mode}::"PaymentMode" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL), 0)::bigint AS net,
            COALESCE((SELECT SUM(r."amountMinor") FROM refunds r WHERE r."bookingId" = b.id AND r.mode = ${mode}::"PaymentMode" AND ((r.origin = 'app' AND r.status IN ('requested', 'pending')) OR (r.origin = 'app' AND r.status = 'failed' AND r."failureCode" = 'late_pending_at_gateway'))), 0)::bigint AS reserved,
            ${heldSql(Prisma.sql`b.id`, mode)} AS held
          FROM bookings b
          WHERE (EXISTS (SELECT 1 FROM payments p WHERE p."bookingId" = b.id AND p.mode = ${mode}::"PaymentMode" AND p.status = 'succeeded')
                 OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e."bookingId" = b.id AND e.mode = ${mode}::"PaymentMode"))
            AND (${only}::uuid[] IS NULL OR b.id = ANY(${only}::uuid[]))
            AND (${after}::uuid IS NULL OR b.id > ${after}::uuid)
          ORDER BY b.id LIMIT ${limit}
        )
        SELECT m.id::text AS id, m.currency, m.net, m.reserved, m.held,
          COALESCE(-(SELECT SUM(e."amountMinor") FROM ledger_entries e WHERE e."bookingId" = m.id AND e.mode = ${mode}::"PaymentMode" AND e.currency = m.currency AND e."accountCode" = ${LEDGER_ACCOUNTS.funds}), 0)::bigint AS funds,
          COALESCE(-(SELECT SUM(e."amountMinor") FROM ledger_entries e WHERE e."bookingId" = m.id AND e.mode = ${mode}::"PaymentMode" AND e.currency = m.currency AND e."accountCode" = ${LEDGER_ACCOUNTS.overpayments}), 0)::bigint AS over,
          COALESCE((SELECT SUM(e."amountMinor") FROM ledger_entries e WHERE e."bookingId" = m.id AND e.mode = ${mode}::"PaymentMode" AND e.currency = m.currency AND e."accountCode" = ${LEDGER_ACCOUNTS.receivable}), 0)::bigint AS receivable
        FROM money m ORDER BY m.id`;
      for (const b of bookings) {
        // The customer money the ledger holds for the booking is what was collected less refunded (plan 0.1, P8).
        if (b.funds + b.over - b.receivable !== b.net) {
          out.push({ kind: 'booking_total', entityType: 'Booking', entityId: b.id });
          continue;
        }
        const items = await tx.paymentScheduleItem.findMany({ where: { bookingId: b.id, state: 'active' }, select: { sequence: true, amountMinor: true } });
        // Task 4.5: the plan is filled with what is allocatable (refunds in flight keep their money in overpayments), and
        // money out beyond money in is the receivable.
        // Task 22.2: money of another amount waits for staff in overpayments too.
        const aside = b.reserved + b.held;
        const split = allocate(items, b.net - aside);
        if (split.items.reduce((s, i) => s + i.paidMinor, 0n) !== b.funds || split.overpaidMinor + aside !== b.over || -split.receivableMinor !== b.receivable) out.push({ kind: 'booking_split', entityType: 'Booking', entityId: b.id });
      }

      if (!only) {
        // Task 4.6 (plan review R1): per account and currency, the clearing account holds what was collected less refunded,
        // less chargebacks, less the fees the gateway's own settlement lines report (matched lines only). Money collected in
        // another currency is what its movements leave of it, below 0 when the bank took what had gone back (task 25.1).
        const clearing = await tx.$queryRaw<Array<{ id: string }>>`
          WITH cur AS (
            SELECT p."providerAccountId" AS acc, p.currency FROM payments p WHERE p.mode = ${mode}::"PaymentMode" AND p.status = 'succeeded'
            UNION SELECT r."providerAccountId", r.currency FROM refunds r WHERE r.mode = ${mode}::"PaymentMode" AND r.status = 'succeeded'
            UNION SELECT d."providerAccountId", d.currency FROM disputes d WHERE d.mode = ${mode}::"PaymentMode" AND d."fundsWithdrawnAt" IS NOT NULL
            UNION SELECT split_part(e."accountCode", ':', 2)::uuid, e.currency FROM ledger_entries e WHERE e.mode = ${mode}::"PaymentMode" AND e."accountCode" LIKE 'provider_clearing:%'
          )
          SELECT DISTINCT c.acc::text AS id FROM cur c
          WHERE COALESCE((SELECT SUM(e."amountMinor") FROM ledger_entries e WHERE e."accountCode" = 'provider_clearing:' || c.acc::text AND e.mode = ${mode}::"PaymentMode" AND e.currency = c.currency), 0)
            <> COALESCE((SELECT SUM(p."amountMinor") FROM payments p WHERE p."providerAccountId" = c.acc AND p.currency = c.currency AND p.mode = ${mode}::"PaymentMode" AND p.status = 'succeeded'), 0)
             + COALESCE((SELECT SUM(m."reportedMinor" - COALESCE((SELECT SUM(CASE WHEN v.kind IN ('refund', 'chargeback') THEN v."amountMinor" ELSE -v."amountMinor" END) FROM payment_mismatch_movements v WHERE v."mismatchId" = m.id), 0))
                         FROM payment_mismatches m JOIN payments p ON p.id = m."paymentId"
                         WHERE p."providerAccountId" = c.acc AND p.mode = ${mode}::"PaymentMode" AND m.state IN ('held', 'returned', 'charged_back') AND m."reportedCurrency" = c.currency AND m."reportedCurrency" <> m."expectedCurrency"), 0)
             - COALESCE((SELECT SUM(r."amountMinor") FROM refunds r WHERE r."providerAccountId" = c.acc AND r.currency = c.currency AND r.mode = ${mode}::"PaymentMode" AND r.status = 'succeeded'), 0)
             - COALESCE((SELECT SUM(d."amountMinor") FROM disputes d WHERE d."providerAccountId" = c.acc AND d.currency = c.currency AND public.mt_disputes_count_for_booking(d."paymentId") AND d.mode = ${mode}::"PaymentMode" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL), 0)
             - COALESCE((SELECT SUM(l."feeMinor") FROM settlement_lines l JOIN settlements s ON s.id = l."settlementId" JOIN settlement_line_matches m ON m."lineId" = l.id
                         WHERE s."providerAccountId" = c.acc AND l.currency = c.currency AND l.mode = ${mode}::"PaymentMode"), 0)
          ORDER BY 1`;
        for (const r of clearing) out.push({ kind: 'clearing', entityType: 'ProviderAccount', entityId: r.id });
        const missingFees = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT l.id::text AS id FROM settlement_lines l JOIN settlement_line_matches m ON m."lineId" = l.id
          WHERE l.mode = ${mode}::"PaymentMode" AND l."feeMinor" <> 0
            AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'fee:' || l.id::text)
          ORDER BY l.id LIMIT ${perKind + 1}`;
        list('missing_fee_posting', 'SettlementLine', missingFees, perKind);
        // A fee posting must match its line: same amount, same gateway account, a matched line.
        const strayFees = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT t.id::text AS id FROM ledger_transactions t
          WHERE t.mode = ${mode}::"PaymentMode" AND t.kind = 'fee' AND NOT EXISTS (
            SELECT 1 FROM settlement_lines l JOIN settlements s ON s.id = l."settlementId" JOIN settlement_line_matches m ON m."lineId" = l.id
            WHERE t."idempotencyKey" = 'fee:' || l.id::text AND m."bookingId" = t."bookingId"
              AND (SELECT e."amountMinor" FROM ledger_entries e WHERE e."transactionId" = t.id AND e."accountCode" = 'payment_fees') = l."feeMinor"
              AND (SELECT e."amountMinor" FROM ledger_entries e WHERE e."transactionId" = t.id AND e."accountCode" = 'provider_clearing:' || s."providerAccountId"::text) = -l."feeMinor")
          ORDER BY t.id LIMIT ${perKind + 1}`;
        list('fee_without_line', 'LedgerTransaction', strayFees, perKind);
        // Task 6.2: booking-less supplier postings are never part of a booking's balances above; they are checked here.
        const missingSupplier = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT sp.id::text AS id FROM supplier_payments sp
          WHERE sp.mode = ${mode}::"PaymentMode"
            AND (NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'supplier_payment:' || sp.id::text AND t."supplierPaymentId" = sp.id)
                 OR (sp.status = 'voided' AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t."idempotencyKey" = 'supplier_payment:' || sp.id::text || ':voided' AND t."supplierPaymentId" = sp.id)))
          ORDER BY sp.id LIMIT ${perKind + 1}`;
        list('missing_supplier_payment_posting', 'SupplierPayment', missingSupplier, perKind);
        const empty = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT t.id::text AS id FROM ledger_transactions t WHERE NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e."transactionId" = t.id) ORDER BY t.id LIMIT ${perEmpty + 1}`;
        list('empty_transaction', 'LedgerTransaction', empty, perEmpty);
      }
      return { findings: out, next: bookings.length === limit ? bookings[bookings.length - 1]!.id : null, capped };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000, maxWait: 10_000 });
  }
}
