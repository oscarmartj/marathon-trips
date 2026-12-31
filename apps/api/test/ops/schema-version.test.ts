// Task 24.3: the API no longer migrates when it starts. It refuses, with one line, a schema that is behind the code or has
// an unfinished migration. `_prisma_migrations` is written here the way `prisma migrate deploy` writes it (the schema
// engine itself is not run: CI runs it). It creates and drops its own database, so it needs a superuser in PGHOST /
// PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertSchemaVersion, checkSchemaVersion } from '../../src/platform/database/schema-version';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const api = resolve(__dirname, '../..');
const root = resolve(api, '../..');
const migrations = join(api, 'prisma/migrations');
const names = readdirSync(migrations).filter((d) => /^\d{4}_/.test(d)).sort();
const last = names[names.length - 1]!;
const database = `mt_schema_${randomBytes(4).toString('hex')}`;
const onDatabase = (url: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};
const appUrl = onDatabase(process.env.DATABASE_URL!);

/** psql as the administrator (PGHOST, PGUSER, PGPASSWORD). */
function psql(db: string, input: string): string {
  const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', db, '-f', '-'], { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed (PGHOST, PGUSER and PGPASSWORD must give superuser access, see CLAUDE.md): ${r.stderr ?? r.error?.message}`);
  return r.stdout.trim();
}
const asOwner = (sql: string) => psql(database, `SET ROLE mt_owner;\n${sql}`);
const sqlOf = (name: string) => readFileSync(join(migrations, name, 'migration.sql'), 'utf8');

/** A row as the schema engine leaves it: started only (failed or cut off), or finished. */
const record = (name: string, state: 'finished' | 'unfinished') =>
  `INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
   VALUES (gen_random_uuid()::text, repeat('0', 64), '${name}', now(), ${state === 'finished' ? 'now(), 1' : 'NULL, 0'});`;

beforeAll(() => {
  psql('postgres', readFileSync(join(root, 'docker/db/init/01-roles.sql'), 'utf8').replaceAll('marathon_trips', database));
  // Created by the owner, so mt_app gets the same default privileges as after a real `migrate deploy`.
  asOwner(`CREATE TABLE _prisma_migrations (
    id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ, migration_name VARCHAR(255) NOT NULL,
    logs TEXT, rolled_back_at TIMESTAMPTZ, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0);`);
  for (const name of names.slice(0, -1)) asOwner(`${sqlOf(name)}\n;\n${record(name, 'finished')}`);
});

afterAll(() => {
  psql('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

/** Starts the real src/main.ts and reports how it ended, or that it answered /health (and then stops it). */
async function startApi(): Promise<{ listening: boolean; code: number | null; stderr: string }> {
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: api,
    env: { ...process.env, APP_ENV: 'test', API_PORT: String(port), DATABASE_URL: appUrl, JOBS_WORKERS: 'off', MIGRATION_DATABASE_URL: '' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  let ended: number | null | undefined;
  const exit = new Promise<void>((done) => child.on('exit', (code) => { ended = code; done(); }));
  const end = Date.now() + 60_000;
  let listening = false;
  while (ended === undefined && !listening && Date.now() < end) {
    listening = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
    if (!listening) await new Promise((r) => setTimeout(r, 200));
  }
  if (ended === undefined) child.kill('SIGKILL');
  await exit;
  return { listening, code: ended ?? null, stderr: stderr.trim() };
}

const check = (appEnv = 'production', databaseUrl = appUrl) => checkSchemaVersion({ databaseUrl, appEnv });

describe('API start-up schema check', () => {
  it('refuses a database that is one migration behind, with one line', async () => {
    const r = await startApi();
    expect(r.listening).toBe(false);
    expect(r.code).toBe(1);
    expect(r.stderr.split('\n')).toHaveLength(1);
    expect(r.stderr).toContain('Refusing to start: the database schema is behind');
    expect(r.stderr).toContain(last);
    expect(r.stderr).toContain('run the migrate step');
  });

  it('refuses a migration marked as failed or cut off, with one line that names it', async () => {
    asOwner(record(last, 'unfinished'));
    const r = await startApi();
    expect(r.listening).toBe(false);
    expect(r.code).toBe(1);
    expect(r.stderr.split('\n')).toHaveLength(1);
    expect(r.stderr).toContain(`Refusing to start: migration ${last} failed`);
    // In every environment: this is never a database built by hand.
    for (const env of ['production', 'staging', 'development', 'test', 'ci']) expect((await check(env)).refusal, env).toContain(last);
  });

  it('starts once the failed record is resolved and the migration applied', async () => {
    // What `migrate resolve --rolled-back` and a second `migrate deploy` leave behind.
    asOwner(`UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '${last}';`);
    expect((await check()).refusal).toContain('behind');
    asOwner(`${sqlOf(last)}\n;\n${record(last, 'finished')}`);
    expect(await check()).toEqual({});
    const r = await startApi();
    expect(r).toMatchObject({ listening: true, stderr: expect.not.stringContaining('Refusing') });
  });

  it('starts, with a warning, on a database that is ahead of the code (an older version started again)', async () => {
    asOwner(record('9999_from_a_newer_version', 'finished'));
    const result = await check();
    expect(result.refusal).toBeUndefined();
    expect(result.warning).toContain('9999_from_a_newer_version');
    // And it is printed: the start-up goes on, with that line in the log.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await assertSchemaVersion({ DATABASE_URL: appUrl, APP_ENV: 'production' });
      expect(warn.mock.calls).toEqual([[result.warning]]);
    } finally {
      warn.mockRestore();
    }
    asOwner(`DELETE FROM _prisma_migrations WHERE migration_name = '9999_from_a_newer_version';`);
  });

  it('refuses a database it cannot read, without printing the connection string', async () => {
    const wrong = new URL(appUrl);
    wrong.password = 'not-the-password-canary';
    const { refusal } = await check('production', wrong.toString());
    expect(refusal).toContain('could not be checked');
    expect(refusal).not.toContain('canary');
    expect(refusal).not.toContain('mt_app:');
  });

  it('without a migrations table: refuses in staging and production, warns where databases are built by hand', async () => {
    asOwner('ALTER TABLE _prisma_migrations RENAME TO _prisma_migrations_away;');
    try {
      for (const env of ['production', 'staging']) expect((await check(env)).refusal, env).toContain('no migration has been recorded');
      for (const env of ['development', 'test', 'ci']) {
        const result = await check(env);
        expect(result.refusal, env).toBeUndefined();
        expect(result.warning, env).toContain('no migration has been recorded');
      }
    } finally {
      asOwner('ALTER TABLE _prisma_migrations_away RENAME TO _prisma_migrations;');
    }
  });
});

// The guide relies on a failed migration leaving nothing behind. A file sent as one command is one transaction in
// PostgreSQL, unless the file ends it itself or holds a statement that cannot run inside one.
describe('migration files', () => {
  it('have no transaction control of their own and no CONCURRENTLY', () => {
    for (const name of names) {
      const code = sqlOf(name).replace(/--[^\n]*/g, '');
      expect(code, name).not.toMatch(/^\s*(BEGIN|START TRANSACTION|COMMIT|ROLLBACK)\b[^\n]*;/im);
      expect(code, name).not.toMatch(/\bCONCURRENTLY\b/i);
    }
  });
});
