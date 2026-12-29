-- Task 21.4 (plan docs/plans/21.4-cancelled-edition-not-sellable.md, section 9): an edition that was called off stays
-- called off until it is announced again. Going back to draft used to reopen its sales and payments on its own.

ALTER TABLE "race_editions" ADD COLUMN "cancelledAt" TIMESTAMPTZ(3);

-- Editions called off before this column existed. The real moment is in the audit log; this one only has to be there.
UPDATE "race_editions" SET "cancelledAt" = "updatedAt" WHERE "status" = 'cancelled';

-- Set while the edition is cancelled, may stay while it is a draft, and is gone in every other status.
ALTER TABLE "race_editions" ADD CONSTRAINT "race_editions_called_off_check"
  CHECK (CASE WHEN "status" = 'cancelled' THEN "cancelledAt" IS NOT NULL WHEN "status" = 'draft' THEN true ELSE "cancelledAt" IS NULL END);
