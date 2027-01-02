// Task 24.5, migration 0065: storing a gateway account's secret or a refund's destination again under another key is possible
// only through two functions of the owner. What the API's role could not do with an UPDATE before, it still cannot.
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asOwner, createDatabase, type OwnDatabase, psql } from '../support/own-database';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let db: OwnDatabase;
let app: Client;
const account = randomUUID();
const refund = randomUUID();
const run = randomUUID();
/** Of the shape SecretBox writes. The database cannot tell more: it has no key. */
const sealed = () => [randomBytes(12), randomBytes(16), randomBytes(24)].map((b) => b.toString('base64url')).join('.');
const old = { credentials: sealed(), hook: sealed(), destination: sealed() };

beforeAll(async () => {
  db = createDatabase('mt_guard');
  // The rows a refund hangs from do not matter here: they are put in with the checks between tables off.
  psql(db.name, `SET session_replication_role = replica;
    INSERT INTO provider_accounts (id, "adapterKey", "displayName", mode, status, "credentialsCiphertext", "credentialsKeyVersion", "webhookSecretCiphertext", "webhookKeyVersion", "webhookPathTokenHash", "updatedAt")
      VALUES ('${account}', 'simulator', 'Guard', 'test', 'active', '${old.credentials}', 1, '${old.hook}', 1, repeat('a', 64), now());
    INSERT INTO refunds (id, "paymentId", "bookingId", "providerAccountId", mode, currency, "amountMinor", origin, purpose, reason, status, "idempotencyKey", "requestedById", "manualRefund", "destinationCiphertext", "destinationKeyVersion", "destinationHint", "updatedAt")
      VALUES ('${refund}', gen_random_uuid(), gen_random_uuid(), '${account}', 'test', 'AUD', 100, 'app', 'overpayment_return', 'Paid twice', 'requested', 'guard', gen_random_uuid(), true, '${old.destination}', 1, 'acct •••678', now());`);
  app = new Client({ connectionString: db.url });
  await app.connect();
});
afterAll(async () => {
  await app?.end();
  db?.drop();
});
// Every test starts from the same rows and leaves nothing.
beforeEach(async () => {
  await app.query('ROLLBACK');
  await app.query('BEGIN');
});

const failure = async (sql: string, values: unknown[] = []): Promise<string> => {
  await app.query('SAVEPOINT s');
  const r = await app.query(sql, values).then((x) => `ok ${x.rowCount}`, (e: Error) => e.message);
  await app.query('ROLLBACK TO s');
  return r;
};
const accountRow = async () => (await app.query('SELECT * FROM provider_accounts WHERE id = $1', [account])).rows[0] as Record<string, unknown>;
const refundRow = async () => (await app.query('SELECT * FROM refunds WHERE id = $1', [refund])).rows[0] as Record<string, unknown>;
const audits = async () => (await app.query('SELECT action, "actorType", "entityId", changes, "requestId" FROM audit_logs WHERE "requestId" = $1 ORDER BY action', [run])).rows;
const ACCOUNT = 'SELECT public.payments_reencrypt_account_secret($1, $2, $3, $4, $5, $6, $7) AS done';
const REFUND = 'SELECT public.payments_reencrypt_refund_destination($1, $2, $3, $4, $5, $6) AS done';

describe('an UPDATE by the API role', () => {
  it('cannot store a gateway secret again under another version', async () => {
    expect(await failure('UPDATE provider_accounts SET "credentialsCiphertext" = $2, "credentialsKeyVersion" = 2 WHERE id = $1', [account, sealed()])).toMatch(/must move credentialsChangedAt forward/);
    expect(await failure('UPDATE provider_accounts SET "webhookSecretCiphertext" = $2, "webhookKeyVersion" = 2 WHERE id = $1', [account, sealed()])).toMatch(/must move credentialsChangedAt forward/);
    expect(await failure('UPDATE provider_accounts SET "credentialsKeyVersion" = 2 WHERE id = $1', [account])).toMatch(/must move credentialsChangedAt forward/);
  });

  it('cannot store a refund destination again, under another version or the same one', async () => {
    for (const version of [1, 2]) expect(await failure('UPDATE refunds SET "destinationCiphertext" = $2, "destinationKeyVersion" = $3 WHERE id = $1', [refund, sealed(), version])).toMatch(/set once/);
  });

  it('cannot become the owner, for whom the exception is', async () => {
    expect(await failure('SET ROLE mt_owner')).toMatch(/permission denied/);
    expect(await failure('SET SESSION AUTHORIZATION mt_owner')).toMatch(/permission denied/);
  });
});

