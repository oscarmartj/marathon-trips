-- Task 15.1: races the owner features on the home page (plan docs/plans/15.1-featured-races.md).
-- One nullable column: the position on the home page. Two races never share a position, and only a published, non-demo,
-- non-deleted race can have one, so a dead entry cannot exist whichever code path writes.
-- Rollback (safe at any time; the home page falls back to the upcoming list):
--   ALTER TABLE "races" DROP CONSTRAINT "races_featured_rank_live_check", DROP CONSTRAINT "races_featured_rank_range_check";
--   DROP INDEX "races_featuredRank_key"; ALTER TABLE "races" DROP COLUMN "featuredRank";

ALTER TABLE "races" ADD COLUMN "featuredRank" INTEGER;

CREATE UNIQUE INDEX "races_featuredRank_key" ON "races"("featuredRank") WHERE "featuredRank" IS NOT NULL;

ALTER TABLE "races"
  ADD CONSTRAINT "races_featured_rank_range_check" CHECK ("featuredRank" IS NULL OR "featuredRank" BETWEEN 1 AND 1000),
  ADD CONSTRAINT "races_featured_rank_live_check" CHECK ("featuredRank" IS NULL OR ("status" = 'published' AND NOT "isDemo" AND "deletedAt" IS NULL));
