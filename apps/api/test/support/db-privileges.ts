// Task 24.9: who may do what in the database, read from the catalogue. Used by conventions/db-privileges.test.ts (the rule)
// and ops/backup.test.ts (a restored database has the same privileges as the original).
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getConstructionPlans } from 'pg-boss';
import { parseSchema } from '../conventions/schema-conventions';

/**
 * One text column, `kind | object | grantee | PRIVILEGE,PRIVILEGE`, sorted: everything granted to anyone but the owner on the
 * schemas, tables, columns, sequences, views and functions of this database, plus the default privileges. Left out: the system
 * schemas and what belongs to an extension. The job system makes one table a day: its date is written as `<day>`.
 */
export const LIST_PRIVILEGES_SQL = `
WITH ns AS (
  SELECT oid, nspname, nspacl, nspowner FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
), rel AS (
  SELECT c.oid, c.relkind, c.relacl, c.relowner,
         ns.nspname || '.' || regexp_replace(c.relname, '_[0-9]{8}$', '_<day>') AS name,
         CASE WHEN c.relkind IN ('r', 'p') THEN 'table' WHEN c.relkind = 'S' THEN 'sequence' ELSE 'view' END AS kind,
         (SELECT ' of ' || t.relname FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
           WHERE c.relkind = 'S' AND d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i') LIMIT 1) AS part_of
  FROM pg_class c JOIN ns ON ns.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
), granted AS (
  SELECT 'schema' AS kind, nspname::text AS object, nspowner AS owner, a.grantee, a.privilege_type
    FROM ns CROSS JOIN LATERAL aclexplode(coalesce(nspacl, acldefault('n', nspowner))) a
  UNION ALL
  SELECT kind, name || coalesce(part_of, ''), relowner, a.grantee, a.privilege_type
    FROM rel CROSS JOIN LATERAL aclexplode(coalesce(relacl, acldefault(CASE WHEN relkind = 'S' THEN 's' ELSE 'r' END::"char", relowner))) a
  UNION ALL
  SELECT 'column', rel.name || '.' || att.attname, rel.relowner, a.grantee, a.privilege_type
    FROM rel JOIN pg_attribute att ON att.attrelid = rel.oid AND NOT att.attisdropped CROSS JOIN LATERAL aclexplode(att.attacl) a
  UNION ALL
  SELECT 'function', ns.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', p.proowner, a.grantee, a.privilege_type
    FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'default', coalesce(ns.nspname::text, '(any schema)') || ' ' || CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions' ELSE d.defaclobjtype::text END,
         d.defaclrole, a.grantee, a.privilege_type
    FROM pg_default_acl d LEFT JOIN ns ON ns.oid = d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a
)
SELECT DISTINCT kind || ' | ' || object || ' | ' || CASE WHEN grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grantee)::text END
       || ' | ' || string_agg(DISTINCT privilege_type, ',' ORDER BY privilege_type) AS line
FROM granted WHERE grantee <> owner GROUP BY kind, object, grantee, owner ORDER BY 1`;

const schemaDir = resolve(__dirname, '../../prisma/schema');

/** The application's own tables: the models of prisma/schema. */
export const applicationTables = (): Set<string> =>
  new Set(parseSchema(readdirSync(schemaDir).filter((f) => f.endsWith('.prisma')).map((f) => ({ name: f, text: readFileSync(join(schemaDir, f), 'utf8') }))).map((m) => m.table));

/**
 * The tables the installed pg-boss creates, read from its own installation script, and its one table a day for statistics. A
 * table that something else puts in its schema is not among them, unless it takes one of these names. A queue with a table of
 * its own (`partition: true`, none today) would have to be listed below.
 */
export const jobSystemTables = (): Set<string> =>
  new Set([...[...getConstructionPlans('pgboss').matchAll(/CREATE TABLE pgboss\.(\w+)/g)].map((m) => m[1]!), 'queue_stats_<day>']);

/**
 * Tables that are not application data and are not the job system's, with everything anyone but the owner may do on them and why.
 * A new one (a tool that keeps a table of its own) needs a migration that leaves only what is used, and then its line here.
 */
export const LISTED_EXCEPTIONS: ReadonlyArray<{ line: string; reason: string }> = [
  { line: 'table | public._prisma_migrations | mt_app | SELECT', reason: 'The API reads the applied migrations when it starts, to refuse a schema that is behind.' },
];

const DATA = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const ROLES: Record<string, readonly string[]> = { public: ['mt_app', 'mt_privacy'], pgboss: ['mt_app'] };

/** The lines of LIST_PRIVILEGES_SQL about tables, columns, sequences and views that no rule allows. Empty when all is well. */
export function unlistedPrivileges(lines: readonly string[], tables: ReadonlySet<string>, exceptions = LISTED_EXCEPTIONS): string[] {
  const listed = new Set(exceptions.filter((e) => e.reason.trim() !== '').map((e) => e.line)); // no reason, no exception
  const jobs = jobSystemTables();
  return lines.filter((line) => {
    const [kind, object, grantee, privileges] = line.split(' | ') as [string, string, string, string];
    if (!['table', 'column', 'sequence', 'view'].includes(kind) || listed.has(line)) return false;
    const [schema, name] = object.split('.') as [string, string];
    const table = kind === 'sequence' ? object.split(' of ')[1] : name;
    const own = schema === 'public' ? tables : schema === 'pgboss' ? jobs : undefined;
    const known = kind !== 'view' && table !== undefined && own?.has(table) === true;
    const allowed = kind === 'sequence' ? ['USAGE', 'SELECT'] : DATA;
    return !(known && ROLES[schema]!.includes(grantee) && privileges.split(',').every((p) => allowed.includes(p)));
  });
}

/** Prisma's record of applied migrations, exactly as its PostgreSQL engine creates it (prisma 7.10, schema_engine_bg.wasm). */
export const MIGRATIONS_RECORD_SQL = `CREATE TABLE _prisma_migrations (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             TIMESTAMPTZ,
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          TIMESTAMPTZ,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count     INTEGER NOT NULL DEFAULT 0
);`;
