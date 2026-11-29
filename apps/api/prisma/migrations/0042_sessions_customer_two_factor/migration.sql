-- Task 10.3 (plan docs/plans/10.3-sessions-and-customer-2fa.md): optional TOTP for customers, customer step-up and
-- session lists. The new enum values are never used as enum literals here (the CHECKs compare purpose::text), so the
-- file is safe in one transaction.

ALTER TYPE "LoginTokenPurpose" ADD VALUE 'customer_mfa';
ALTER TYPE "LoginTokenPurpose" ADD VALUE 'customer_step_up';

-- Customers may now hold a TOTP secret and recovery codes; never a password.
ALTER TABLE "users" DROP CONSTRAINT "users_staff_only_credentials_check";
ALTER TABLE "users" ADD CONSTRAINT "users_staff_only_password_check" CHECK ("kind" = 'staff' OR "passwordHash" IS NULL);
ALTER TABLE "users" ADD CONSTRAINT "users_customer_totp_step_needs_secret_check"
  CHECK ("kind" = 'staff' OR "totpLastUsedStep" IS NULL OR "totpSecretCiphertext" IS NOT NULL);
ALTER TABLE "users" ADD COLUMN "totpSetUpAt" TIMESTAMPTZ(3);
ALTER TABLE "users" ADD COLUMN "totpResetDueAt" TIMESTAMPTZ(3);
ALTER TABLE "users" ADD CONSTRAINT "users_totp_set_up_at_check" CHECK ("totpSetUpAt" IS NULL OR "totpSecretCiphertext" IS NOT NULL);
ALTER TABLE "users" ADD CONSTRAINT "users_totp_reset_due_check" CHECK ("totpResetDueAt" IS NULL OR "totpEnabledAt" IS NOT NULL);

ALTER TABLE "sessions" ADD COLUMN "emailStepUpAt" TIMESTAMPTZ(3);
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_email_step_up_customer_check" CHECK ("kind" = 'customer' OR "emailStepUpAt" IS NULL);

ALTER TABLE "login_tokens" ADD COLUMN "sessionId" UUID;
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException step-up-code-dies-with-its-session
CREATE INDEX "login_tokens_sessionId_idx" ON "login_tokens"("sessionId");
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_step_up_session_check" CHECK (("purpose"::text = 'customer_step_up') = ("sessionId" IS NOT NULL));
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_customer_purpose_user_check"
  CHECK ("purpose"::text NOT IN ('customer_mfa', 'customer_step_up') OR "userId" IS NOT NULL);
