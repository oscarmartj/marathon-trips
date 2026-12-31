import type { EncryptedColumn } from '../../platform/crypto/encrypted-columns';
import { destinationAad } from './core/app-refunds.service';
import { credentialsAad, webhookSecretAad } from './core/gateway';

// Task 24.5: where this module keeps encrypted secrets, for the console order that changes their key. Names only: nothing here
// reads, opens or stores one (test/conventions/encrypted-columns.test.ts). The API's role may not store them again under another
// key with an UPDATE (triggers); the owner's functions of migration 0065 do, one row at a time, with its audit row.
export const PAYMENTS_ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  { model: 'ProviderAccount', table: 'provider_accounts', column: 'credentialsCiphertext', versionColumn: 'credentialsKeyVersion', aad: credentialsAad, replace: { ownerFunction: 'payments_reencrypt_account_secret', which: 'credentials' } },
  { model: 'ProviderAccount', table: 'provider_accounts', column: 'webhookSecretCiphertext', versionColumn: 'webhookKeyVersion', aad: webhookSecretAad, replace: { ownerFunction: 'payments_reencrypt_account_secret', which: 'webhook_secret' } },
  { model: 'Refund', table: 'refunds', column: 'destinationCiphertext', versionColumn: 'destinationKeyVersion', aad: destinationAad, replace: { ownerFunction: 'payments_reencrypt_refund_destination' } },
];
