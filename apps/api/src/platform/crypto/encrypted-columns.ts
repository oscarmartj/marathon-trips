import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../database/prisma.service';
import { totpAad } from '../auth/second-factor';
import { webhookSecretAad } from '../integrations/webhook-delivery.service';

/** Task 24.5: every column that holds a secret encrypted with APP_ENCRYPTION_KEY, joined in src/encrypted-columns.ts. */
export const ENCRYPTED_COLUMNS = Symbol('ENCRYPTED_COLUMNS');

export interface StoredSecret {
  ciphertext: string;
  version: number;
}

type Update = (db: PrismaService, id: string, from: StoredSecret, to: StoredSecret) => Promise<boolean>;
/** A function of the database's owner (migration 0065), for columns the API's role may not store again by itself. */
type OwnerFunction = { ownerFunction: 'payments_reencrypt_account_secret'; which: 'credentials' | 'webhook_secret' } | { ownerFunction: 'payments_reencrypt_refund_destination' };

export interface EncryptedColumn {
  /** Prisma model, table and columns, as the schema has them (test/conventions/encrypted-columns.test.ts compares). */
  model: string;
  table: string;
  column: string;
  versionColumn: string;
  aad(id: string): string;
  /** How a secret is stored again: see replaceSecret(). */
  replace: Update | OwnerFunction;
}

/**
 * Stores `to` if the row still holds `from`; false when it no longer does. Nothing else in the row changes, neither its
 * version nor its date: for everybody else the secret is the same. `run` links the audit rows of one order.
 */
export async function replaceSecret(db: PrismaService, c: EncryptedColumn, id: string, from: StoredSecret, to: StoredSecret, run: string): Promise<boolean> {
  if (typeof c.replace === 'function') return c.replace(db, id, from, to);
  const change = Prisma.sql`${from.ciphertext}::text, ${from.version}::int, ${to.ciphertext}::text, ${to.version}::int, ${run}::uuid`;
  const [row] = await db.$queryRaw<Array<{ done: boolean }>>(c.replace.ownerFunction === 'payments_reencrypt_account_secret'
    ? Prisma.sql`SELECT public.payments_reencrypt_account_secret(${id}::uuid, ${c.replace.which}::text, ${change}) AS done`
    : Prisma.sql`SELECT public.payments_reencrypt_refund_destination(${id}::uuid, ${change}) AS done`);
  return row?.done === true;
}

export const columnName = (c: EncryptedColumn): string => `${c.table}.${c.column}`;

const quoted = (name: string) => Prisma.raw(`"${name}"`);

const OWNER_FUNCTIONS: Record<OwnerFunction['ownerFunction'], string> = {
  payments_reencrypt_account_secret: 'public.payments_reencrypt_account_secret(uuid, text, text, integer, text, integer, uuid)',
  payments_reencrypt_refund_destination: 'public.payments_reencrypt_refund_destination(uuid, text, integer, text, integer, uuid)',
};

/** Columns of the list that the database does not have: it may be one release behind the code that asks. */
export async function columnsNotThere(db: PrismaService, columns: readonly EncryptedColumn[]): Promise<EncryptedColumn[]> {
  const rows = await db.$queryRaw<Array<{ name: string }>>`
    SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY(${[...new Set(columns.map((c) => c.table))]}::text[])`;
  const there = new Set(rows.map((r) => r.name));
  return columns.filter((c) => !there.has(`${c.table}.${c.column}`) || !there.has(`${c.table}.${c.versionColumn}`));
}

/** The owner's functions the change needs and the database does not have. */
export async function functionsNotThere(db: PrismaService, columns: readonly EncryptedColumn[]): Promise<string[]> {
  const needed = [...new Set(columns.flatMap((c) => (typeof c.replace === 'function' ? [] : [c.replace.ownerFunction])))];
  const out: string[] = [];
  for (const name of needed) {
    const [row] = await db.$queryRaw<Array<{ there: boolean }>>`SELECT to_regprocedure(${OWNER_FUNCTIONS[name]}) IS NOT NULL AS there`;
    if (!row?.there) out.push(`public.${name}()`);
  }
  return out;
}

/** The rows with a secret, in the order of their id. A deleted webhook keeps an empty text: that is no secret. */
export function readStoredSecrets(db: PrismaService, c: EncryptedColumn, opts: { after?: string; id?: string; except?: number; limit: number }): Promise<Array<{ id: string } & StoredSecret>> {
  return db.$queryRaw`
    SELECT id::text AS id, ${quoted(c.column)} AS ciphertext, coalesce(${quoted(c.versionColumn)}, 0) AS version FROM ${quoted(c.table)}
    WHERE ${quoted(c.column)} <> ''
      ${opts.id ? Prisma.sql`AND id = ${opts.id}::uuid` : Prisma.empty}
      ${opts.after ? Prisma.sql`AND id > ${opts.after}::uuid` : Prisma.empty}
      ${opts.except === undefined ? Prisma.empty : Prisma.sql`AND coalesce(${quoted(c.versionColumn)}, 0) <> ${opts.except}`}
    ORDER BY id LIMIT ${opts.limit}`;
}

/** The platform's own columns. Those of a module are declared by the module, the only one that may write its tables. */
export const PLATFORM_ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  {
    model: 'User', table: 'users', column: 'totpSecretCiphertext', versionColumn: 'totpKeyVersion', aad: totpAad,
    replace: async (db, id, from, to) => (await db.$executeRaw`
      UPDATE users SET "totpSecretCiphertext" = ${to.ciphertext}, "totpKeyVersion" = ${to.version}
      WHERE id = ${id}::uuid AND "totpSecretCiphertext" = ${from.ciphertext} AND "totpKeyVersion" = ${from.version}`) === 1,
  },
  {
    model: 'WebhookSubscription', table: 'webhook_subscriptions', column: 'secretCiphertext', versionColumn: 'keyVersion', aad: webhookSecretAad,
    replace: async (db, id, from, to) => (await db.$executeRaw`
      UPDATE webhook_subscriptions SET "secretCiphertext" = ${to.ciphertext}, "keyVersion" = ${to.version}
      WHERE id = ${id}::uuid AND "secretCiphertext" = ${from.ciphertext} AND "keyVersion" = ${from.version}`) === 1,
  },
  {
    model: 'WebhookSubscription', table: 'webhook_subscriptions', column: 'previousSecretCiphertext', versionColumn: 'previousKeyVersion', aad: webhookSecretAad,
    replace: async (db, id, from, to) => (await db.$executeRaw`
      UPDATE webhook_subscriptions SET "previousSecretCiphertext" = ${to.ciphertext}, "previousKeyVersion" = ${to.version}
      WHERE id = ${id}::uuid AND "previousSecretCiphertext" = ${from.ciphertext} AND "previousKeyVersion" = ${from.version}`) === 1,
  },
];
