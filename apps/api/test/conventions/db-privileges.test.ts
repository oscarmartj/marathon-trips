// Task 24.9: the application role keeps only the privileges it uses on tables that are not application data.
// Two databases: the one of the test run (in CI, made by the real `prisma migrate deploy`) and one of its own, built here from
// the real roles file, Prisma's record as Prisma defines it and the migration files. The second needs a superuser in PGHOST /
// PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applicationTables, jobSystemTables, LIST_PRIVILEGES_SQL, LISTED_EXCEPTIONS, MIGRATIONS_RECORD_SQL, unlistedPrivileges } from '../support/db-privileges';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const root = resolve(__dirname, '../../../..');
const migrations = join(root, 'apps/api/prisma/migrations');
const names = readdirSync(migrations).filter((d) => /^\d{4}_/.test(d)).sort();
const sqlOf = (name: string) => readFileSync(join(migrations, name, 'migration.sql'), 'utf8');
const NARROWING = '0069_least_privilege_records';
const tables = applicationTables();

const database = `mt_priv_${randomBytes(4).toString('hex')}`;
const rolesFile = () => readFileSync(join(root, 'docker/db/init/01-roles.sql'), 'utf8').replaceAll('marathon_trips', database);
const ownUrl = (url: string) => Object.assign(new URL(url), { pathname: `/${database}` }).toString();

/** psql as the administrator (PGHOST, PGUSER, PGPASSWORD). */
function psql(db: string, input: string): string {
  const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', db, '-f', '-'], { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed (PGHOST, PGUSER and PGPASSWORD must give superuser access, see CLAUDE.md): ${r.stderr ?? r.error?.message}`);
  return r.stdout.trim();
}
const asOwner = (sql: string) => psql(database, `SET ROLE mt_owner;\n${sql}`);

