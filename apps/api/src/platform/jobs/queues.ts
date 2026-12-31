import { z } from 'zod';

/**
 * Every pg-boss queue the API uses, declared once. The migration that creates `pgboss` also creates these queues
 * (not partitioned, so no DDL at runtime) and a test compares both lists. A module that needs a queue adds it here
 * and in a new migration; the API refuses to start when a declared queue is missing (JobsService.assertQueues).
 * Job data holds identifiers only (plan 4.5).
 */
export interface QueueDef {
  readonly name: string;
  readonly data: z.ZodType<object>;
  /** Options as written in the migration, compared by the test. */
  readonly options: {
    readonly policy: 'short';
    readonly retryLimit: number;
    readonly retryDelay: number;
    readonly retryBackoff?: boolean;
    readonly expireInSeconds: number;
    readonly deleteAfterSeconds: number;
  };
}

const uuid = z.string().uuid();

export const QUEUES = {
  eventsDeliver: {
    name: 'events.deliver',
    data: z.object({ deliveryId: uuid }).strict(),
    options: { policy: 'short', retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  eventsMaintenance: {
    name: 'events.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  mailSend: {
    name: 'mail.send',
    data: z.object({ outboundEmailId: uuid }).strict(),
    options: { policy: 'short', retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  webhooksSend: {
    name: 'webhooks.send',
    data: z.object({ deliveryId: uuid }).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 30, retryBackoff: true, expireInSeconds: 120, deleteAfterSeconds: 604800 },
  },
  webhooksMaintenance: {
    name: 'webhooks.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  bookingsMaintenance: {
    name: 'bookings.maintenance',
    // Task 3.2: with a booking id, the approval expiry of that booking only (queued when a payment attempt ends).
    data: z.object({ bookingId: uuid.optional() }).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 3.1: process one stored gateway webhook; sync, cancel or expire one payment attempt; the payments sweep.
  paymentsWebhooks: {
    name: 'payments.webhooks',
    data: z.object({ webhookEventId: uuid }).strict(),
    options: { policy: 'short', retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  paymentsAttempts: {
    name: 'payments.attempts',
    data: z.object({ paymentId: uuid, action: z.enum(['sync', 'cancel', 'expire', 'cancel_orphan']) }).strict(),
    options: { policy: 'short', retryLimit: 5, retryDelay: 60, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  paymentsMaintenance: {
    name: 'payments.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 3.3: the daily internal check of the payment ledger.
  paymentsLedger: {
    name: 'payments.ledger',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 1, retryDelay: 300, expireInSeconds: 1800, deleteAfterSeconds: 604800 },
  },
  // Task 4.6: the daily reconciliation of every gateway account against the gateway, and the hourly receipt sweep.
  paymentsReconciliation: {
    name: 'payments.reconciliation',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 0, retryDelay: 300, expireInSeconds: 7200, deleteAfterSeconds: 604800 },
  },
  paymentsReceipts: {
    name: 'payments.receipts',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 1, retryDelay: 120, expireInSeconds: 1800, deleteAfterSeconds: 604800 },
  },
  // Task 5.6: queues the automatic balance reminders that are due (one email per plan item and offset).
  paymentsReminders: {
    name: 'payments.reminders',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 0, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  crmMaintenance: {
    name: 'crm.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 7.4: run one automation (one rule for one event or scheduled time), the schedule tick and the purge.
  automationsRun: {
    name: 'automations.run',
    data: z.object({ runId: uuid }).strict(),
    options: { policy: 'short', retryLimit: 3, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  automationsTick: {
    name: 'automations.tick',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 0, retryDelay: 60, expireInSeconds: 120, deleteAfterSeconds: 604800 },
  },
  automationsMaintenance: {
    name: 'automations.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 7.3: opens tasks for key dates that are coming up and closes the ones that no longer apply.
  keydatesMaintenance: {
    name: 'keydates.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 6.2: opens and closes the tasks for upcoming and overdue supplier payments and passed release dates.
  suppliersPaymentAlerts: {
    name: 'suppliers.payment_alerts',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 7.7: makes the scheduled report runs that are due and queues their emails.
  reportsTick: {
    name: 'reports.tick',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 0, retryDelay: 60, expireInSeconds: 300, deleteAfterSeconds: 604800 },
  },
  // Task 15.2a: deletes media files whose purge is due, retires stuck uploads and sweeps never-referenced files.
  mediaMaintenance: {
    name: 'media.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  authMaintenance: {
    name: 'auth.maintenance',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 24.6: hourly, emails the owners (once a day at most) when the system monitor needs attention.
  monitorAlert: {
    name: 'platform.monitor_alert',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 300, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
  // Task 22.8: hourly, what a flood of staff sign-in attempts left out of the audit.
  authSignInSummary: {
    name: 'auth.sign_in_summary',
    data: z.object({}).strict(),
    options: { policy: 'short', retryLimit: 2, retryDelay: 60, expireInSeconds: 600, deleteAfterSeconds: 604800 },
  },
} as const satisfies Record<string, QueueDef>;

export type QueueKey = keyof typeof QUEUES;
export const QUEUE_LIST: readonly QueueDef[] = Object.values(QUEUES);

/**
 * Task 24.6: the queues scheduled once a day (test/platform/wiring.test.ts compares them with what is registered). A run
 * missed while the API was down is made up once when it starts again: each is safe to run late (the ledger check and the
 * reconciliation read and report, and what reconciliation records is idempotent; the clean-up deletes what is expired).
 * The system monitor says when one has not finished for more than a day.
 */
export const DAILY_JOBS: readonly QueueDef[] = [QUEUES.authMaintenance, QUEUES.paymentsLedger, QUEUES.paymentsReconciliation];
