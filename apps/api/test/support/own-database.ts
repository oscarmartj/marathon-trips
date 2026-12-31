// Task 24.5: a database of its own for tests that act on every row of one (changing the encryption key), built from the real
// roles file and the migrations. It needs a superuser in PGHOST / PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const migrations = join(root, 'apps/api/prisma/migrations');

/** psql as the administrator. */
export function psql(database: string, input: string): string {
  const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', '-'], { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed (PGHOST, PGUSER and PGPASSWORD must give superuser access, see CLAUDE.md): ${r.stderr ?? r.error?.message}`);
  return r.stdout.trim();
}
export const asOwner = (database: string, sql: string): string => psql(database, `SET ROLE mt_owner;\n${sql}`);

const onDatabase = (url: string, name: string) => Object.assign(new URL(url), { pathname: `/${name}` }).toString();

export interface OwnDatabase {
  name: string;
  /** As mt_app, the API's role, and as mt_owner. */
  url: string;
  ownerUrl: string;
  drop(): void;
}

const handle = (name: string): OwnDatabase => ({
  name, url: onDatabase(process.env.DATABASE_URL!, name), ownerUrl: onDatabase(process.env.MIGRATION_DATABASE_URL!, name),
  drop: () => void psql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
});

export function createDatabase(prefix: string): OwnDatabase {
  const name = `${prefix}_${randomBytes(4).toString('hex')}`;
  psql('postgres', readFileSync(join(root, 'docker/db/init/01-roles.sql'), 'utf8').replaceAll('marathon_trips', name));
  for (const m of readdirSync(migrations).filter((d) => /^\d{4}_/.test(d)).sort()) asOwner(name, readFileSync(join(migrations, m, 'migration.sql'), 'utf8'));
  return handle(name);
}

/** The same database again, rows included. A connection an application left open to the original is closed first. */
export function copyDatabase(from: OwnDatabase): OwnDatabase {
  const name = `${from.name}_${randomBytes(3).toString('hex')}`;
  psql('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${from.name}'`);
  psql('postgres', `CREATE DATABASE ${name} TEMPLATE ${from.name} OWNER mt_owner`);
  return handle(name);
}
