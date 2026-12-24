import { Inject, Injectable } from '@nestjs/common';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import type { PaymentMethod, PaymentRefreshView } from '@mt/shared';
import { notFound } from '../../../platform/http/api-error';
import { readBookingForPayments } from '../../bookings';
import { LIVE_STATUSES, PaymentStateMachine, lockPayment } from './attempt-state';
import type { AttemptEvent } from './attempt-state';
import { PAYMENT_TX_OPTIONS, PaymentAttemptsService } from './attempts.service';
import type { ReplaceOutcome } from './attempts.service';
import { ProviderGateway } from './gateway';
import { LOST_CREATE, lostCreateClosesAt } from './lost-create';
import type { ProviderPayment } from './provider';

/** A failure of a call to the gateway (whatever it threw), carried up to run() with the original error. */
class GatewayCallFailure extends Error {
  constructor(readonly original: unknown) {
    super('gateway call failed');
  }
}

interface LiveAttempt { id: string; adapterKey: string; providerAccountId: string; providerPaymentRef: string | null; idempotencyKey: string; pendingExpiresAt: Date; createdAt: Date }

export type SyncAction = 'sync' | 'cancel' | 'expire' | 'cancel_orphan' | 'replace';
export type SyncOutcome = 'not_live' | 'not_due' | 'applied' | 'unresolved' | 'still_pending';

/** What the 24-hour task asks for, by what is left to do (plan 20.fix-2, section 4.4). */
export function unresolvedAdvice(p: { adapterKey: string; status: string; providerPaymentRef: string | null }): string {
  const start = 'The payment gateway has not confirmed how this payment attempt ended, so the customer cannot start another one online. ';
  const transfer = ' Meanwhile the customer can pay by bank transfer: record it on the booking when it arrives.';
  if (p.status === 'pending') return `${start}The payment is on its way: check at the gateway whether it was collected. It is recorded here on its own once the gateway says so. Do not ask the customer to pay again before that.`;
  if (p.providerPaymentRef !== null) {
    return `${start}Check at the gateway whether it was paid. If the gateway is not answering, wait. If the credentials of this gateway account were changed, put back ones of the same gateway account: the attempt then ends on its own.${transfer}`;
  }
  if (LOST_CREATE[p.adapterKey]?.closes) {
    return `${start}The customer never received a page to pay it on. If the gateway is not answering, wait: the attempt ends on its own once it does. If the credentials of this gateway account were changed, put back ones of the same gateway account.${transfer}`;
  }
  return `${start}The customer never received a page to pay it on, but this gateway cannot confirm that it holds no payment, so the attempt does not end on its own.${transfer}`;
}

/** An attempt still unresolved this long after its expiry gets a task for Oscar (plan 3.1, section 14, point 3). */
export const UNRESOLVED_AFTER_MS = 24 * 3_600_000;

/**
 * Brings one live attempt in line with the gateway (plan 3.1, sections 5.2, 5.3 and 14.3): `sync` applies what the
 * gateway says; `cancel` (booking cancelled) and `expire` (pendingExpiresAt passed) ask the gateway first and only end
 * the attempt when the gateway confirms it can no longer be charged. No answer keeps it live. No object found does too,
 * unless the attempt never had a reference and its object could no longer be paid if it existed (task 20.fix-2).
 */
