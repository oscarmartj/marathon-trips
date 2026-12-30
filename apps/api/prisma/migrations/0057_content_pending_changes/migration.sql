-- Task 22.3 (plan docs/plans/22.3-content-publish-permission.md): a change to something published waits here until someone
-- who may publish it does. The published row is not touched, so neither the site nor the version of the booking terms moves.
-- Rollback: DROP TABLE "content_pending_changes"; ALTER TABLE "content_pages" DROP CONSTRAINT "content_pages_legal_slug";
-- changes that are waiting are lost, and the pages made legal below stay legal.

CREATE TABLE "content_pending_changes" (
    "id" UUID NOT NULL,
    "pageId" UUID,
    "guideId" UUID,
    "faqId" UUID,
    "bannerId" UUID,
    "menuItemId" UUID,
    "changes" JSONB NOT NULL,
    "base" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "content_pending_changes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "content_pending_changes_pageId_key" ON "content_pending_changes"("pageId");
CREATE UNIQUE INDEX "content_pending_changes_guideId_key" ON "content_pending_changes"("guideId");
CREATE UNIQUE INDEX "content_pending_changes_faqId_key" ON "content_pending_changes"("faqId");
CREATE UNIQUE INDEX "content_pending_changes_bannerId_key" ON "content_pending_changes"("bannerId");
CREATE UNIQUE INDEX "content_pending_changes_menuItemId_key" ON "content_pending_changes"("menuItemId");
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_check" CHECK (
  num_nonnulls("pageId", "guideId", "faqId", "bannerId", "menuItemId") = 1
  AND jsonb_typeof("changes") = 'object' AND jsonb_typeof("base") = 'object' AND "changes" <> '{}'::jsonb
);
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "content_pages"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException pending-change-goes-with-its-content
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_guideId_fkey" FOREIGN KEY ("guideId") REFERENCES "content_guides"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException pending-change-goes-with-its-content
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_faqId_fkey" FOREIGN KEY ("faqId") REFERENCES "content_faqs"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException pending-change-goes-with-its-content
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "content_banners"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException pending-change-goes-with-its-content
ALTER TABLE "content_pending_changes" ADD CONSTRAINT "content_pending_changes_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "content_menu_items"("id") ON DELETE CASCADE ON UPDATE RESTRICT; -- @fkException pending-change-goes-with-its-content

-- The site and the checkout find these pages by their address, so a page there is a legal one whatever it was saved as.
-- LEGAL_PAGE_SLUGS in packages/shared/src/schemas/content.ts is the same list. A published one gets the task that
-- ContentService opens for a published legal page waiting for review (syncReviewTask), and its entry in the panel's search.
-- BEGIN legal addresses
WITH "made_legal" AS (
  UPDATE "content_pages" SET "kind" = 'legal', "legalReviewPending" = true, "version" = "version" + 1, "updatedAt" = now()
    WHERE "kind" <> 'legal' AND "slug" IN ('terms', 'privacy', 'complaints', 'cancellation', 'cancellation-policy')
    RETURNING "id", "slug", "locale", "status"
), "opened" AS (
  INSERT INTO "tasks" ("id", "title", "description", "entityType", "entityId", "source", "sourceRef", "updatedAt")
    SELECT gen_random_uuid(), 'Review the legal page ' || "slug" || ' (' || "locale" || ')',
      'What visitors read on this page has not had a legal review. Once it has, mark the page as reviewed in Content, Pages.',
      'ContentPage', "id", 'system', 'content:legal_review:' || "id", now()
    FROM "made_legal" WHERE "status" = 'published'
    RETURNING "id", "title"
)
INSERT INTO "search_documents" ("id", "entityType", "entityId", "title", "subtitle", "permissionKey", "updatedAt")
  SELECT gen_random_uuid(), 'Task', "id", "title", 'open', 'common.task.read', now() FROM "opened";
-- END legal addresses
ALTER TABLE "content_pages" ADD CONSTRAINT "content_pages_legal_slug"
  CHECK ("kind" = 'legal' OR "slug" NOT IN ('terms', 'privacy', 'complaints', 'cancellation', 'cancellation-policy'));
