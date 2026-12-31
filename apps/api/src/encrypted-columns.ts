import { Global, Module } from '@nestjs/common';
import { PAYMENTS_ENCRYPTED_COLUMNS } from './modules/payments/encrypted-columns';
import { ENCRYPTED_COLUMNS, PLATFORM_ENCRYPTED_COLUMNS, type EncryptedColumn } from './platform/crypto/encrypted-columns';

// The single list of columns encrypted with APP_ENCRYPTION_KEY (task 24.5). One that is missing here would be lost when the key
// is changed: test/conventions/encrypted-columns.test.ts compares it with the Prisma schema and with every use of the key.
export const ALL_ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [...PLATFORM_ENCRYPTED_COLUMNS, ...PAYMENTS_ENCRYPTED_COLUMNS];

@Global()
@Module({ providers: [{ provide: ENCRYPTED_COLUMNS, useValue: ALL_ENCRYPTED_COLUMNS }], exports: [ENCRYPTED_COLUMNS] })
export class EncryptedColumnsModule {}
