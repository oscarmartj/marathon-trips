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

export interface EncryptedColumn {
  /** Prisma model, table and columns, as the schema has them (test/conventions/encrypted-columns.test.ts compares). */
  model: string;
  table: string;
  column: string;
  versionColumn: string;
  aad(id: string): string;
  /**
   * Stores `to` if the row still holds `from`; false when it no longer does. Nothing else in the row changes, neither its
   * version nor its date: for everybody else the secret is the same. `run` links the audit rows of one order.
   */
  replace(db: PrismaService, id: string, from: StoredSecret, to: StoredSecret, run: string): Promise<boolean>;
}

export const columnName = (c: EncryptedColumn): string => `${c.table}.${c.column}`;

const quoted = (name: string) => Prisma.raw(`"${name}"`);

/** The rows with a secret, in the order of their id. A deleted webhook keeps an empty text: that is no secret. */
export function readSecrets(db: PrismaService, c: EncryptedColumn, opts: { after?: string; id?: string; except?: number; limit: number }): Promise<Array<{ id: string } & StoredSecret>> {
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