describe('the exception of the triggers, for the owner', () => {
  const asOwnerFails = (sql: string) => {
    try {
      asOwner(db.name, `BEGIN; ${sql}; ROLLBACK;`);
      return 'ok';
    } catch (e) {
      return (e as Error).message;
    }
  };

  it('is for the secret and its version alone: anything else in the row is refused by the trigger itself', () => {
    const destination = `"destinationCiphertext" = '${sealed()}', "destinationKeyVersion" = 2`;
    const credentials = `"credentialsCiphertext" = '${sealed()}', "credentialsKeyVersion" = 2`;
    expect(asOwnerFails(`UPDATE refunds SET ${destination} WHERE id = '${refund}'`)).toBe('ok');
    expect(asOwnerFails(`UPDATE provider_accounts SET ${credentials} WHERE id = '${account}'`)).toBe('ok');
    expect(asOwnerFails(`UPDATE refunds SET ${destination}, "amountMinor" = "amountMinor" + 1 WHERE id = '${refund}'`)).toMatch(/identity of a refund never changes/);
    expect(asOwnerFails(`UPDATE refunds SET ${destination}, "nextAttemptAt" = NULL, "destinationHint" = NULL WHERE id = '${refund}'`)).toMatch(/set once/);
    expect(asOwnerFails(`UPDATE refunds SET ${destination}, version = version + 1 WHERE id = '${refund}'`)).toMatch(/set once/);
    expect(asOwnerFails(`UPDATE refunds SET "destinationCiphertext" = '${sealed()}' WHERE id = '${refund}'`)).toMatch(/set once/);
    expect(asOwnerFails(`UPDATE provider_accounts SET ${credentials}, "displayName" = 'Another' WHERE id = '${account}'`)).toMatch(/must move credentialsChangedAt forward/);
    expect(asOwnerFails(`UPDATE provider_accounts SET "credentialsCiphertext" = '${sealed()}' WHERE id = '${account}'`)).toMatch(/must move credentialsChangedAt forward/);
  });
});

describe('the functions', () => {
  it('belong to the owner, have a fixed search_path and only the API role may run them', async () => {
    const { rows } = await app.query(`
      SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, array(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END FROM aclexplode(p.proacl) a ORDER BY 1) AS who
      FROM pg_proc p WHERE p.proname LIKE 'payments_reencrypt_%' ORDER BY 1`);
    expect(rows).toEqual(['payments_reencrypt_account_secret', 'payments_reencrypt_refund_destination'].map((proname) => ({
      proname, owner: 'mt_owner', prosecdef: true, proconfig: ['search_path=pg_catalog, public, pg_temp'], who: ['mt_app', 'mt_owner'],
    })));
  });

  it('change the ciphertext and its version, nothing else in the row, and leave an audit row without the ciphertext', async () => {
    const before = await accountRow();
    const next = { credentials: sealed(), hook: sealed(), destination: sealed() };
    expect((await app.query(ACCOUNT, [account, 'credentials', old.credentials, 1, next.credentials, 2, run])).rows).toEqual([{ done: true }]);
    expect(await accountRow()).toEqual({ ...before, credentialsCiphertext: next.credentials, credentialsKeyVersion: 2 });
    expect((await app.query(ACCOUNT, [account, 'webhook_secret', old.hook, 1, next.hook, 2, run])).rows).toEqual([{ done: true }]);
    expect(await accountRow()).toEqual({ ...before, credentialsCiphertext: next.credentials, credentialsKeyVersion: 2, webhookSecretCiphertext: next.hook, webhookKeyVersion: 2 });
    const wasRefund = await refundRow();
    expect((await app.query(REFUND, [refund, old.destination, 1, next.destination, 2, run])).rows).toEqual([{ done: true }]);
    expect(await refundRow()).toEqual({ ...wasRefund, destinationCiphertext: next.destination, destinationKeyVersion: 2 });
    const versions = { before: 1, after: 2 };
    const rows = await audits();
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      { action: 'payments.providerAccount.secretReencrypted', actorType: 'system', entityId: account, requestId: run, changes: { credentialsCiphertext: '[changed]', credentialsKeyVersion: versions } },
      { action: 'payments.providerAccount.secretReencrypted', actorType: 'system', entityId: account, requestId: run, changes: { webhookSecretCiphertext: '[changed]', webhookKeyVersion: versions } },
      { action: 'payments.refund.destinationReencrypted', actorType: 'system', entityId: refund, requestId: run, changes: { destinationCiphertext: '[changed]', destinationKeyVersion: versions } },
    ]));
  });

  it('answer false and write nothing when the row no longer holds what was read, or is not there', async () => {
    const before = [await accountRow(), await refundRow()];
    for (const [id, which, text, version] of [[account, 'credentials', sealed(), 1], [account, 'credentials', old.credentials, 3], [account, 'webhook_secret', old.credentials, 1], [randomUUID(), 'credentials', old.credentials, 1]]) {
      expect((await app.query(ACCOUNT, [id, which, text, version, sealed(), 2, run])).rows).toEqual([{ done: false }]);
    }
    for (const [id, text, version] of [[refund, sealed(), 1], [refund, old.destination, 3], [randomUUID(), old.destination, 1]]) {
      expect((await app.query(REFUND, [id, text, version, sealed(), 2, run])).rows).toEqual([{ done: false }]);
    }
    // A refund that is no longer waiting for its transfer has no destination to keep.
    await app.query(`UPDATE refunds SET status = 'failed', "destinationCiphertext" = NULL, "destinationKeyVersion" = NULL, version = version + 1 WHERE id = $1`, [refund]);
    expect((await app.query(REFUND, [refund, old.destination, 1, sealed(), 2, run])).rows).toEqual([{ done: false }]);
    expect(await accountRow()).toEqual(before[0]);
    expect(await audits()).toEqual([]);
  });

  it('refuse the same version, a version below 1 and anything that is not a ciphertext', async () => {
    for (const [text, version] of [[sealed(), 1], [sealed(), 0], ['', 2], ['{"secretKey":"x"}', 2], ['a.b.c', 2], [null, 2], [sealed(), null]]) {
      expect(await failure(ACCOUNT, [account, 'credentials', old.credentials, 1, text, version, run]), String(text)).toBe('not a re-encryption');
      expect(await failure(REFUND, [refund, old.destination, 1, text, version, run]), String(text)).toBe('not a re-encryption');
    }
    expect(await failure(ACCOUNT, [account, 'displayName', old.credentials, 1, sealed(), 2, run])).toBe('unknown secret');
  });

  it('are undone when the audit row cannot be written', async () => {
    await app.query('ROLLBACK');
    asOwner(db.name, `ALTER TABLE audit_logs ADD CONSTRAINT no_more CHECK (action NOT LIKE 'payments.%') NOT VALID`);
    try {
      await expect(app.query(ACCOUNT, [account, 'credentials', old.credentials, 1, sealed(), 2, run])).rejects.toThrow(/no_more/);
      await expect(app.query(REFUND, [refund, old.destination, 1, sealed(), 2, run])).rejects.toThrow(/no_more/);
    } finally {
      asOwner(db.name, 'ALTER TABLE audit_logs DROP CONSTRAINT no_more');
    }
    expect([(await accountRow()).credentialsCiphertext, (await refundRow()).destinationCiphertext]).toEqual([old.credentials, old.destination]);
  });
});

