import type { EncryptedColumn, StoredSecret } from '../../platform/crypto/encrypted-columns';
import type { PrismaService } from '../../platform/database/prisma.service';
import { destinationAad } from './core/app-refunds.service';
import { credentialsAad, webhookSecretAad } from './core/gateway';

// Task 24.5: the gateway accounts' secrets and the destination of a manual refund. The API's role may not store them again
// under another key with an UPDATE (triggers); the two functions of migration 0065 do, one row at a time, with its audit row.

const accountSecret = (which: 'credentials' | 'webhook_secret') => async (db: PrismaService, id: string, from: StoredSecret, to: StoredSecret, run: string): Promise<boolean> => {
  const [row] = await db.$queryRaw<Array<{ done: boolean }>>`
    SELECT public.payments_reencrypt_account_secret(${id}::uuid, ${which}::text, ${from.ciphertext}::text, ${from.version}::int, ${to.ciphertext}::text, ${to.version}::int, ${run}::uuid) AS done`;
  return row?.done === true;
};

export const PAYMENTS_ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  { model: 'ProviderAccount', table: 'provider_accounts', column: 'credentialsCiphertext', versionColumn: 'credentialsKeyVersion', aad: credentialsAad, replace: accountSecret('credentials') },
  { model: 'ProviderAccount', table: 'provider_accounts', column: 'webhookSecretCiphertext', versionColumn: 'webhookKeyVersion', aad: webhookSecretAad, replace: accountSecret('webhook_secret') },
  {
    model: 'Refund', table: 'refunds', column: 'destinationCiphertext', versionColumn: 'destinationKeyVersion', aad: destinationAad,
    replace: async (db, id, from, to, run) => {
      const [row] = await db.$queryRaw<Array<{ done: boolean }>>`
        SELECT public.payments_reencrypt_refund_destination(${id}::uuid, ${from.ciphertext}::text, ${from.version}::int, ${to.ciphertext}::text, ${to.version}::int, ${run}::uuid) AS done`;
      return row?.done === true;
    },
  },
];