async function withClient<T>(url: string, run: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
const listing = async (c: Client): Promise<string[]> => (await c.query<{ line: string }>(LIST_PRIVILEGES_SQL)).rows.map((r) => r.line);
const onRecord = (lines: string[]) => lines.filter((l) => l.includes('_prisma_migrations'));
const hasRecord = async (c: Client) => (await c.query<{ there: boolean }>(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS there`)).rows[0]!.there;

/** The SQLSTATE each statement ends with, 'ok' when it runs. Always rolled back, so a wrong grant does no harm here. */
async function outcomes(c: Client): Promise<Record<string, string>> {
  const statements: Record<string, string> = {
    select: 'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations', // the start-up check
    insert: `INSERT INTO _prisma_migrations (id, checksum, migration_name) VALUES ('test', 'test', 'test')`,
    update: 'UPDATE _prisma_migrations SET finished_at = now()',
    delete: 'DELETE FROM _prisma_migrations',
    truncate: 'TRUNCATE _prisma_migrations',
  };
  const result: Record<string, string> = {};
  for (const [name, sql] of Object.entries(statements)) {
    await c.query('BEGIN');
    result[name] = await c.query(sql).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    await c.query('ROLLBACK');
  }
  return result;
}
const DENIED = '42501'; // insufficient_privilege
const READ_ONLY = { select: 'ok', insert: DENIED, update: DENIED, delete: DENIED, truncate: DENIED };

describe('the database of this test run', () => {
  it('nobody but the owner holds a privilege on a table that is neither application data nor listed', async () => {
    await withClient(process.env.MIGRATION_DATABASE_URL!, async (c) => {
      const lines = await listing(c);
      expect(lines.filter((l) => l.startsWith('table | public.')).length).toBeGreaterThan(100); // it did read the catalogue
      expect(unlistedPrivileges(lines, tables)).toEqual([]);
    });
  });

  it('the API can read the record of migrations and cannot write it, when there is one (in CI there must be)', async () => {
    await withClient(process.env.DATABASE_URL!, async (c) => {
      const there = await hasRecord(c);
      // CI applies the migrations with `prisma migrate deploy`. Elsewhere they may be applied with psql, which leaves no record:
      // then the database built below is the one that proves it.
      if (process.env.APP_ENV === 'ci') expect(there, 'the CI database must come from prisma migrate deploy').toBe(true);
      if (there) expect(await outcomes(c)).toEqual(READ_ONLY);
    });
  });

  it('a table that a tool creates is reported until it is listed', async () => {
    await withClient(process.env.MIGRATION_DATABASE_URL!, async (c) => {
      await c.query('BEGIN');
      try {
        await c.query('CREATE TABLE made_by_a_tool (id int); CREATE TABLE pgboss.made_by_a_tool (id int)');
        const found = unlistedPrivileges(await listing(c), tables);
        expect(found.map((l) => l.split(' | ')[1])).toEqual(['pgboss.made_by_a_tool', 'public.made_by_a_tool']);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});

describe('the rule', () => {
  const known = new Set(['bookings']);
  it.each([
    ['the record is more than readable', 'table | public._prisma_migrations | mt_app | INSERT,SELECT'],
    ['another role reads the record', 'table | public._prisma_migrations | mt_privacy | SELECT'],
    ['everyone reads the record', 'table | public._prisma_migrations | PUBLIC | SELECT'],
    ['a column of the record is writable', 'column | public._prisma_migrations.logs | mt_app | UPDATE'],
    ['a table is unknown', 'table | public.other | mt_app | SELECT'],
    ['a view is unknown', 'view | public.bookings | mt_app | SELECT'],
    ['a sequence belongs to no application table', 'sequence | public.other_seq | mt_app | USAGE'],
    ['a schema is unknown', 'table | elsewhere.bookings | mt_app | SELECT'],
    ['an application table is open to everyone', 'table | public.bookings | PUBLIC | SELECT'],
    ['an application table can be truncated', 'table | public.bookings | mt_app | SELECT,TRUNCATE'],
    ['a table in the job system\'s schema is not its own', 'table | pgboss.other | mt_app | SELECT'],
    ['the job system is open to another role', 'table | pgboss.job | mt_privacy | SELECT'],
  ])('fails when %s', (_name, line) => {
    expect(unlistedPrivileges([line], known)).toEqual([line]);
  });

  it('an exception needs a reason', () => {
    for (const e of LISTED_EXCEPTIONS) expect(e.reason.trim().length, e.line).toBeGreaterThan(20);
    const line = 'table | public.other | mt_app | SELECT';
    expect(unlistedPrivileges([line], known, [{ line, reason: ' ' }])).toEqual([line]);
    expect(unlistedPrivileges([line], known, [{ line, reason: 'Read by the start-up check.' }])).toEqual([]);
  });

  it('knows the tables of the job system from its own installation script', () => {
    expect([...jobSystemTables()]).toEqual(expect.arrayContaining(['version', 'queue', 'job', 'job_common', 'schedule', 'queue_stats']));
  });

  it('allows application data, the job system and the listed exceptions', () => {
    expect(unlistedPrivileges([
      'table | public.bookings | mt_app | DELETE,INSERT,SELECT,UPDATE', 'column | public.bookings.id | mt_privacy | SELECT',
      'sequence | public.bookings_n_seq of bookings | mt_app | SELECT,USAGE', 'table | pgboss.job | mt_app | DELETE,INSERT,SELECT,UPDATE',
      'table | public._prisma_migrations | mt_app | SELECT',
    ], known)).toEqual([]);
  });
});

describe('a database made from scratch, with the record of migrations from the start', () => {
  beforeAll(() => {
    psql('postgres', rolesFile());
    // What `prisma migrate deploy` does: its own table first, as mt_owner, then each migration.
    asOwner(`${MIGRATIONS_RECORD_SQL}\nINSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count) VALUES (gen_random_uuid()::text, repeat('0', 64), '0001_init', now(), 1);`);
    for (const name of names) asOwner(sqlOf(name));
  });
  afterAll(() => {
    psql('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  });

  it('the API reads the record and every write is refused', async () => {
    expect(await withClient(ownUrl(process.env.DATABASE_URL!), outcomes)).toEqual(READ_ONLY);
    expect(asOwner('SELECT count(*) FROM _prisma_migrations')).toBe('1');
    await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), async (c) => expect(unlistedPrivileges(await listing(c), tables)).toEqual([]));
  });

  it('has the same privileges as the database of this test run', async () => {
    const own = await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), listing);
    await withClient(process.env.MIGRATION_DATABASE_URL!, async (c) => {
      // In CI this compares the roles file plus psql with the real `prisma migrate deploy`, record included.
      const there = await hasRecord(c);
      expect(await listing(c)).toEqual(there ? own : own.filter((l) => onRecord([l]).length === 0));
    });
  });

  it('running the roles file again changes nothing', async () => {
    const before = await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), listing);
    psql('postgres', rolesFile());
    expect(await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), listing)).toEqual(before);
  });

  it('the migration leaves the same state from any starting point, also when it runs twice, and keeps the rows', async () => {
    await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), async (c) => {
      const want = ['table | public._prisma_migrations | mt_app | SELECT'];
      const starts = [
        'GRANT ALL ON _prisma_migrations TO mt_app, mt_privacy, PUBLIC; GRANT UPDATE (logs) ON _prisma_migrations TO mt_app, mt_privacy',
        'REVOKE ALL ON _prisma_migrations FROM mt_app',
      ];
      for (const start of starts) {
        await c.query(start);
        expect(onRecord(await listing(c)), start).not.toEqual(want);
        await c.query(sqlOf(NARROWING));
        expect(onRecord(await listing(c)), start).toEqual(want);
        await c.query(sqlOf(NARROWING));
        expect(onRecord(await listing(c)), start).toEqual(want);
      }
      expect((await c.query('SELECT 1 FROM _prisma_migrations')).rowCount).toBe(1);
    });
  });

  it('the migration does nothing where there is no record', async () => {
    await withClient(ownUrl(process.env.MIGRATION_DATABASE_URL!), async (c) => {
      await c.query('BEGIN');
      try {
        await c.query('DROP TABLE _prisma_migrations');
        const before = await listing(c);
        await c.query(sqlOf(NARROWING));
        expect(await listing(c)).toEqual(before);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});
