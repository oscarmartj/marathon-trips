-- Task 24.2: an email that could not be sent is retried for hours, and staff can see and resend a failed one.
-- `expired` is an email that was too late to be of use; it is never sent.
-- To undo: ALTER TABLE "outbound_emails" DROP COLUMN "failureReason", DROP COLUMN "resentAt";
-- (PostgreSQL cannot drop an enum value; first turn `expired` rows into `failed`.)
ALTER TYPE "OutboundEmailStatus" ADD VALUE IF NOT EXISTS 'expired';
ALTER TABLE "outbound_emails" ADD COLUMN "failureReason" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN "resentAt" TIMESTAMPTZ(3);
ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_failureReason_check" CHECK ("failureReason" IS NULL OR "failureReason" IN
  ('smtp_unreachable', 'smtp_temporary', 'smtp_setup', 'smtp_refused', 'mail_not_sendable', 'send_error', 'stale'));
