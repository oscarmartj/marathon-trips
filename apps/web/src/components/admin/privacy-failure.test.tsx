import { describe, expect, it } from 'vitest';
import { privacyFailure } from './privacy-panel';

// Task 24.13: the 409 an erasure answers while an email is being sent has its own words. The API side of it is covered by
// apps/api/test/platform/mail-retry.test.ts.
describe('why an erasure was refused', () => {
  it('says to try again in a few minutes while an email is being sent', () => {
    const text = privacyFailure({ status: 409, body: { code: 'erasure_mail_in_flight' } });
    expect(text).toContain('email to this customer is being sent');
    expect(text).toContain('in a few minutes');
  });

  it('keeps the other messages', () => {
    expect(privacyFailure({ status: 403, body: { code: 'owner_only' } })).toBe('Only an owner can do this.');
    expect(privacyFailure({ status: 409, body: { code: 'something_else' } })).toContain('Someone else changed');
  });
});
