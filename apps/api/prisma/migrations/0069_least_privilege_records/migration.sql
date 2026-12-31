-- Task 24.9: the application role keeps only the privileges it uses on tables that are not application data.
-- The default privileges of the roles file (docker/db/init/01-roles.sql) are meant for application tables, but they apply to
-- every table mt_owner creates, so also to the one where Prisma records the applied migrations. The API reads that record when
-- it starts; only `prisma migrate`, as mt_owner, writes it. Any other table of this kind must be narrowed by a migration and
-- listed in apps/api/test/support/db-privileges.ts: a test fails until it is.
-- A database whose migrations were applied with psql has no record: nothing to do there. States the final privileges, so it
-- gives the same result from any starting point and when repeated. mt_owner owns the table: no superuser is needed.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM PUBLIC, mt_app, mt_privacy;
    GRANT SELECT ON TABLE public._prisma_migrations TO mt_app;
  END IF;
END $$;