@Injectable()
export class PaymentAttemptSyncService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentAttemptsService) private readonly attempts: PaymentAttemptsService,
    @Inject(PaymentStateMachine) private readonly machine: PaymentStateMachine,
    @Inject(TasksService) private readonly tasks: TasksService,
  ) {
    attempts.useReplacer((id) => this.replace(id));
  }

  /**
   * Replacing a live attempt the customer no longer wants (plan 3.2, section 4): exactly the cancellation path, so it
   * ends only when the gateway confirms the cancellation; then says what happened to it.
   */
  async replace(paymentId: string): Promise<ReplaceOutcome> {
    const outcome = await this.run(paymentId, 'replace');
    const p = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { status: true } });
    if (p.status === 'succeeded') return 'recorded';
    return outcome === 'applied' && !LIVE_STATUSES.includes(p.status) ? 'replaced' : 'unresolved';
  }

  /**
   * The customer's "where does my payment stand" (task 3.5, plan section 3): a live attempt is read from the gateway and
   * recorded exactly as the sweep does; then the latest attempt and the booking status are returned. It never creates
   * an attempt. A gateway that cannot be reached is the neutral 503 (a paused or blocked account, the neutral 409);
   * a coverage failure is the 503 "being processed", and an attempt waiting for Oscar's task is not retried here.
   */
  async refresh(reference: string): Promise<PaymentRefreshView> {
    const b = await readBookingForPayments(this.prisma, { reference });
    if (!b) throw notFound();
    const live = await this.prisma.payment.findUnique({ where: { liveBookingId: b.id }, select: { id: true } });
    if (live) {
      // An attempt whose collected money could not be applied waits for Oscar's task, as the sweep leaves it (plan 3.2, 11.8).
      const waiting = await this.prisma.task.count({ where: { sourceRef: `payments:coverage_failed:${live.id}`, status: 'open', deletedAt: null } });
      if (waiting === 0) {
        try {
          await this.run(live.id, 'sync');
        } catch (err) {
          // What a customer sees of a gateway problem: the neutral 503 or "in progress", never an internal code.
          throw this.attempts.forCustomer(err);
        }
      }
    }
    const latest = await this.prisma.payment.findFirst({ where: { bookingId: b.id }, orderBy: { attemptNumber: 'desc' }, select: { status: true, method: true, amountMinor: true, currency: true } });
    const after = await readBookingForPayments(this.prisma, { id: b.id });
    return {
      bookingStatus: (after ?? b).status,
      attempt: latest ? { status: latest.status, method: latest.method as PaymentMethod, amountMinor: latest.amountMinor.toString(), currency: latest.currency } : null,
    };
  }

  async run(paymentId: string, action: SyncAction, now: Date = new Date()): Promise<SyncOutcome> {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { id: true, status: true, adapterKey: true, providerAccountId: true, providerPaymentRef: true, idempotencyKey: true, pendingExpiresAt: true, createdAt: true } });
    if (!p) throw notFound();
    if (action === 'cancel_orphan') return this.cancelOrphan(p.id, p.providerAccountId, p.providerPaymentRef);
    if (!LIVE_STATUSES.includes(p.status)) return 'not_live';
    if (action === 'expire' && p.pendingExpiresAt.getTime() > now.getTime()) return 'not_due';

    if (action === 'sync') {
      const read = await this.retrieve(p);
      // Task 4.3: an approved payment is finished (captured) only on sync, drive and expire.
      const remote = read ? await this.attempts.completeIfDue(p.id, read, 'sweep') : null;
      if (remote) await this.attempts.record(p.id, remote, 'sweep');
      return remote ? 'applied' : 'unresolved';
    }
    try {
      return await this.settle(p, action === 'replace' ? 'cancel' : action, now);
    } catch (err) {
      // A gateway that keeps failing (rotated credentials, a retired key version, a refused call…) must not hide a
      // blocked booking: past 24 hours the task is opened anyway, then the error goes back to the job and the sweep
      // tries again (review rounds 2 and 3). Only failures of the gateway call count, never our own conflicts.
      if (err instanceof GatewayCallFailure) {
        if (now.getTime() - p.pendingExpiresAt.getTime() >= UNRESOLVED_AFTER_MS) await this.unresolved(p.id, p.pendingExpiresAt, now);
        throw err.original;
      }
      throw err;
    }
  }

  /** Every gateway call of the expiry and cancellation paths, marked so the caller can tell its failures apart. */
  private async gw<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw new GatewayCallFailure(err);
    }
  }

  private retrieve(p: { providerAccountId: string; providerPaymentRef: string | null; idempotencyKey: string; createdAt: Date }): Promise<ProviderPayment | null> {
    return this.gateway.call(p.providerAccountId, 'retrieve', (provider, ctx) =>
      provider.retrievePayment(ctx, p.providerPaymentRef ? { ref: p.providerPaymentRef } : { idempotencyKey: p.idempotencyKey, createdAt: p.createdAt }));
  }

  /** Cancels at the gateway an object left payable by an attempt that already ended; a late success is recorded. */
  private async cancelOrphan(paymentId: string, accountId: string, ref: string | null): Promise<SyncOutcome> {
    if (!ref) return 'unresolved';
    const remote = await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref }));
    if (!remote) return 'unresolved';
    const after = remote.status === 'requires_action'
      ? await this.gateway.call(accountId, 'cancel', (provider, ctx) => provider.cancelPayment(ctx, ref, `orphan:${paymentId}:cancel`))
      : remote;
    if (after.status === 'succeeded') await this.attempts.record(paymentId, after, 'sweep');
    if (after.status === 'cancelled' || after.status === 'failed') {
      // The gateway confirmed nothing can be paid any more: the orphan task is done (review round 3, point 2).
      await this.prisma.$transaction((tx) => this.tasks.closeSystemIn(tx, `payments:orphan:${paymentId}`));
    }
    return after.status === 'cancelled' || after.status === 'failed' || after.status === 'succeeded' ? 'applied' : 'still_pending';
  }

  private async settle(p: LiveAttempt, action: 'cancel' | 'expire', now: Date): Promise<SyncOutcome> {
    const closesAt = p.providerPaymentRef === null ? lostCreateClosesAt(p.adapterKey, p) : null;
    // Read before the gateway is asked, so a change of credentials during the lookup is seen when the attempt is closed.
    const askedWith = closesAt !== null && now.getTime() >= closesAt.getTime() ? await this.credentialsChangedAt(this.prisma, p.providerAccountId) : null;
    const read = await this.gw(() => this.retrieve(p));
    if (!read) {
      if (askedWith && (await this.closeLostCreate(p, askedWith, action))) return 'applied';
      return this.unresolved(p.id, p.pendingExpiresAt, now);
    }
    // Task 4.3: at expiry an approved payment is finished first (never when the booking is cancelled or replaced).
    const remote = action === 'expire' ? await this.gw(() => this.attempts.completeIfDue(p.id, read, 'sweep')) : read;
    if (remote.status === 'requires_action') {
      const after = await this.gw(() => this.gateway.call(p.providerAccountId, 'cancel', (provider, ctx) => provider.cancelPayment(ctx, remote.ref, `${p.idempotencyKey}:cancel`)));
      return this.finish(p.id, after, action, p.pendingExpiresAt, now);
    }
    return this.finish(p.id, remote, action, p.pendingExpiresAt, now);
  }

  /**
   * Task 20.fix-2 (plan 20.fix-2, section 4.1): ends an attempt whose creation was lost, after the gateway said it holds
   * nothing under its key. Everything is looked at again with the booking and the payment locked: a webhook may have
   * brought the reference, or another run ended it. False when it was not ended here and is still live.
   */
  private async closeLostCreate(p: LiveAttempt, askedWith: Date, action: 'cancel' | 'expire'): Promise<boolean> {
    if (!(await this.sameGatewayAccount(p, askedWith))) return false;
    return runTransaction(this.prisma, async (tx) => {
      const b = await this.attempts.lockBookingOf(tx, p.id);
      if (!b) throw notFound();
      const locked = await lockPayment(tx, b, p.id);
      if (!locked) throw notFound();
      if (!LIVE_STATUSES.includes(locked.status)) return true;
      if (locked.status !== 'created' || locked.providerPaymentRef !== null) return false;
      if ((await this.credentialsChangedAt(tx, p.providerAccountId))?.getTime() !== askedWith.getTime()) return false;
      await this.machine.apply(tx, b, locked, action === 'cancel' ? 'cancelled' : 'expire_confirmed', { source: 'sweep', reason: 'not_found_at_gateway' });
      return true;
    }, PAYMENT_TX_OPTIONS);
  }

  private async credentialsChangedAt(db: Pick<PrismaService, 'providerAccount'>, accountId: string): Promise<Date | null> {
    return (await db.providerAccount.findUnique({ where: { id: accountId }, select: { credentialsChangedAt: true } }))?.credentialsChangedAt ?? null;
  }

  /**
   * Whether the gateway account asked is the one the attempt was made in: a "none" of another one says nothing. Its
   * credentials have not changed since, or they still find the payment made nearest to it before the change. A date alone
   * would not do: putting the right credentials back changes it too, and a revoked key is what leaves attempts like this.
   */
  private async sameGatewayAccount(p: LiveAttempt, changedAt: Date): Promise<boolean> {
    if (changedAt.getTime() <= p.createdAt.getTime()) return true;
    const [witness] = await this.prisma.$queryRaw<Array<{ ref: string }>>`
      SELECT "providerPaymentRef" AS ref FROM payments
      WHERE "providerAccountId" = ${p.providerAccountId}::uuid AND "providerPaymentRef" IS NOT NULL AND "createdAt" < ${changedAt}
      ORDER BY abs(extract(epoch FROM "createdAt" - ${p.createdAt}::timestamptz)), id LIMIT 1`;
    if (!witness) return false;
    return (await this.gw(() => this.gateway.call(p.providerAccountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref: witness.ref })))) !== null;
  }

  private async finish(paymentId: string, remote: ProviderPayment, action: 'cancel' | 'expire', expiresAt: Date, now: Date): Promise<SyncOutcome> {
    if (remote.status === 'cancelled') {
      const event: AttemptEvent = action === 'cancel' ? 'cancelled' : 'expire_confirmed';
      await runTransaction(this.prisma, async (tx) => {
        const b = await this.attempts.lockBookingOf(tx, paymentId);
        if (!b) throw notFound();
        const p = await lockPayment(tx, b, paymentId);
        if (!p) throw notFound();
        await this.machine.setReference(tx, p, remote.ref);
        if (remote.amount.amountMinor !== p.amountMinor || remote.amount.currency !== p.currency) return this.attempts.mismatchTask(tx, p, b.reference);
        await this.machine.apply(tx, b, p, event, { source: 'sweep' });
      }, PAYMENT_TX_OPTIONS);
      return 'applied';
    }
    await this.attempts.record(paymentId, remote, 'sweep');
    if (remote.status === 'pending' || remote.status === 'requires_action') return this.unresolved(paymentId, expiresAt, now, remote.status === 'pending' ? 'still_pending' : 'unresolved');
    return 'applied';
  }

  private async unresolved(paymentId: string, expiresAt: Date, now: Date, outcome: SyncOutcome = 'unresolved'): Promise<SyncOutcome> {
    if (now.getTime() - expiresAt.getTime() >= UNRESOLVED_AFTER_MS) {
      await this.prisma.$transaction(async (tx) => {
        const b = await this.attempts.lockBookingOf(tx, paymentId);
        // Only while it is still live: one that ended meanwhile needs no task (its end closes any).
        const p = b ? await lockPayment(tx, b, paymentId) : null;
        if (!p || !LIVE_STATUSES.includes(p.status)) return;
        await this.tasks.createSystemIn(tx, {
          title: `Payment attempt unresolved on booking ${b?.reference ?? 'unknown'}`,
          description: unresolvedAdvice(p),
          entityType: 'Payment', entityId: paymentId, sourceRef: `payments:unresolved:${paymentId}`,
        });
      });
    }
    return outcome;
  }
}
