-- Task 22.8 (plan docs/plans/22.8-deadlines-moves-digest-audit.md, part D): during a flood of wrong passwords the audit
-- writes a few attempts an hour one by one. The others are counted here, by account, hour and source, and an hourly job
-- turns each finished hour into one audit row (how many, from how many sources) and removes its counts. No address and no
-- IP is stored, only the HMACs the sign-in already uses. Additive: no existing row changes.
-- Rollback: SELECT pgboss.delete_queue('auth.sign_in_summary'); DROP TABLE "staff_sign_in_unwritten";

CREATE TABLE "staff_sign_in_unwritten" (
    "accountKey" TEXT NOT NULL,
    "hour" TIMESTAMPTZ(3) NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL,

    CONSTRAINT "staff_sign_in_unwritten_pkey" PRIMARY KEY ("accountKey", "hour", "sourceKey")
);
ALTER TABLE "staff_sign_in_unwritten" ADD CONSTRAINT "staff_sign_in_unwritten_attempts_check" CHECK ("attempts" > 0);

-- The job reads by hour.
CREATE INDEX "staff_sign_in_unwritten_hour_idx" ON "staff_sign_in_unwritten"("hour");

-- Queue (pg-boss), as declared in src/platform/jobs/queues.ts.
SELECT pgboss.create_queue('auth.sign_in_summary', '{"policy":"short","retryLimit":2,"retryDelay":60,"expireInSeconds":600,"deleteAfterSeconds":604800}'::jsonb);
