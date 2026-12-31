-- Task 24.9: the application role keeps only the privileges it uses on tables that are not application data.
-- What these statements leave in place on Prisma's record of applied migrations: mt_app reads it (the API checks it when it
-- starts), mt_owner writes it (`prisma migrate`), nobody else has access. Tables that are not application data are listed, with
-- their reason, in apps/api/test/support/db-privileges.ts, and a test fails for one that is not.
-- A database whose migrations were applied with psql has no record: nothing to do there. States the final privileges, so it
-- gives the same result from any starting point and when repeated. mt_owner owns the table: no superuser is needed.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM PUBLIC, mt_app, mt_privacy;
    GRANT SELECT ON TABLE public._prisma_migrations TO mt_app;
  END IF;
END $$;
