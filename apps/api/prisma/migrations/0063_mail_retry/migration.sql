-- Task 24.2: an email that could not be sent is retried for hours, and staff can see and resend a failed one.
-- `expired` is an email that was too late to be of use; it is never sent.
-- To undo: ALTER TABLE "outbound_emails" DROP COLUMN "failureReason", DROP COLUMN "resentAt", DROP COLUMN "claimedUntil", DROP COLUMN "ownAttempts";
-- (PostgreSQL cannot drop an enum value; first turn `expired` rows into `failed`.)
ALTER TYPE "OutboundEmailStatus" ADD VALUE IF NOT EXISTS 'expired';
ALTER TABLE "outbound_emails" ADD COLUMN "failureReason" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN "resentAt" TIMESTAMPTZ(3);
-- The claim of the worker that is sending a queued email, so no lock is held while it talks to the mail server.
ALTER TABLE "outbound_emails" ADD COLUMN "claimedUntil" TIMESTAMPTZ(3);
-- Of `attempts`, those that failed on an error of ours; they are counted apart from the mail server's.
ALTER TABLE "outbound_emails" ADD COLUMN "ownAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_failureReason_check" CHECK ("failureReason" IS NULL OR "failureReason" IN
  ('smtp_unreachable', 'smtp_temporary', 'smtp_setup', 'smtp_refused', 'smtp_unconfirmed', 'mail_not_sendable', 'send_error', 'stale'));
