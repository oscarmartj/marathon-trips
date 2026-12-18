// Task 19.3: migration 0052 (unaccent and public.mt_fold), checked against the real database and the migration file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} must be set to run the database tests`);
  return v;
};

const app = new Pool({ connectionString: need('DATABASE_URL') });
const owner = new Pool({ connectionString: need('MIGRATION_DATABASE_URL') });
afterAll(async () => {
  await app.end();
  await owner.end();
});

const sql = readFileSync(join(__dirname, '../../prisma/migrations/0052_search_unaccent/migration.sql'), 'utf8');
const statements = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('migration 0052: accent-insensitive search', () => {
  it('creates only the extension and the folding function, with its grants', () => {
    const created = [...statements.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?(\w+)/gi)].map((m) => m[1]!.toUpperCase());
    expect(created).toEqual(['EXTENSION', 'FUNCTION']);
    expect(statements).not.toMatch(/\b(TABLE|INDEX|TRIGGER|DROP)\b/i);
  });

  it('unaccent is installed and mt_fold is immutable, owned by mt_owner, run by mt_app and not by PUBLIC', async () => {
    const ext = await owner.query(`SELECT extname FROM pg_extension WHERE extname = 'unaccent'`);
    expect(ext.rowCount).toBe(1);
    const { rows } = await owner.query(
      `SELECT p.provolatile v, p.proisstrict s, p.proparallel par, r.rolname owner,
              has_function_privilege('mt_app', p.oid, 'EXECUTE') app,
              has_function_privilege('mt_privacy', p.oid, 'EXECUTE') other
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'public' AND p.proname = 'mt_fold'`,
    );
    expect(rows).toEqual([{ v: 'i', s: true, par: 's', owner: 'mt_owner', app: true, other: false }]);
  });

  it('folds case and accents, as the API role', async () => {
    const { rows } = await app.query(`SELECT public.mt_fold('Fernández') a, public.mt_fold('FERNANDEZ') b, public.mt_fold('Zoë Ñúñez São') c`);
    expect(rows[0]).toEqual({ a: 'fernandez', b: 'fernandez', c: 'zoe nunez sao' });
  });
});
