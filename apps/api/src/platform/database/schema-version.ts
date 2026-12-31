import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';

// Task 24.3: the API does not migrate. Before it serves anything it compares the migrations it was shipped with against
// Prisma's record of what the database has, with its own role (mt_app), and never changes either.

/** apps/api/prisma/migrations, from both src/platform/database (tsx) and dist/platform/database (the built API). */
const MIGRATIONS_DIR = resolve(__dirname, '../../../prisma/migrations');

/** A database may be built by applying the SQL by hand there, which leaves no record. Never in staging or production. */
const RECORD_OPTIONAL: ReadonlyArray<string> = ['development', 'test', 'ci'];

const GUIDE = 'docs/deploy/guide.md';

export interface SchemaCheck {
  /** One line: the API must not start. */
  refusal?: string;
  /** One line: it may start. */
  warning?: string;
}

interface Row {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

const shipped = (): string[] => readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter((name) => readdirSync(join(MIGRATIONS_DIR, name)).includes('migration.sql'))
  .sort();

/** The recorded migrations, or null when the database has no record table at all. */
async function recorded(databaseUrl: string): Promise<Row[] | null> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
    return (await client.query<Row>('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations')).rows;
  } catch (err) {
    if ((err as { code?: string }).code === '42P01') return null; // undefined_table
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function checkSchemaVersion({ databaseUrl, appEnv }: { databaseUrl: string; appEnv: string }): Promise<SchemaCheck> {
  let rows: Row[] | null;
  try {
    rows = await recorded(databaseUrl);
  } catch (err) {
    // The code only: a message can quote the host, the user or the connection string.
    const code = (err as { code?: unknown }).code;
    return { refusal: `Refusing to start: the database schema could not be checked (${typeof code === 'string' ? code : 'connection failed'}).` };
  }
  if (rows === null) {
    const line = 'no migration has been recorded in this database';
    return RECORD_OPTIONAL.includes(appEnv)
      ? { warning: `Schema not checked: ${line}.` }
      : { refusal: `Refusing to start: ${line}; run the migrate step, then start again (${GUIDE}).` };
  }
  const unfinished = rows.find((r) => !r.finished_at && !r.rolled_back_at);
  if (unfinished) {
    return { refusal: `Refusing to start: migration ${unfinished.migration_name} failed, was cut off or is still running; nothing else can be applied until it is resolved (${GUIDE}, "Si falla la migración").` };
  }
  const applied = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
  const expected = shipped();
  const missing = expected.filter((name) => !applied.has(name));
  if (missing.length > 0) {
    return { refusal: `Refusing to start: the database schema is behind this version (${missing.length} not applied, first ${missing[0]}); run the migrate step, then start again (${GUIDE}, "Actualizaciones").` };
  }
  const unknown = [...applied].filter((name) => !expected.includes(name)).sort();
  if (unknown.length > 0) {
    return { warning: `The database is ahead of this version (${unknown.length} migrations it does not have, first ${unknown[0]}); see ${GUIDE}, "Volver a la versión anterior".` };
  }
  return {};
}

/** Prints the warning, or throws the refusal for the caller to print and exit on. */
export async function assertSchemaVersion(config: { DATABASE_URL: string; APP_ENV: string }): Promise<void> {
  const { refusal, warning } = await checkSchemaVersion({ databaseUrl: config.DATABASE_URL, appEnv: config.APP_ENV });
  if (refusal) throw new Error(refusal);
  if (warning) console.warn(warning);
}
