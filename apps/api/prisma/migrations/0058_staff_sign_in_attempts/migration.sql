-- Task 22.4 (plan docs/plans/22.4-sign-in-lockout.md): staff passwords are counted per account and source address instead
-- of per account, so someone who only knows an address cannot make its owner wait. The columns on "users" now count the
-- second factor and step-up only. No address and no IP is stored, only HMACs. One row per account and one per account and
-- source, updated in place, so an attempt costs the same however many came before; no index but the key, for the same reason.
-- Rollback (with the previous code running): DROP TABLE "staff_sign_in_sources", "staff_sign_in_accounts"; DELETE FROM
-- "login_tokens" WHERE "verdictWithheld"; ALTER TABLE "login_tokens" DROP COLUMN "verdictWithheld" (drops its checks too).

CREATE TABLE "staff_sign_in_sources" (
    "accountKey" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "failures" INTEGER NOT NULL,
    "nextAllowedAt" TIMESTAMPTZ(3),
    "answeredAt" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
    "lastAttemptAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_sign_in_sources_pkey" PRIMARY KEY ("accountKey", "sourceKey")
);
ALTER TABLE "staff_sign_in_sources" ADD CONSTRAINT "staff_sign_in_sources_failures_check" CHECK ("failures" >= 0);

CREATE TABLE "staff_sign_in_accounts" (
    "accountKey" TEXT NOT NULL,
    "answeredAt" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
    "lastAnswerAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_sign_in_accounts_pkey" PRIMARY KEY ("accountKey")
);

-- A staff second-factor step that does not say whether the password was right. Without a user it is a decoy: the password
-- was wrong and no code opens it. Every other staff step belongs to a user.
ALTER TABLE "login_tokens" ADD COLUMN "verdictWithheld" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_verdict_withheld_purpose_check" CHECK (NOT "verdictWithheld" OR "purpose"::text = 'staff_mfa');
ALTER TABLE "login_tokens" ADD CONSTRAINT "login_tokens_staff_step_user_check"
  CHECK ("purpose"::text <> 'staff_mfa' OR "userId" IS NOT NULL OR "verdictWithheld");

-- Failures counted before now were mostly passwords, which these columns no longer count: left as they are, an attack going
-- on during the update would delay the second factor of the person it was aimed at once more.
UPDATE "users" SET "failedLoginCount" = 0, "lastFailedLoginAt" = NULL, "nextLoginAllowedAt" = NULL
  WHERE "kind" = 'staff' AND ("failedLoginCount" <> 0 OR "nextLoginAllowedAt" IS NOT NULL);