/** Every function that runs with its owner's rights: name, owner and who may run it. A new one is written down here first. */
const DEFINERS = [
  'payments_reencrypt_account_secret | mt_owner | mt_app',
  'payments_reencrypt_refund_destination | mt_owner | mt_app',
  'privacy_account_is_anonymised_customer | mt_owner | mt_privacy',
  'privacy_complaints_redacted | mt_owner | mt_privacy',
  'privacy_erase_account | mt_privacy | mt_app',
  'privacy_erase_customer | mt_privacy | mt_app',
  'privacy_purge_expired | mt_privacy | mt_app',
];

describe('functions that run with the rights of their owner', () => {
  const problems = async () => {
    const { rows } = await app.query<{ line: string; name: string; config: string[] | null }>(`
      SELECT p.proname AS name, p.proconfig AS config, p.proname || ' | ' || pg_get_userbyid(p.proowner) || ' | ' || coalesce((
        SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END, ',') FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee <> p.proowner), '') AS line
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema' ORDER BY 1`);
    return [
      ...rows.filter((r) => !DEFINERS.includes(r.line)).map((r) => `not written down: ${r.line}`),
      ...DEFINERS.filter((d) => !rows.some((r) => r.line === d)).map((d) => `not there: ${d}`),
      ...rows.filter((r) => r.config?.length !== 1 || r.config[0] !== 'search_path=pg_catalog, public, pg_temp').map((r) => `search_path of ${r.name}`),
    ];
  };

  it('are the ones on the list, with a fixed search_path and closed to PUBLIC', async () => {
    expect(await problems()).toEqual([]);
  });

  it('one left open, or with another search_path, is noticed', async () => {
    asOwner(db.name, 'CREATE FUNCTION public.left_open() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$; GRANT EXECUTE ON FUNCTION public.privacy_complaints_redacted(uuid[]) TO mt_app');
    expect(await problems()).toEqual(['not written down: left_open | mt_owner | PUBLIC', 'not written down: privacy_complaints_redacted | mt_owner | mt_app,mt_privacy', 'not there: privacy_complaints_redacted | mt_owner | mt_privacy', 'search_path of left_open']);
    asOwner(db.name, 'DROP FUNCTION public.left_open(); REVOKE EXECUTE ON FUNCTION public.privacy_complaints_redacted(uuid[]) FROM mt_app');
  });
});
