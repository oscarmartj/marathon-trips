-- Task 22.4 (plan docs/plans/22.4-sign-in-lockout.md): staff passwords are counted per account and source address instead
-- of per account, so someone who only knows an address cannot make its owner wait. The columns on "users" now count the
-- second factor and step-up only. No address and no IP is stored, only HMACs; rows live 24 hours.
-- Rollback (with the previous code running): DROP TABLE "staff_sign_in_attempts"; DELETE FROM "login_tokens" WHERE
-- "verdictWithheld"; ALTER TABLE "login_tokens" DROP COLUMN "verdictWithheld" (drops its checks too).

CREATE TABLE "staff_sign_in_attempts" (
    "id" UUID NOT NULL,
    "accountKey" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "failures" INTEGER NOT NULL,
    "nextAllowedAt" TIMESTAMPTZ(3),
    "answered" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_sign_in_attempts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "staff_sign_in_attempts_accountKey_createdAt_idx" ON "staff_sign_in_attempts"("accountKey", "createdAt");
CREATE INDEX "staff_sign_in_attempts_createdAt_idx" ON "staff_sign_in_attempts"("createdAt");
ALTER TABLE "staff_sign_in_attempts" ADD CONSTRAINT "staff_sign_in_attempts_failures_check" CHECK ("failures" >= 0);

-- A staff second-factor step that does not say whether the password was right. Without a user it is a decoy: the password
-- was wrong and no code opens it. Every other staff step belongs to a user.
ALTER TABLE "login_tokens" ADD COLUMN "verdictWithheld" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_verdict_withheld_purpose_check" CHECK (NOT "verdictWithheld" OR "purpose"::text = 'staff_mfa');
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_staff_step_user_check"
  CHECK ("purpose"::text <> 'staff_mfa' OR "userId" IS NOT NULL OR "verdictWithheld");
