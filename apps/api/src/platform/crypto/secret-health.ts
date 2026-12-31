import { Injectable } from '@nestjs/common';

/** Counts and version numbers only. */
export interface SecretCounts {
  currentKeyVersion: number;
  previousKeyVersion: number | null;
  onPreviousKey: number;
  unreadable: number;
}

/**
 * Task 24.5: the last count of how the stored secrets stand with the configured keys. SecretKeysService leaves it here and the
 * monitor picks it up, so that no request ever reaches the service that opens secrets.
 */
@Injectable()
export class SecretHealth {
  latest: SecretCounts | null = null;
}
