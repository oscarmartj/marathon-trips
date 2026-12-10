-- Task 17.2: the story of a race (accent, challenge facts, "know before you go") and of an edition (itinerary).
-- Plan: docs/plans/17.2-race-story-data.md. Columns only, all optional with empty defaults, so existing rows are unchanged
-- and nothing shows on the public site until staff write it. The accent is a key of the closed list in the brand file
-- (packages/shared/src/brand/race-accents.ts); the list is not repeated here because it can grow without a migration.
-- Rollback (safe at any time; the data in these columns is lost):
--   ALTER TABLE "races" DROP CONSTRAINT "races_story_check";
--   ALTER TABLE "races" DROP COLUMN "accent", DROP COLUMN "challengeFacts", DROP COLUMN "knowBeforeYouGo";
--   ALTER TABLE "race_editions" DROP CONSTRAINT "race_editions_itinerary_check";
--   ALTER TABLE "race_editions" DROP COLUMN "itinerary";

ALTER TABLE "races"
  ADD COLUMN "accent" TEXT,
  ADD COLUMN "challengeFacts" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "knowBeforeYouGo" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "races" ADD CONSTRAINT "races_story_check" CHECK (
  ("accent" IS NULL OR "accent" ~ '^[a-z]{2,20}$')
  AND jsonb_typeof("challengeFacts") = 'array' AND jsonb_array_length("challengeFacts") <= 4
  AND jsonb_typeof("knowBeforeYouGo") = 'array' AND jsonb_array_length("knowBeforeYouGo") <= 12
);

ALTER TABLE "race_editions" ADD COLUMN "itinerary" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "race_editions" ADD CONSTRAINT "race_editions_itinerary_check" CHECK (
  jsonb_typeof("itinerary") = 'array' AND jsonb_array_length("itinerary") <= 21
);
