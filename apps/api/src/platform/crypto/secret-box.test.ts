import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretBox } from './secret-box';

const a = randomBytes(32);
const b = randomBytes(32);
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as { code: string }).code;
  }
};

describe('SecretBox with a previous key (task 24.5)', () => {
  const old = new SecretBox(a, 1);
  const both = new SecretBox(b, 2, { key: a, version: 1 });
  const only = new SecretBox(b, 2);
  const under1 = old.encrypt('a secret', 'x:1');

  it('reads with the key the version names and writes with the current one only', () => {
    expect(both.decrypt(under1.ciphertext, 1, 'x:1')).toBe('a secret');
    const under2 = both.encrypt('another', 'x:1');
    expect(under2.keyVersion).toBe(2);
    expect(only.decrypt(under2.ciphertext, 2, 'x:1')).toBe('another');
    expect([both.keyVersion, both.previousVersion, only.previousVersion]).toEqual([2, 1, null]);
  });

  it('does not read an old secret without its key, and never tries the other key', () => {
    expect(code(() => only.decrypt(under1.ciphertext, 1, 'x:1'))).toBe('crypto_key_version_unavailable');
    expect(code(() => both.decrypt(under1.ciphertext, 3, 'x:1'))).toBe('crypto_key_version_unavailable');
    expect(code(() => both.decrypt(under1.ciphertext, 2, 'x:1'))).toBe('crypto_decrypt_failed');
    expect(code(() => both.decrypt(under1.ciphertext, 1, 'x:2'))).toBe('crypto_decrypt_failed');
    expect(code(() => new SecretBox(b, 2, { key: b, version: 1 }).decrypt(under1.ciphertext, 1, 'x:1'))).toBe('crypto_decrypt_failed');
  });

  it('refuses a key of another size', () => {
    expect(code(() => new SecretBox(b, 2, { key: Buffer.alloc(16), version: 1 }))).toBe('crypto_bad_key');
  });
});
